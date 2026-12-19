import { randomUUID, timingSafeEqual } from "node:crypto";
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
      const select = () => { page = opened; documentId = randomUUID(); };
      select();
      opened.on("framenavigated", frame => {
        if (opened === page && frame === opened.mainFrame()) documentId = randomUUID();
      });
      opened.on("close", () => {
        if (opened === page) { page = next.pages().at(-1); documentId = randomUUID(); }
      });
    });
    context = next;
    await next.newPage();
  }
  function report(result) {
    if (!held.length) return result;
    const sends = [...new Set(held)];
    held = [];
    return { ...result, held: sends, notice: "The page tried to send data and it was not sent. Sending is the owner's decision: prepare it, then ask with request_desktop_handoff so the owner reviews and sends it in private control." };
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
      if (action.type === "reopen") await navigate(action.url);
      return { lease };
    }
    if (owner && action.type === "view") {
      if (lease && lease !== action.lease) return { locked: true };
      return { ...await frame(), private: !!lease };
    }
    if (owner && action.type === "release" && !lease && lastRelease === action.lease && lastRelease)
      return { released: true };
    if (owner && (!lease || action.lease !== lease)) throw Error("stale");
    if (action.type === "stop") {
      stopped = true;
      await browser.close();
      return { stopped: true };
    }
    if (owner && action.type === "release") {
      // Discard the entire private DOM, JS, history, form values and clipboard.
      // Only cookies move into a fresh context. Never replay a POST or a URL token.
      const url = new URL(page.url());
      const cookies = await context.cookies();
      privateContext = undefined;
      await context.close();
      await newContext(cookies);
      if (allowed(url.href)) await navigate(url.origin + url.pathname);
      lastRelease = lease;
      lease = undefined;
      return { released: true };
    }
    if (!owner && action.type === "open") {
      if (action.url) await navigate(action.url);
      return { status: "running", origins, ...viewport };
    }
    if (!owner && action.type === "screenshot") return report(await frame());
    if (!page || !allowed(page.url())) throw Error("denied");
    if (owner && (action.documentId !== documentId || action.origin !== new URL(page.url()).origin))
      throw Error("changed");
    // A sign-in iframe can have a different destination than the displayed
    // top-level origin. Never forward owner keystrokes into a hidden origin.
    if (owner && (action.type === "type" || action.type === "key")) {
      for (const frame of page.frames()) {
        if (frame !== page.mainFrame() && new URL(frame.url()).origin !== action.origin &&
            await frame.evaluate(() => document.hasFocus())) throw Error("changed");
      }
      if (documentId !== action.documentId) throw Error("changed");
    }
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
    return owner ? { applied: true } : report({ applied: true });
  }
  return (actor, action) => {
    const result = tail.then(() => perform(actor, action));
    tail = result.catch(() => {});
    return result;
  };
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
