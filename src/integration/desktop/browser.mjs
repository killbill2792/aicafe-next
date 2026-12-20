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

// One process owns the café computer's browser. All callers (including different Vercel
// functions and conversations) cross this queue before touching it.
export async function desktopController(context, origins, signInUrls = [], grants) {
  let page, lease, lastRelease, documentId;
  // Two separate locks: `lease` keeps the employee out (no screenshots or actions) until the owner's
  // private pages are gone; `ownerSends` lets the page send data only while the owner is driving.
  // Give-back ends sends first and lifts the lease only after cleanup succeeds.
  let ownerSends = false;
  // The address to hand back while a give-back is unfinished (null: none worth reopening).
  let handback;
  let stopped = false;
  // Sends the open-web page attempted while the employee was in control. Reported once, then cleared.
  let held = [];
  let tail = Promise.resolve();
  // One conversation uses the computer at a time; another waits until it has been idle for five minutes.
  let holder;
  // The owner's open viewer passes. Taking control revokes every one, so no earlier viewer
  // keeps watching while the owner enters private details.
  let watchers = [], controlGrant;
  // "*" is the open web: a normal browser the owner watches and can take over, like a hosted
  // computer. Any other list keeps the reviewed read-only sites below.
  const open = origins.length === 1 && origins[0] === "*";
  function allowed(value) {
    const url = new URL(value);
    if (url.username || url.password) return false;
    return open ? url.protocol === "https:" || url.protocol === "http:" : url.protocol === "https:" && origins.includes(url.origin);
  }
  if (open) {
    // The employee can read any page and fill in forms, but anything that sends data
    // (a form submission, a purchase, a post, a delete) is refused at this boundary until
    // the owner takes control. Only the owner's own action can send it.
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
  } else {
    // Only reviewed read-only sites belong in origins. Login never grants
    // the employee a write channel. Keep sends in the existing owner cards.
    await context.route("**/*", async route => {
      const request = route.request();
      const method = request.method(), url = request.url();
      const login = ownerSends && method === "POST" && signInUrls.includes(url);
      if (!allowed(url)) return route.abort();
      if (method !== "GET" && method !== "HEAD" && !login) return route.abort();
      // Chromium can follow an entire redirect chain after one Playwright
      // route. Never pass a redirect through. Each new navigation must cross
      // this same check, including the GET after a private form submission.
      let response;
      try {
        response = await route.fetch({ maxRedirects: 0, timeout: 15000 });
        if (login && !ownerSends) return route.abort();
        const status = response.status();
        if (status >= 300 && status < 400) {
          if (method === "HEAD" || !request.isNavigationRequest() ||
              !(login ? status === 303 : [301, 302, 303, 307, 308].includes(status))) return route.abort();
          const location = response.headers().location;
          const target = location && URL.parse(location, url);
          if (!target || !allowed(target.href) || target.origin !== new URL(url).origin ||
              target.href !== target.origin + target.pathname) return route.abort();
          // A new document navigation is a GET with no inherited POST body
          // or referrer. The context already received the response cookies.
          return await route.fulfill({ status: 200, contentType: "text/html", body: "",
            headers: { refresh: "0;url=" + target.href, "referrer-policy": "no-referrer", "cache-control": "no-store" } });
        }
        return await route.fulfill({ response });
      } catch { return route.abort(); }
      finally { await response?.dispose?.().catch(() => {}); }
    });
    await context.routeWebSocket("**/*", socket => socket.close());
  }
  const select = opened => {
    page = opened; documentId = randomUUID();
    opened.on("framenavigated", frame => { if (opened === page && frame === opened.mainFrame()) documentId = randomUUID(); });
    opened.on("close", () => { if (opened === page) { page = context.pages().at(-1); documentId = randomUUID(); } });
  };
  context.on("page", select);
  for (const existing of context.pages()) select(existing);
  if (!page) await context.newPage();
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
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
  }
  const size = () => page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  async function frame() {
    const before = documentId;
    const image = await page.screenshot({ type: "jpeg", quality: 80, timeout: 5000 });
    if (before !== documentId) throw Error("changed");
    const url = page.url();
    if (url !== "about:blank" && !allowed(url)) throw Error("denied");
    return { image: image.toString("base64"), origin: new URL(url).origin, documentId, ...await size() };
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
      if (action.type === "reopen" && (lease || !(open ? allowed(action.url) : origins.includes(action.url))))
        throw Error("stale");
      // Every earlier viewer ends before the owner can type anything.
      await endWatchers();
      lease = randomUUID();
      ownerSends = true;
      handback = undefined;
      lastRelease = undefined;
      if (action.type === "reopen" && page.url() === "about:blank") await navigate(action.url);
      await page.bringToFront().catch(() => {});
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
        const shown = [];
        for (const open of context.pages())
          if (await open.evaluate(() => document.visibilityState === "visible").catch(() => false)) shown.push(open);
        const url = URL.parse((shown.includes(page) ? page : shown.at(-1) ?? page).url());
        handback = url && allowed(url.href) ? url.origin + url.pathname : null;
      }
      const fresh = await context.newPage();
      page = fresh;
      // Close every other tab, including popups opened while cleanup ran. A tab that refuses to close
      // may still show private content: stay locked so giving back retries.
      for (let round = 0; ; round++) {
        const others = context.pages().filter(open => open !== fresh);
        if (!others.length) break;
        if (round === 5) throw Error("cleanup");
        for (const old of others) await old.close().catch(() => {});
      }
      // The private pages are gone: only now may the employee see or act again.
      lastRelease = lease;
      lease = undefined;
      // The computer goes to the conversation the owner handed it back to, not whichever used it last.
      if (session) holder = { session, at: Date.now() };
      const address = handback;
      handback = undefined;
      if (address) await navigate(address).catch(() => {});
      return { released: true };
    }
    if (!owner && action.type === "open") {
      if (action.url) await navigate(action.url);
      return { status: "running", origins, ...await size() };
    }
    if (!owner && action.type === "screenshot") return report(await frame());
    if (!page || !allowed(page.url())) throw Error("denied");
    if (owner) throw Error("denied");
    const { width, height } = await size();
    switch (action.type) {
      case "click":
        await page.mouse.click(action.x * (width - 1), action.y * (height - 1), { button: action.button });
        break;
      case "type": await page.keyboard.insertText(action.text); break;
      case "key":
        for (const key of action.keys) await page.keyboard.press(key);
        break;
      case "scroll": await page.mouse.wheel(action.dx, action.dy); break;
      case "back": await page.goBack({ waitUntil: "domcontentloaded", timeout: 15000 }); break;
      default: throw Error("denied");
    }
    return report({ applied: true });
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
