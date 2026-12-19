import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

// One process owns the page inside the conversation's VM. All callers (including
// different Vercel functions) cross this queue before touching the browser.
export function desktopController(browser, origins, signInUrls = []) {
  const viewport = { width: 1280, height: 800 };
  let context, page, lease, privateContext, lastRelease, documentId;
  let stopped = false;
  // Sends the open-web page attempted while the employee was in control. Reported once, then cleared.
  let held = [];
  let tail = Promise.resolve();
  // Live screen. Each viewer is bound to a lease (owner private control) or to
  // null (watching the employee). A frame goes only to viewers of the lease the
  // stream was started under, so the employee's watchers never see private input.
  const viewers = new Set();
  let cast, castLease, castPage, lastFrame;
  // "*" is the open web: a normal browser the owner watches and can take over, like a hosted
  // computer. Any other list keeps the reviewed read-only sites below.
  const open = origins.length === 1 && origins[0] === "*";
  function allowed(value) {
    const url = new URL(value);
    if (url.username || url.password) return false;
    return open ? url.protocol === "https:" || url.protocol === "http:" : url.protocol === "https:" && origins.includes(url.origin);
  }
  async function newContext(cookies) {
    // Service workers would bypass the routes below, in every mode.
    const next = await browser.newContext({ viewport, acceptDownloads: false, serviceWorkers: "block" });
    if (open) {
      // The employee can read any page and fill in forms, but anything that sends data
      // (a form submission, a purchase, a post, a delete) is refused at this boundary until
      // the owner takes private control. Only the owner's own action can send it.
      await next.route("**/*", async route => {
        const request = route.request(), method = request.method();
        if (privateContext === next || method === "GET" || method === "HEAD" || method === "OPTIONS")
          return route.continue().catch(() => {});
        held.push(method + " " + new URL(request.url()).origin);
        // A held form submission answers 204: the browser stays on the filled form (no error
        // page, values kept) so the employee sees the notice and the owner can send it later.
        if (request.isNavigationRequest()) return route.fulfill({ status: 204, body: "" }).catch(() => {});
        return route.abort("blockedbyclient").catch(() => {});
      });
      await next.routeWebSocket("**/*", socket => privateContext === next ? socket.connectToServer() : socket.close());
      return ready(next, cookies);
    }
    // Only reviewed read-only sites belong in origins. Login never grants
    // the employee a write channel. Keep sends in the existing owner cards.
    await next.route("**/*", async route => {
      const request = route.request();
      const method = request.method(), url = request.url();
      const login = privateContext === next && method === "POST" && signInUrls.includes(url);
      if (!allowed(url)) return route.abort();
      if (method !== "GET" && method !== "HEAD" && !login) return route.abort();
      // Chromium can follow an entire redirect chain after one Playwright
      // route. Never pass a redirect through. Each new navigation must cross
      // this same check, including the GET after a private form submission.
      let response;
      try {
        response = await route.fetch({ maxRedirects: 0, timeout: 15000 });
        if (login && privateContext !== next) return route.abort();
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
    await next.routeWebSocket("**/*", socket => socket.close());
    return ready(next, cookies);
  }
  async function ready(next, cookies) {
    await next.addCookies(cookies);
    next.on("page", opened => {
      const select = () => { page = opened; documentId = randomUUID(); void live(); };
      select();
      opened.on("framenavigated", frame => {
        if (opened === page && frame === opened.mainFrame()) documentId = randomUUID();
      });
      opened.on("close", () => {
        if (opened === page) { page = next.pages().at(-1); documentId = randomUUID(); void live(); }
      });
    });
    context = next;
    await next.newPage();
  }
  function report(result) {
    if (!held.length) return result;
    const sends = [...new Set(held)];
    held = [];
    return { ...result, held: sends };
  }
  // Restart the screencast whenever the page or the lease changes. Events from a
  // replaced stream are ignored, so a frame is never shown under another lease.
  async function live() {
    const previous = cast;
    cast = undefined; castPage = undefined; lastFrame = undefined;
    await previous?.detach().catch(() => {});
    const want = [...viewers].some(v => v.lease === (lease ?? null));
    if (!want || !page || !context || stopped) return;
    const target = page;
    let session;
    try { session = await context.newCDPSession(target); } catch { return; }
    if (!session) return;
    if (cast || target !== page) { await session.detach().catch(() => {}); return; }
    cast = session; castPage = target; castLease = lease ?? null;
    session.on("Page.screencastFrame", ({ data, sessionId }) => {
      session.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
      if (session !== cast) return;
      const url = URL.parse(castPage.url());
      lastFrame = { image: data, url: url && (url.protocol === "https:" || url.protocol === "http:") ? url.origin + url.pathname : "" };
      for (const viewer of viewers) if (viewer.lease === castLease) viewer.send(lastFrame);
    });
    await session.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: viewport.width, maxHeight: viewport.height })
      .catch(() => {});
  }
  function watch(viewerLease, send, end) {
    const viewer = { lease: viewerLease, send, end };
    if (viewerLease && viewerLease !== lease) { end(); return () => {}; }
    viewers.add(viewer);
    if (cast && castLease === viewerLease) { if (lastFrame) send(lastFrame); }
    else void enqueue(live);
    return () => { viewers.delete(viewer); };
  }
  function endViewers(which) {
    for (const viewer of [...viewers]) if (which(viewer)) { viewers.delete(viewer); viewer.end(); }
  }
  async function navigate(url) {
    if (!allowed(url)) throw Error("denied");
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
  }
  async function frame() {
    const before = documentId;
    const image = await page.screenshot({ type: "jpeg", quality: 80, timeout: 5000 });
    if (before !== documentId) throw Error("changed");
    const url = page.url();
    if (url !== "about:blank" && !allowed(url)) throw Error("denied");
    return { image: image.toString("base64"), origin: new URL(url).origin, documentId, ...viewport };
  }
  async function perform(actor, action) {
    if (stopped) throw Error("stopped");
    const owner = actor === "owner";
    if (lease && !owner) throw Error("private");
    if (!context) await newContext([]);
    if (owner && (action.type === "take" || action.type === "reopen")) {
      if (action.type === "reopen" && (lease || !(open ? allowed(action.url) : origins.includes(action.url)) || page.url() !== "about:blank"))
        throw Error("stale");
      lease = randomUUID();
      privateContext = context;
      lastRelease = undefined;
      await live();
      if (action.type === "reopen") await navigate(action.url);
      return { lease };
    }
    if (owner && action.type === "view") {
      if (lease && lease !== action.lease) return { locked: true };
      return { running: true, private: !!lease };
    }
    if (owner && action.type === "release" && !lease && lastRelease === action.lease && lastRelease)
      return { released: true };
    if (owner && (!lease || action.lease !== lease)) throw Error("stale");
    if (action.type === "stop") {
      stopped = true;
      endViewers(() => true);
      await browser.close();
      return { stopped: true };
    }
    if (owner && action.type === "release") {
      // Discard the entire private DOM, JS, history, form values and clipboard.
      // Only cookies move into a fresh context. Never replay a POST or a URL token.
      const url = new URL(page.url());
      const cookies = await context.cookies();
      // Stop the private stream before anything can be shown to watchers again.
      const ended = lease;
      cast?.detach().catch(() => {}); cast = undefined; lastFrame = undefined;
      endViewers(viewer => viewer.lease === ended);
      privateContext = undefined;
      await context.close();
      await newContext(cookies);
      if (allowed(url.href)) await navigate(url.origin + url.pathname);
      lastRelease = lease;
      lease = undefined;
      await live();
      return { released: true };
    }
    if (!owner && action.type === "open") {
      if (action.url) await navigate(action.url);
      return { status: "running", origins, ...viewport };
    }
    if (!owner && action.type === "screenshot") return report(await frame());
    if (!page || !allowed(page.url())) throw Error("denied");
    if (owner) throw Error("denied");
    switch (action.type) {
      case "click":
        await page.mouse.click(action.x * (viewport.width - 1), action.y * (viewport.height - 1), { button: action.button });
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
  // The owner's own mouse and keyboard during private control. Only the current
  // lease reaches the page; the employee's actions and screenshots stay refused.
  async function input(viewerLease, events, expires = Infinity) {
    if (stopped || !lease || viewerLease !== lease || privateContext !== context || !page || Date.now() > expires) throw Error("stale");
    const point = e => [Math.min(Math.max(e.x, 0), 1) * (viewport.width - 1), Math.min(Math.max(e.y, 0), 1) * (viewport.height - 1)];
    for (const e of events) {
      const button = ["left", "middle", "right"].includes(e.button) ? e.button : "left";
      if (e.t === "move") await page.mouse.move(...point(e));
      else if (e.t === "down") { await page.mouse.move(...point(e)); await page.mouse.down({ button }); }
      else if (e.t === "up") { await page.mouse.move(...point(e)); await page.mouse.up({ button }); }
      else if (e.t === "wheel") await page.mouse.wheel(Number(e.dx) || 0, Number(e.dy) || 0);
      else if (e.t === "text" && typeof e.text === "string" && e.text.length <= 2000) await page.keyboard.insertText(e.text);
      else if (e.t === "key" && typeof e.key === "string" && e.key.length <= 40) await page.keyboard.press(e.key);
      else throw Error("denied");
    }
  }
  function enqueue(work) {
    const result = tail.then(work);
    tail = result.catch(() => {});
    return result;
  }
  const control = (actor, action) => enqueue(() => perform(actor, action));
  control.watch = watch;
  control.input = (viewerLease, events, expires) => enqueue(() => input(viewerLease, events, expires));
  return control;
}

// A short-lived ticket lets the owner's own browser stream the screen and send
// input straight to this VM. The server signs it with this VM's capability after
// authorizing the owner; the VM never accepts input without the current lease.
export function desktopTicket(token, lease, now = Date.now(), ttl = 120_000) {
  const payload = Buffer.from(JSON.stringify({ l: lease ?? null, e: now + ttl })).toString("base64url");
  return payload + "." + createHmac("sha256", token).update("live:" + payload).digest("base64url");
}
function readTicket(token, ticket) {
  const [payload, signature] = String(ticket ?? "").split(".");
  if (!payload || !signature) return;
  const expected = Buffer.from(createHmac("sha256", token).update("live:" + payload).digest("base64url"));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return;
  try {
    const { l, e } = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (typeof e !== "number" || e < Date.now() || (l !== null && typeof l !== "string")) return;
    return { lease: l, expires: e };
  } catch { return; }
}

export function desktopServer(control, token) {
  const expected = Buffer.from("Bearer " + token);
  return createServer(async (req, res) => {
    const auth = Buffer.from(req.headers.authorization ?? "");
    res.setHeader("Cache-Control", "no-store");
    const path = new URL(req.url ?? "/", "http://vm");
    if (path.pathname === "/live" || path.pathname === "/input") {
      // The owner's browser calls these directly. The ticket is the only credential;
      // no cookie or ambient authority is involved.
      res.setHeader("Access-Control-Allow-Origin", "*");
      const ticket = readTicket(token, path.searchParams.get("t"));
      if (!ticket) { res.writeHead(403).end(); return; }
      if (path.pathname === "/live" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
        res.write(": live\n\n");
        let closed = false, stop = () => {};
        const end = () => { if (!closed) { closed = true; clearInterval(beat); clearTimeout(expiry); stop(); res.end(); } };
        const beat = setInterval(() => res.write(": beat\n\n"), 15000);
        const expiry = setTimeout(end, Math.max(0, ticket.expires - Date.now()));
        stop = control.watch(ticket.lease, frame => { if (!closed) res.write("data: " + JSON.stringify(frame) + "\n\n"); }, end);
        if (closed) stop();
        req.on("close", end);
        return;
      }
      if (path.pathname === "/input" && req.method === "POST" && ticket.lease) {
        try {
          let body = "";
          req.setEncoding("utf8");
          for await (const chunk of req) { body += chunk; if (body.length > 65536) throw Error("denied"); }
          const events = JSON.parse(body);
          if (!Array.isArray(events) || events.length > 200) throw Error("denied");
          // The ticket's expiry also bounds input that arrives or waits in the queue past it.
          await control.input(ticket.lease, events, ticket.expires);
          res.writeHead(204).end();
        } catch { res.writeHead(409).end(); }
        return;
      }
      res.writeHead(405).end();
      return;
    }
    if (req.method !== "POST" || req.url !== "/" || auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      res.writeHead(403).end();
      return;
    }
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) body += chunk;
      const { actor, action } = JSON.parse(body);
      if (actor === "health") return res.end("ready");
      const data = await control(actor, action);
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    } catch (error) {
      // Playwright diagnostics can contain typed text, redirects or page content.
      res.writeHead(error.message === "private" ? 423 : 409).end();
    }
  });
}
