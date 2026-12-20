import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

// Screen Relay viewer passes for the owner. Only this VM holds the relay's session token;
// a pass can stream (watch) or stream and drive the desktop (control), never screenshot or
// read the clipboard, and revoking it closes its connection.
// Viewer passes live inside the running relay, and Screen Relay cannot list them. A controller that
// starts while a relay is still up (it crashed or restarted) never learned those passes, so it could
// not revoke them before the owner takes control. Stop that relay first: every pass ends with it.
export function freshRelay(run, publicUrl) {
  let running = false;
  try { running = JSON.parse(run(["status", "--json"], { encoding: "utf8" })).session?.running === true; } catch {}
  if (running) run(["down"], { stdio: ["ignore", "ignore", "inherit"] });
  run(["up", "-d", "--bind", "0.0.0.0", "--public", publicUrl, "--audio-output", "off", "--mic", "off", "--json"],
    { stdio: ["ignore", "ignore", "inherit"] });
}

export function relayGrants(base, relayToken, fetcher = fetch) {
  const auth = { Authorization: "Bearer " + relayToken };
  return {
    async mint(scope, ttl) {
      const requested = Date.now();
      const response = await fetcher(base + "/grants/" + scope + "?ttl=" + ttl + "&connections=1",
        { method: "POST", headers: auth, redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw Error("grant");
      const grant = await response.json();
      if (grant.scope !== scope || !/^[0-9a-f]{64}$/.test(grant.token ?? "") || !/^[1-9][0-9]{0,19}$/.test(grant.id ?? "")) throw Error("grant");
      return { id: grant.id, token: grant.token, scope, expiresAt: requested + grant.expires_in * 1000 };
    },
    // Resolves only once the relay confirms the pass is gone (404: already expired or revoked).
    // A pass that may still work is never forgotten.
    async revoke(id) {
      const response = await fetcher(base + "/grants/" + id, { method: "DELETE", headers: auth, redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!response.ok && response.status !== 404) throw Error("revoke");
    },
  };
}

// Chrome is the only program the employee can reach on the café computer. Its request routes hold every
// send, but they cannot see another program's traffic, and the VM's network is open. So the desktop offers
// nothing else to run: no panel or desktop menus, file manager, terminal, launcher or settings tools (where
// an application shortcut or autostart command could be defined). The session itself, the window manager and
// the settings daemon stay. The desktop session will not start without its panel and desktop, so they are
// runnable while Screen Relay starts it (before the employee is served), then locked and stopped.
export const desktopLaunchers = ["exo-*", "thunar*", "Thunar", "xfdesktop*", "xfce4-panel", "xfce4-popup-*", "xfce4-terminal*",
  "xfce4-*-settings", "xfce4-settings-*", "xfce4-mime-*", "xfce4-find-cursor", "xfce4-session-logout", "xfce4-appfinder",
  "xfwm4-*settings", "xfrun4", "xfd", "xfontsel", "xflock4", "foot", "xterm", "x-terminal-emulator", "xdg-open"];
const launchers = mode => ["find", "/usr/bin", "/usr/local/bin", "-maxdepth", "1", "(",
  ...desktopLaunchers.flatMap((name, i) => [...(i ? ["-o"] : []), "-name", name]), ")", "-exec", "chmod", mode, "{}", "+"];
export function unlockDesktop(run) { run("sudo", launchers("a+x")); }
export function lockDesktop(run) {
  run("sudo", launchers("a-x"));
  for (const name of ["xfce4-panel", "xfdesktop", "Thunar", "xfce4-terminal"]) { try { run("pkill", ["-x", name]); } catch {} }
  // Fail closed: the employee is not served while a terminal or launcher could still start.
  run("sh", ["-c", "for f in /usr/bin/xfce4-terminal /usr/bin/thunar /usr/bin/exo-open /usr/bin/xfce4-panel; do [ ! -x \"$f\" ] || exit 1; done; "
    + "for i in 1 2 3 4 5 6 7 8 9 10; do pgrep -x xfce4-panel || pgrep -x xfdesktop || pgrep -x Thunar || exit 0; sleep 0.5; done; exit 1"]);
}
// Keys the employee may press: anything a page or Chrome takes. Window-manager and desktop shortcuts
// (the Super key, Ctrl+Alt combinations, Alt+F1–F12, Ctrl+Esc) are refused.
export function allowedKey(combo) {
  const parts = String(combo).toLowerCase().split("+").map(part => part.trim());
  if (parts.some(part => ["super", "meta", "hyper", "win", "cmd", "command", "mod4"].includes(part))) return false;
  if (parts.includes("ctrl") && parts.includes("alt") || parts.includes("control") && parts.includes("alt")) return false;
  if (parts.includes("alt") && parts.some(part => /^f([1-9]|1[0-2])$/.test(part))) return false;
  if ((parts.includes("ctrl") || parts.includes("control")) && (parts.includes("escape") || parts.includes("esc"))) return false;
  return true;
}

// PNG width and height, from the IHDR chunk Screen Relay's screenshot starts with.
export function pngSize(bytes) {
  const data = Buffer.from(bytes);
  if (data.length < 24 || data.readUInt32BE(12) !== 0x49484452) throw Error("image");
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

// One process owns the café computer. All callers (including different Vercel functions and
// conversations) cross this queue before touching it. The employee sees and drives the same
// desktop the owner sees, through Screen Relay's screenshot and input; Chrome (launched by
// Playwright) holds the sign-ins and the hold on sends.
export async function desktopController(context, grants, screen) {
  let page, lease, lastRelease;
  // Two separate locks: `lease` keeps the employee out (no screenshots or actions) until the owner's
  // private pages are gone; `ownerSends` lets the page send data only while the owner is driving.
  // Give-back ends sends first and lifts the lease only after cleanup succeeds.
  let ownerSends = false;
  // The address to hand back while a give-back is unfinished (null: none worth reopening).
  let handback;
  let stopped = false;
  // Sends the page attempted while the employee was in control. Reported once, then cleared.
  let held = [];
  let tail = Promise.resolve();
  // One conversation uses the computer at a time; another waits until it has been idle for five minutes.
  let holder;
  // The owner's open viewer passes. Taking control revokes every one, so no earlier viewer
  // keeps watching while the owner enters private details.
  let watchers = [], controlGrant;
  // The size of the employee's last screenshot: click and scroll positions are its pixels.
  let shown;
  const allowed = value => {
    const url = URL.parse(value);
    return !!url && !url.username && !url.password && (url.protocol === "https:" || url.protocol === "http:");
  };
  // Any site, like any hosted computer. The employee can read pages and fill in forms; anything
  // that sends data (a form submission, a purchase, a post, a delete) is held at this boundary
  // until the owner takes control. Only the owner's own action can send it.
  await context.route("**/*", async route => {
    const request = route.request(), method = request.method();
    if (ownerSends || method === "GET" || method === "HEAD" || method === "OPTIONS") return route.continue().catch(() => {});
    held.push(method + " " + new URL(request.url()).origin);
    // A held form submission answers 204: the browser stays on the filled form (no error
    // page, values kept) so the employee sees the notice and the owner can send it later.
    if (request.isNavigationRequest()) return route.fulfill({ status: 204, body: "" }).catch(() => {});
    return route.abort("blockedbyclient").catch(() => {});
  });
  await context.routeWebSocket("**/*", socket => ownerSends ? socket.connectToServer() : socket.close());
  const select = opened => {
    page = opened;
    opened.on("close", () => { if (opened === page) page = context.pages().at(-1); });
  };
  context.on("page", select);
  for (const existing of context.pages()) select(existing);
  if (!page) await context.newPage();
  // The employee may close Chrome's last tab (Ctrl+W); the next action opens a new one instead of failing.
  async function current() {
    if (!page || page.isClosed()) page = context.pages().at(-1) ?? await context.newPage();
    return page;
  }
  function report(result) {
    if (!held.length) return result;
    const sends = [...new Set(held)];
    held = [];
    return { ...result, held: sends };
  }
  // A pass is dropped only after the relay confirms its revocation. Otherwise it stays listed
  // and the transition fails, so control is never granted while an earlier viewer may watch,
  // and the employee never resumes while the owner's pass may still drive the desktop.
  async function endWatchers() {
    const results = await Promise.allSettled(watchers.map(grant => grants.revoke(grant.id)));
    watchers = watchers.filter((_, i) => results[i].status === "rejected");
    if (watchers.length) throw Error("revoke");
  }
  async function endControl() {
    if (!controlGrant) return;
    await grants.revoke(controlGrant.id);
    controlGrant = undefined;
  }
  const pass = grant => ({ token: grant.token, scope: grant.scope, expiresAt: grant.expiresAt });
  // Passes are short and the chat renews them through the app's authorization, so revoking the
  // owner's membership or the employee's grant ends the stream within these lifetimes: the
  // relay closes a pass's connection when it ends, and a revoked owner's renewal is refused.
  const watchSeconds = 120, controlSeconds = 300;
  async function watcher() {
    const grant = await grants.mint("watch", watchSeconds);
    watchers.push(grant);
    // Owner devices reconnect; keep the newest few passes.
    while (watchers.length > 6) {
      try { await grants.revoke(watchers[0].id); } catch { break; }
      watchers.shift();
    }
    return pass(grant);
  }
  async function controller() {
    await endControl();
    controlGrant = await grants.mint("control", controlSeconds);
    return pass(controlGrant);
  }
  async function navigate(url) {
    if (!allowed(url)) throw Error("denied");
    await (await current()).goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
  }
  const address = () => { const url = page?.url(); return url && allowed(url) ? url : undefined; };
  async function frame() {
    const image = Buffer.from(await screen.screenshot());
    shown = pngSize(image);
    return { image: image.toString("base64"), ...shown, url: address() };
  }
  // A position on the last screenshot, as the fraction of the screen Screen Relay takes.
  function at(x, y) {
    if (!shown) throw Error("screenshot");
    if (!(x >= 0 && x < shown.width && y >= 0 && y < shown.height)) throw Error("outside");
    return [x / shown.width, y / shown.height];
  }
  async function perform(actor, action, session) {
    if (stopped) throw Error("stopped");
    const owner = actor === "owner";
    if (lease && !owner) throw Error("private");
    if (!owner) {
      if (holder && holder.session !== session && Date.now() - holder.at < 300_000) throw Error("busy");
      holder = { session, at: Date.now() };
    }
    if (owner && (action.type === "take" || action.type === "reopen")) {
      if (action.type === "reopen" && (lease || !allowed(action.url))) throw Error("stale");
      // Every earlier viewer ends before the owner can type anything.
      await endWatchers();
      lease = randomUUID();
      ownerSends = true;
      handback = undefined;
      lastRelease = undefined;
      if (action.type === "reopen" && (await current()).url() === "about:blank") await navigate(action.url);
      await (await current()).bringToFront().catch(() => {});
      return { lease, viewer: await controller() };
    }
    if (owner && action.type === "view") {
      if (lease && lease !== action.lease) return { locked: true };
      // Reconnecting during control replaces the single-connection control pass.
      // During an unfinished give-back the owner gets no new control pass; giving back again retries it.
      if (lease) return ownerSends ? { running: true, private: true, viewer: await controller() } : { running: true, private: true };
      return { running: true, private: false, viewer: await watcher() };
    }
    if (owner && action.type === "release" && !lease && lastRelease === action.lease && lastRelease)
      return { released: true };
    if (owner && (!lease || action.lease !== lease)) throw Error("stale");
    if (action.type === "stop") {
      // Turning off ends every pass with the computer itself; a pass the relay could not revoke
      // here stops working when the server stops the VM.
      stopped = true;
      await endControl().catch(() => {});
      await endWatchers().catch(() => {});
      await context.close();
      return { stopped: true };
    }
    if (owner && action.type === "release") {
      // The owner's input ends first. Then the private page is discarded: DOM, form values and
      // history go; only the profile's cookies and storage (the sign-in) carry over to a fresh
      // page at the same address. Never replay a POST or a URL token.
      await endControl();
      // Owner network authority ends before any page loads again: the fresh page and anything
      // still running on the private one are back under the employee's send rules. The employee
      // stays locked out until the private pages are closed; a failed cleanup can be retried.
      ownerSends = false;
      // The owner may have switched tabs in the desktop; hand back the tab on screen. The address is
      // kept across retries so a failed cleanup does not lose the page the owner meant to return.
      if (handback === undefined) {
        const visible = [];
        for (const tab of context.pages())
          if (await tab.evaluate(() => document.visibilityState === "visible").catch(() => false)) visible.push(tab);
        const url = URL.parse((visible.includes(page) ? page : visible.at(-1) ?? page)?.url() ?? "");
        handback = url && allowed(url.href) ? url.origin + url.pathname : null;
      }
      const fresh = await context.newPage();
      page = fresh;
      // Close every other tab, including popups opened while cleanup ran. A tab that refuses to close
      // may still show private content: stay locked so giving back retries.
      for (let round = 0; ; round++) {
        const others = context.pages().filter(tab => tab !== fresh);
        if (!others.length) break;
        if (round === 5) throw Error("cleanup");
        for (const old of others) await old.close().catch(() => {});
      }
      // Anything the owner copied stays private: the desktop clipboard is emptied through Screen Relay
      // before the employee, who can paste, gets the computer back. A failure keeps it locked for a retry.
      await screen.setClipboard("");
      // The private pages are gone: only now may the employee see or act again.
      lastRelease = lease;
      lease = undefined;
      // The computer goes to the conversation the owner handed it back to, not whichever used it last.
      if (session) holder = { session, at: Date.now() };
      const target = handback;
      handback = undefined;
      if (target) await navigate(target).catch(() => {});
      return { released: true };
    }
    if (owner) throw Error("denied");
    switch (action.type) {
      case "open":
        if (action.url) await navigate(action.url);
        await (await current()).bringToFront().catch(() => {});
        return report({ url: address() });
      case "screenshot": return report(await frame());
      case "click": await screen.click(...at(action.x, action.y), { button: action.button ?? "left" }); break;
      case "double_click": {
        const [x, y] = at(action.x, action.y);
        await screen.click(x, y);
        await screen.click(x, y);
        break;
      }
      case "type": await screen.type(action.text); break;
      case "key":
        if (!action.keys.every(allowedKey)) throw Error("denied");
        await screen.key(...action.keys);
        break;
      case "scroll": await screen.scroll(...at(action.x, action.y), { dx: action.dx ?? 0, dy: action.dy ?? 0 }); break;
      default: throw Error("denied");
    }
    return report({ done: true, url: address() });
  }
  function enqueue(work) {
    const result = tail.then(work);
    tail = result.catch(() => {});
    return result;
  }
  return (actor, action, session) => enqueue(() => perform(actor, action, session));
}

export function desktopServer(control, token) {
  const expected = Buffer.from("Bearer " + token);
  return createServer(async (req, res) => {
    const auth = Buffer.from(req.headers.authorization ?? "");
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "POST" || req.url !== "/" || auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      res.writeHead(403).end();
      return;
    }
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) body += chunk;
      const { actor, action, session } = JSON.parse(body);
      if (actor === "health") return res.end("ready");
      const data = await control(actor, action, session);
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    } catch (error) {
      // Playwright diagnostics can contain typed text, redirects or page content.
      res.writeHead(error.message === "private" ? 423 : error.message === "busy" ? 429 : 409).end();
    }
  });
}
