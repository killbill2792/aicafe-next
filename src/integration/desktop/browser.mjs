import { spawn } from "node:child_process";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { connect as dialDirect } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

// The café computer (docs/cafe-computer-plan.md). Two accounts:
// - the worker's own account (admin) runs Screen Relay and this controller, and alone can read the relay's
//   session token and the X authority of the owner's screen;
// - `cafe` (no admin rights) runs the employee's desktop, Chrome with the café's sign-ins, and every program
//   the employee opens. Nothing the employee can start runs as the worker's account;
// - `cafeowner` (no admin rights) runs only the owner's Chrome during a take-over;
// - `tools` (no admin rights, no access to `cafe`'s Chrome profile) runs the employee's commands, in its workspace
//   folder, which also holds chat attachments (uploads/) and the owner's uploads.
// The employee's desktop is display :1. When the owner takes control, the employee's programs are paused and
// the owner gets a clean screen, display :2, with a fresh Chrome on the same profile. The screen's authority,
// the Chrome process and, for the take-over, the profile belong to `cafeowner`, so no employee program can open
// the screen, read the profile or attach to the browser, even one that starts late. Give-back destroys that
// screen and hands the profile back.
export const CAFE = "cafe", OWNER = "cafeowner", TOOLS = "tools";
// The employee's workspace (WORKSPACE in src/integration/vercel-desktop.ts names the same folder).
export const WORKSPACE = "/home/" + TOOLS + "/workspace";
// A command's output up to this size is returned whole. Longer output is returned as its first and last part, and the
// whole output stays in a file in the workspace: the provider keeps only the start and end of a long tool result.
export const OUTPUT_LIMIT = 20_000, OUTPUT_HEAD = 5_000, OUTPUT_TAIL = 15_000;
// Owner downloads and uploads stay within the app's request size.
export const FILE_LIMIT = 4_000_000;
// A command runs as `tools` in a folder of the workspace, with input closed and its output in a file ($3).
export const SHELL_SCRIPT = 'mkdir -p -- "${3%/*}"; exec > "$3" 2>&1 < /dev/null; cd -- "$1" || exit 1; exec bash -lc "$2"';
// A path inside the workspace: relative (or under the workspace folder), with no parent steps.
export function inWorkspace(value) {
  if (typeof value !== "string") return undefined;
  const relative = value.startsWith(WORKSPACE + "/") ? value.slice(WORKSPACE.length + 1) : value === WORKSPACE ? "" : value;
  const parts = relative.split("/").filter(part => part && part !== ".");
  if (relative.startsWith("/") || parts.some(part => part === ".." || /[\\\0]/.test(part))) return undefined;
  return parts.length ? WORKSPACE + "/" + parts.join("/") : WORKSPACE;
}
// Outside both homes, so whichever account holds it can reach it; the parent only lets accounts pass through.
export const PROFILE = "/srv/aicafe/profile";
// The owner's Chrome profile, new for each take-over: only the sign-in cookies cross between it and the
// employee's profile, so nothing the employee left in its own profile runs in the browser the owner types in.
export const OWNER_PROFILE = "/srv/aicafe/owner";
export const EMPLOYEE_DISPLAY = ":1", OWNER_DISPLAY = ":2";
export const SCREEN = { width: 1280, height: 720 };
const CHROME = "/usr/bin/google-chrome";
const WRAPPER = "/usr/local/bin/aicafe-chrome";
// Starts Chrome as `cafeowner` on the owner's screen, for a sign-in the worker types there (toSignIn).
export const OWNER_WRAPPER = "/usr/local/bin/aicafe-owner-chrome";
const OWNER_COOKIE = "/home/" + OWNER + "/.Xauthority";
const POLICY = "/etc/opt/chrome/policies/managed/aicafe.json";
const SUDOERS = "/etc/sudoers.d/aicafe";
// Chrome machine policy. Extensions are refused in both Chromes. Developer tools are refused only in the owner's
// Chrome, because that policy also refuses the DevTools Protocol that Playwright drives the employee's Chrome with.
// Both Chromes continue where they left off (RestoreOnStartup 1): Chrome then saves sign-in cookies that have no
// expiry and reloads them at the next start, so those sign-ins survive the switch between the two Chromes.
const cafePolicy = { ExtensionInstallBlocklist: ["*"], RestoreOnStartup: 1 };
// Translation is off here, not with a --disable-features argument: Chrome keeps only the last one, and Playwright's own
// also stops Chrome fetching tens of megabytes of its own models in the background.
export const employeePolicy = { ...cafePolicy, TranslateEnabled: false };
export const ownerPolicy = { ...cafePolicy, DeveloperToolsAvailability: 2 };
// For the Chrome a login is typed in (toSignIn): it opens no connection of its own accord, such as looking up the address of
// a link before anyone follows it, because the request routes do not see those.
export const signInPolicy = { ...employeePolicy, NetworkPredictionOptions: 2, WebRtcIPHandling: "disable_non_proxied_udp" };
// Copies one sign-in file ($1) over another ($2) for account $3. The destination is replaced only by a valid source,
// in one rename, so a missing or half-made source never costs the sign-ins already there. Only a plain file at
// exactly that path is read, and the destination folder is a real folder, so a link the employee planted in its
// profile cannot point root at another file. (`PROFILE` itself sits in a root-owned folder.)
export const CARRY_SCRIPT = 'd=$(dirname -- "$2"); [ -L "$d" ] && rm -f -- "$d"; install -d -o "$3" -g "$3" -m 700 -- "$d"; ' +
  'if [ "$(realpath -m -- "$1")" = "$1" ] && [ -f "$1" ] && [ ! -L "$1" ]; then ' +
  'rm -f -- "$2.new"; install -o "$3" -g "$3" -m 600 -- "$1" "$2.new"; mv -f -- "$2.new" "$2"; rm -f -- "$2-journal"; fi';
// Chrome saves the employee's downloads here as `cafe`; each finished one is copied into the workspace's Downloads
// folder by `tools`, so the two accounts still never write in each other's folders.
export const DOWNLOADS = "/srv/aicafe/downloads";
export const DOWNLOADED = WORKSPACE + "/Downloads";
// Keeps a download from its input as `tools`, under its own name ($1) in DOWNLOADED ($2) and beside an earlier one of
// that name as a browser does, and prints the name it got. It is named only once all its bytes ($3) are there.
export const KEEP_SCRIPT = 'mkdir -p -- "$2"; part=$(mktemp -- "$2/.part-XXXXXX"); cat > "$part"; ' +
  '[ "$(stat -c %s -- "$part")" = "$3" ] || { rm -f -- "$part"; exit 1; }; ' +
  'stem=${1%.*} ext=${1##*.}; if [ "$stem" = "$1" ]; then ext=; else ext=.$ext; fi; name=$1 n=1; ' +
  'until ln -T -- "$part" "$2/$name" 2>/dev/null; do [ -e "$2/$name" ] || { rm -f -- "$part"; exit 1; }; n=$((n+1)); name="$stem ($n)$ext"; done; ' +
  'rm -f -- "$part"; printf %s "$name"';
// A download's own name as one plain file name.
export function fileName(value) {
  const name = String(value ?? "").split(/[/\\]/).at(-1).replace(/[\x00-\x1f\x7f]/g, "").replace(/^[.\s]+|[.\s]+$/g, "");
  const dot = name.lastIndexOf("."), ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : "";
  return (name.slice(0, name.length - ext.length).slice(0, 100) + ext) || "download";
}
// How long Chrome is given to close as it does from its own menu before a switch fails (or, turning off, ends it).
export const CHROME_CLOSE_WAIT = 30_000;

// Screen Relay viewer passes for the owner. Only this account holds the relay's session token; a pass can
// stream (watch) or stream and drive the screen (control), never screenshot or read the clipboard, and
// revoking it closes its connection.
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
    async revoke(id) {
      const response = await fetcher(base + "/grants/" + id, { method: "DELETE", headers: auth, redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!response.ok && response.status !== 404) throw Error("revoke");
    },
  };
}

// PNG width and height, from the IHDR chunk Screen Relay's screenshot starts with.
export function pngSize(bytes) {
  const data = Buffer.from(bytes);
  if (data.length < 24 || data.readUInt32BE(12) !== 0x49484452) throw Error("image");
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

// ---- Signing in with a login the owner typed on the card or saved (docs/cafe-computer-plan.md, section 4a) ----
// It is typed on the owner's clean screen, in a new Chrome of `cafeowner`, while the employee's programs are paused and
// its Chrome is closed. Only cookies go back. No answer, error or log holds what was typed.
export const SIGN_IN_WAITS = { open: 20_000, form: 10_000, submit: 2_000, refused: 4_000, settled: 2_000, answer: 25_000 };
const NAMES_USER = /user|e-?mail|log-?_?in|phone|mobile|account|member|identifier/i;
const NAMES_CODE = /\b(otp|totp|2fa|mfa)\b|one.?time|passcode|verification|security.?code|auth\w*.?code|log.?in.?code|digit.?code/i;
const ASKS_MORE = /challenge|checkpoint|verif|two.?factor|two.?step|2fa|mfa|\botp\b/i;
const SIGN_IN_PAGE = /sign.?in|log.?in|logon|auth|account|session|sso/i;
const SAYS_NO = /lock(ed|out)|suspend|disabled|deactivat|denied|forbidden|too many|try again|went wrong|expired|unavailable|maintenance|\berror\b|not (found|allowed|authori[sz]ed)|unable|couldn.?t|invalid|incorrect|failed/i;
/** What a page says about itself, and whether it offers to sign out, which only someone signed in is offered. Runs in the page. */
const readPage = () => ({
  words: [document.title, ...[...document.querySelectorAll("h1, h2, [role=alert]")].map(el => el.textContent)].join(" "),
  blank: !document.body?.innerText.trim(),
  out: !!document.querySelector(["logout", "log-out", "log_out", "logoff", "signout", "sign-out", "sign_out", "signoff"].map(way => `a[href*="${way}" i], form[action*="${way}" i]`).join(", "))
    || [...document.querySelectorAll("a, button, [role=menuitem]")].some(el => /^\s*(log|sign)[\s-]?(out|off)\s*$/i.test(el.textContent)),
});
// Checks that a person is there. An invisible one draws no frame that can be seen.
const CHECKS_PEOPLE = /recaptcha|hcaptcha\.com|challenges\.cloudflare\.com|arkoselabs|funcaptcha/i;
const HUMAN_CHECK = ["recaptcha/api2/bframe", "recaptcha/enterprise/bframe", "hcaptcha.com", "challenges.cloudflare.com", "arkoselabs", "funcaptcha"]
  .map(part => 'iframe[src*="' + part + '"]:visible').join(", ");
/** The usual ways a page writes the password, to tell the owner that it was sent and to keep it out of an answer. What may
 * leave never depends on them: a page can write it in any way it likes. */
const written = secret => [...new Set([secret, encodeURIComponent(secret), new URLSearchParams({ s: secret }).toString().slice(2),
  JSON.stringify(secret).slice(1, -1), Buffer.from(secret).toString("base64").replace(/=+$/, "")])];
/** The fields a person sees in the page itself. One inside a frame is not the page's, whoever the frame belongs to. */
async function fieldsOf(page) {
  const seen = [];
  for (const handle of await page.locator("input:visible").elementHandles())
    seen.push({ handle, ...await handle.evaluate(el => ({ type: el.type, auto: el.autocomplete ?? "", usable: !el.disabled && !el.readOnly,
      hint: [el.name, el.id, el.placeholder, el.getAttribute("aria-label"), ...[...el.labels ?? []].map(label => label.textContent)].join(" ") })) });
  return seen;
}
/** Where a login goes: one password field and the name before it, or the name alone when the password has its own step.
 * A page with two password fields sets a new password, so nothing is typed there. */
function loginForm(fields) {
  const passwords = fields.filter(field => field.type === "password" && field.usable);
  if (passwords.length > 1 || passwords[0]?.auto.includes("new-password")) return undefined;
  const [password] = passwords;
  const texts = (password ? fields.slice(0, fields.indexOf(password)) : fields)
    .filter(field => ["text", "email", "tel"].includes(field.type) && field.usable && !field.auto.includes("one-time-code") && !NAMES_CODE.test(field.hint));
  const names = texts.filter(field => /username|email/.test(field.auto) || field.type === "email" || NAMES_USER.test(field.hint));
  if (password) return { password, user: names.at(-1) ?? (texts.length === 1 ? texts[0] : undefined) };
  const user = names.find(field => field.auto.includes("username")) ?? (names.length === 1 ? names[0] : undefined);
  return user && { user };
}
/** The one way out of the Chrome a login is typed in: a proxy on this computer that every connection of that Chrome goes
 * through, whatever opens it, such as a page, a frame, a worker, a socket or an upload that is still running. `limit` cuts
 * every connection to another place than `site` at once, and opens no new one for as long as `holds` says so. */
export async function openGate(dial = (port, host) => dialDirect({ port, host })) {
  const tunnels = new Map();
  // Never to this computer itself, where the worker's own services answer.
  let limited = () => true;
  const may = place => !/^(localhost|127\.|0\.0\.0\.0|\[::)/i.test(place) && limited(place);
  const track = (to, socket) => { tunnels.set(socket, to); socket.on("error", () => {}); socket.on("close", () => tunnels.delete(socket)); };
  // A page without encryption, on its way to one that has it. No login is ever typed on one.
  const server = createServer((req, res) => {
    const to = URL.parse(req.url);
    if (to?.protocol !== "http:" || !may(to.hostname + ":" + (to.port || 80))) return void req.socket.destroy();
    track(to.hostname + ":" + (to.port || 80), req.socket);
    const on = httpRequest({ createConnection: () => dial(Number(to.port || 80), to.hostname), method: req.method, path: to.pathname + to.search, headers: { ...req.headers, connection: "close" } },
      answer => { res.writeHead(answer.statusCode, answer.headers); answer.pipe(res); });
    on.on("error", () => req.socket.destroy());
    req.pipe(on);
  });
  server.on("connect", (req, socket, head) => {
    const to = URL.parse("https://" + req.url), port = Number(to?.port || 443), place = to?.hostname + ":" + port;
    socket.on("error", () => {});
    if (!to || !may(place)) return void socket.destroy();
    const out = dial(port, to.hostname.replace(/^\[|\]$/g, ""));
    track(place, socket);
    out.on("error", () => socket.destroy());
    out.on("close", () => socket.destroy());
    socket.on("close", () => out.destroy());
    out.once("connect", () => { if (socket.destroyed) return; socket.write("HTTP/1.1 200 Connection established\r\n\r\n"); if (head.length) out.write(head); out.pipe(socket); socket.pipe(out); });
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return {
    server: "http://127.0.0.1:" + server.address().port,
    limit(site, holds) {
      const at = new URL(site), own = at.hostname + ":" + (at.port || 443);
      limited = place => place === own || !holds();
      for (const [socket, place] of tunnels) if (!may(place)) socket.destroy();
    },
    close() { limited = () => false; for (const socket of tunnels.keys()) socket.destroy(); server.close(); },
  };
}
/** Signs in at `url` with a login that belongs to `site`, and says only how it went:
 * signed_in (the website itself showed it); refused (the page asks again); more (a code, a passkey, a check for people, or
 * nothing that shows how it went); elsewhere (the login page is on
 * another site, which `page` names, and nothing was typed); blocked (the page tried to send the login to another site,
 * and could not); no_form; unreachable. */
export async function signInto(context, { url, site, username, password }, waits = SIGN_IN_WAITS, gate = undefined) {
  const forms = written(password), carries = text => !!text && forms.some(form => text.includes(form));
  let astray = false, onward = false, checking = false, kept = false, pending = 0, sent = 0, answered = 0, broken = false;
  // From when the password is typed, nothing leaves its site for another one, whatever it holds: what a page has hidden in a
  // request can't be read, and even which address it asks for can spell it. `gate` holds that for every connection. The routes
  // here hold it for each request too, and see what was tried. What the page already had from other sites, such as
  // its scripts, is answered from here instead. It ends once the site itself has sent the browser on, because the next site's
  // page never had the password.
  let typed = false;
  const had = new Map();
  const holdsIt = () => typed && context.pages().some(open => !/^https?:$/.test(URL.parse(open.url())?.protocol ?? "") || open.frames().some(frame => URL.parse(frame.url())?.origin === site));
  // A new window's first request has no frame yet.
  const inFrame = request => { try { return !!request.frame().parentFrame(); } catch { return false; } };
  await context.route("**/*", route => {
    const request = route.request(), address = request.url(), plain = request.method() === "GET";
    if (URL.parse(address)?.origin === site) return route.fallback();
    const said = carries(address) || carries(request.postData());
    if (!said && !holdsIt()) return route.fallback();
    if (!said && plain && had.has(address)) return had.get(address).then(saved => saved ? route.fulfill(saved) : route.abort("aborted"));
    if (said || !plain && request.isNavigationRequest()) astray = true;
    else if (CHECKS_PEOPLE.test(address)) checking = true;
    else if (request.isNavigationRequest() && !inFrame(request)) onward = true;
    else if (!plain) kept = true;
    // As if the page had changed its mind: it stays where it is, and shows no error page in its place.
    return route.abort("aborted");
  });
  // A socket stays open, so one to another site is never opened: the login could follow on it.
  await context.routeWebSocket("**/*", socket => URL.parse(socket.url())?.host === new URL(site).host ? socket.connectToServer() : socket.close());
  // Two ways out that no route sees.
  await context.addInitScript(() => { for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport"]) delete window[name]; });
  const page = context.pages()[0] ?? await context.newPage();
  const now = () => URL.parse(page.url());
  const atSite = () => now()?.origin === site;
  // Counts what the page asks its site for: a form that was sent, and whether its answer has come.
  const asks = new Set();
  page.on("request", request => {
    if (request.method() === "GET" && !(request.isNavigationRequest() && request.frame() === page.mainFrame())) return;
    if (URL.parse(request.url())?.origin === site) { sent++; asks.add(request); pending = asks.size; }
  });
  const over = request => { if (asks.delete(request)) { pending = asks.size; answered = Date.now(); } };
  page.on("response", response => {
    const request = response.request(), other = request.method() === "GET" && !request.isNavigationRequest() && URL.parse(request.url())?.origin !== site;
    // The body arrives unpacked, so the headers about its packing no longer fit.
    if (!typed && other && response.ok()) had.set(request.url(), response.body().then(body => ({ status: response.status(), body,
      headers: Object.fromEntries(Object.entries(response.headers()).filter(([name]) => !/^content-(encoding|length)$/i.test(name))) })).catch(() => undefined));
  });
  page.on("response", response => { if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) broken = response.status() >= 400; });
  page.on("requestfinished", over);
  page.on("requestfailed", over);
  // A page that is changing answers later. Its error can hold what was typed, so it goes no further.
  const read = async work => { try { return await work(); } catch { return undefined; } };
  const until = async (wait, work) => {
    for (const end = Date.now() + wait; ;) {
      const found = await read(work);
      if (found || Date.now() >= end) return found;
      await delay(200);
    }
  };
  // The answer names a page without its query, and never one that repeats the password.
  const result = (outcome, at = now()) => {
    let read = at?.pathname ?? "";
    try { read = decodeURIComponent(read); } catch {}
    return { outcome, ...(at?.protocol === "https:" && !carries(at.pathname) && !carries(read) ? { page: at.origin + at.pathname } : {}) };
  };
  // A field is typed into only while it belongs to the page itself, at the login's own site. The document a field is in
  // never changes its site, and a field of a page that has gone takes nothing.
  async function type(field, value) {
    const frame = await field.handle.ownerFrame();
    if (frame !== page.mainFrame() || URL.parse(frame.url())?.origin !== site
      || !await field.handle.evaluate((el, own) => el.ownerDocument.defaultView === window && window.top === window && location.origin === own, site)) throw Error("site");
    await field.handle.fill(value, { timeout: 5_000 });
  }
  // Enter first, as a person does. A page that only listens to its button gets one press of it.
  async function submit(field) {
    const before = sent;
    await field.handle.press("Enter", { timeout: 5_000 }).catch(() => {});
    if (await until(waits.submit, () => sent > before || astray || field.handle.isVisible().then(seen => !seen))) return;
    const own = await field.handle.evaluateHandle(el => el.form?.querySelector('button[type="submit"], input[type="submit"]')
      ?? [...el.form?.querySelectorAll("button:not([type])") ?? []].at(-1) ?? null);
    const button = own.asElement() ?? await page.getByRole("button", { name: /^\s*(sign|log)\s?-?in\s*$|^\s*(continue|next|submit)\s*$/i }).first().elementHandle({ timeout: 500 }).catch(() => null);
    await button?.click({ timeout: 2_000 }).catch(() => {});
  }
  if (!await read(() => page.goto(url, { waitUntil: "domcontentloaded", timeout: waits.open }).then(() => true))) return { outcome: "unreachable" };
  let strangers = 0;
  let form = await until(waits.form, async () => {
    const found = loginForm(await fieldsOf(page));
    if (!found) return undefined;
    if (atSite()) return found;
    // Another site's login page counts once it has stayed: a sign-in can pass through one on its way.
    return ++strangers > 4 ? "elsewhere" : undefined;
  });
  if (form === "elsewhere") return result("elsewhere");
  if (!form) return result("no_form");
  // The name alone is asked for on many pages for other reasons, such as a newsletter.
  const twoSteps = !form.password, first = now()?.pathname;
  if (twoSteps && !SIGN_IN_PAGE.test(page.url() + " " + await read(() => page.title()))) return result("no_form");
  try {
    if (form.user) await type(form.user, username);
    if (twoSteps) {
      await submit(form.user);
      form = await until(waits.form, async () => { const next = loginForm(await fieldsOf(page)); return next?.password && atSite() ? next : undefined; });
      if (!form) return result(atSite() && await read(async () => loginForm(await fieldsOf(page))?.user) && now()?.pathname === first ? "refused" : "more");
    }
    typed = true;
    gate?.limit(site, holdsIt);
    await type(form.password, password);
    answered = Date.now();
  } catch { return result("no_form"); }
  // Whether it was sent shows in what the page does next.
  const asked = sent;
  await read(() => submit(form.password));
  const began = Date.now();
  let calm;
  while (Date.now() - began < waits.answer) {
    await delay(250);
    const fields = await read(() => fieldsOf(page));
    if (!fields || pending || await read(() => page.evaluate(() => document.readyState)) !== "complete") { calm = undefined; continue; }
    const again = fields.some(field => field.type === "password") || twoSteps && now()?.pathname === first && !!loginForm(fields)?.user;
    const more = fields.some(field => field.auto.includes("one-time-code") || ["text", "tel", "number"].includes(field.type) && NAMES_CODE.test(field.hint))
      || !again && ASKS_MORE.test(now()?.pathname ?? "") || !!await read(() => page.locator(HUMAN_CHECK).count());
    // A page that failed says nothing about the login, so the owner looks at the screen.
    const state = more ? "more" : again ? "refused" : broken || now()?.protocol !== "https:" ? "unclear" : "signed_in";
    if (calm?.state !== state) calm = { state, since: Date.now() };
    if (Date.now() - calm.since < (state === "refused" ? waits.refused : waits.settled) || Date.now() - answered < waits.settled) continue;
    const end = ending(state), place = now();
    return result(end === "signed_in" && !await shown(place) ? "more" : end, place);
  }
  return result(ending(calm?.state === "refused" ? "refused" : "unclear"));
  // No password field is no proof: a page about a locked account has none either. The website shows that someone is signed in
  // when it offers to sign out, or when its own sign-in page, opened again, no longer asks for a login.
  async function shown(place) {
    const own = await read(() => page.evaluate(readPage));
    if (!own || SAYS_NO.test(place.pathname + " " + own.words)) return false;
    if (own.out === true) return true;
    broken = false;
    if (!await read(() => page.goto(url, { waitUntil: "domcontentloaded", timeout: waits.open }).then(() => true))) return false;
    let still;
    for (const end = Date.now() + waits.form; Date.now() < end;) {
      await delay(250);
      const fields = await read(() => fieldsOf(page));
      if (!fields || await read(() => page.evaluate(() => document.readyState)) !== "complete") { still = undefined; continue; }
      const asks = fields.some(field => field.type === "password") || !!loginForm(fields)?.user && SIGN_IN_PAGE.test(page.url() + " " + await read(() => page.title()));
      if (still?.asks !== asks) still = { asks, since: Date.now() };
      if (Date.now() - still.since < waits.settled) continue;
      const again = await read(() => page.evaluate(readPage));
      return !asks && !broken && !onward && !!again && !again.blank && !SAYS_NO.test(now()?.pathname + " " + again.words);
    }
    return false;
  }
  // What was held back can be why a page stands still, so then it is no word on the login: the owner finishes on the screen.
  function ending(state) {
    if (["refused", "unclear"].includes(state) && (astray || kept && sent === asked)) return "blocked";
    return state === "unclear" || onward || state === "refused" && checking ? "more" : state;
  }
}

// One-time, idempotent machine setup, as root. The wrappers start Chrome as another account for Playwright, keeping the
// control pipe (file descriptors 3 and 4) that sudo would otherwise close.
export function setupScript(worker) {
  if (!/^[a-z_][a-z0-9_-]*$/.test(worker) || worker === CAFE) throw Error("worker");
  return [
    "id " + CAFE + " >/dev/null 2>&1 || useradd -m -s /bin/bash " + CAFE,
    "id " + OWNER + " >/dev/null 2>&1 || useradd -m -s /usr/sbin/nologin " + OWNER,
    "id " + TOOLS + " >/dev/null 2>&1 || useradd -m -s /bin/bash " + TOOLS,
    "chmod 750 /home/" + CAFE + " /home/" + OWNER + " /home/" + TOOLS,
    "install -d -o " + TOOLS + " -g " + TOOLS + " -m 750 " + WORKSPACE + " " + WORKSPACE + "/uploads",
    "install -d -o root -g root -m 711 " + PROFILE.slice(0, PROFILE.lastIndexOf("/")),
    "install -d -o " + CAFE + " -g " + CAFE + " -m 700 " + PROFILE + " " + DOWNLOADS,
    "printf 'Defaults:" + worker + " closefrom_override\\n' > " + SUDOERS + ".new && chmod 440 " + SUDOERS + ".new && visudo -cqf " + SUDOERS + ".new && mv " + SUDOERS + ".new " + SUDOERS,
    "printf '#!/bin/sh\\nexec sudo -n -C 5 -u " + CAFE + " -H -- env DISPLAY=" + EMPLOYEE_DISPLAY + " XAUTHORITY=/home/" + CAFE + "/.Xauthority " + CHROME + " \"$@\"\\n' > " + WRAPPER + " && chmod 755 " + WRAPPER,
    "printf '#!/bin/sh\\nexec sudo -n -C 5 -u " + OWNER + " -H -- env DISPLAY=" + OWNER_DISPLAY + " XAUTHORITY=" + OWNER_COOKIE + " " + CHROME + " \"$@\"\\n' > " + OWNER_WRAPPER + " && chmod 755 " + OWNER_WRAPPER,
    "install -d -m 755 " + POLICY.slice(0, POLICY.lastIndexOf("/")),
  ].join("\n");
}

// The machine operations the controller needs. `run(cmd, args, options)` runs a command and returns its stdout;
// `start(cmd, args, env)` starts a long-running program in the background.
export function cafeMachine({ run, start, exec = () => Promise.reject(Error("exec")), relay, publicUrl, state, sessionFile, launch, worker, closeWait = CHROME_CLOSE_WAIT,
  files = { exists: existsSync, read: path => readFileSync(path, "utf8") } }) {
  const sudo = (args, input) => run("sudo", ["-n", ...args], input === undefined ? {} : { input });
  const cookieDir = state + "/x";
  const cookie = display => cookieDir + "/" + (display === OWNER_DISPLAY ? "owner" : "employee");
  const ownerCookie = OWNER_COOKIE;
  const quiet = fn => { try { fn(); } catch {} };
  async function waitFor(check, what, tries = 50) {
    for (let i = 0; i < tries; i++) { if (check()) return; await delay(100); }
    throw Error(what);
  }
  function alive(pattern, user) {
    try { run("pgrep", [...(user ? ["-u", user] : []), "-f", pattern]); return true; } catch { return false; }
  }
  async function display(name) {
    quiet(() => run("pkill", ["-f", "^Xvfb " + name + " "]));
    await waitFor(() => !alive("^Xvfb " + name + " "), "display");
    quiet(() => run("rm", ["-f", cookie(name)]));
    run("install", ["-d", "-m", "700", cookieDir]);
    run("sh", ["-ec", "umask 077; : > \"$1\"; xauth -q -f \"$1\" add \"$2\" . \"$(mcookie)\"", "sh", cookie(name), name]);
    start("Xvfb", [name, "-screen", "0", SCREEN.width + "x" + SCREEN.height + "x24", "-auth", cookie(name), "-nolisten", "tcp"]);
    await waitFor(() => files.exists("/tmp/.X11-unix/X" + name.slice(1)), "display");
  }
  function policy(value) {
    sudo(["tee", POLICY], JSON.stringify(value));
    // Fail closed: a Chrome is started only under the policy this step wrote.
    if (JSON.stringify(JSON.parse(sudo(["cat", POLICY]))) !== JSON.stringify(value)) throw Error("policy");
  }
  // A user's Chrome browser processes (not its renderers, GPU or network helpers).
  function browsers(user) {
    let list = "";
    try { list = run("ps", ["-u", user, "-o", "pid=,comm=,args="]); } catch {}
    return list.split("\n").map(line => line.trim().match(/^(\d+)\s+(\S+)\s+(.*)$/))
      .filter(m => m && m[2] === "chrome" && !m[3].includes("--type=")).map(m => m[1]);
  }
  // Chrome closes on SIGTERM as it does from its own menu: it writes its profile, cookies included, before it
  // exits. Its helpers are ended only after the browser has gone. A browser that does not close fails the step
  // (the caller stays paused and retries); only `force`, where nothing claims the profile was saved, kills it.
  async function closeChrome(user, everything, force = false) {
    const pids = browsers(user);
    for (const pid of pids) quiet(() => sudo(["kill", "-CONT", pid]));
    for (const pid of pids) quiet(() => sudo(["kill", "-TERM", pid]));
    try { await waitFor(() => browsers(user).length === 0, "chrome", closeWait / 100); }
    catch (error) { if (!force) throw error; }
    quiet(() => sudo(["pkill", "-KILL", "-u", user, ...(everything ? [] : ["-f", "/opt/google/chrome/"])]));
    await waitFor(() => !alive(everything ? "." : "/opt/google/chrome/", user), "chrome");
  }
  // Every Chrome process of the `cafe` account ends, so nothing the employee (or a site) did inside it keeps running.
  const endChrome = force => closeChrome(CAFE, false, force);
  // The owner's browser and everything it started.
  const endOwner = force => closeChrome(OWNER, true, force);
  // The employee does nothing while the owner is in control: every `cafe` process is stopped, including one that
  // started meanwhile. Privacy does not depend on this (the owner's screen and browser are another account's).
  function pause() {
    for (let round = 0; ; round++) {
      quiet(() => sudo(["pkill", "-STOP", "-u", CAFE]));
      quiet(() => sudo(["pkill", "-STOP", "-u", TOOLS]));
      let list = "";
      try { list = run("ps", ["-u", CAFE + "," + TOOLS, "-o", "stat="]); } catch {}
      if (list.split("\n").map(s => s.trim()).filter(Boolean).every(s => s.startsWith("T") || s.startsWith("Z"))) return;
      if (round === 4) throw Error("pause");
    }
  }
  // `sudo` stops itself when the program it started is stopped, and is not continued with it. One left stopped keeps a
  // command from ever ending, and holds up turning the computer off until Vercel gives up on it.
  const wakeSudo = () => quiet(() => sudo(["pkill", "-CONT", "-x", "sudo"]));
  function resume() {
    quiet(() => sudo(["pkill", "-CONT", "-u", CAFE]));
    quiet(() => sudo(["pkill", "-CONT", "-u", TOOLS]));
    wakeSudo();
  }
  // Every program of the employee ends.
  function endEmployee() {
    quiet(() => sudo(["pkill", "-KILL", "-u", CAFE]));
    quiet(() => sudo(["pkill", "-KILL", "-u", TOOLS]));
    wakeSudo();
  }
  // Never follow a link the employee may have planted: ownership changes apply to links themselves.
  const own = user => sudo(["chown", "-R", "-P", "-h", user + ":" + user, PROFILE]);
  // Copies one file between the two profiles as root while the employee is paused (CARRY_SCRIPT).
  function carry(from, to, user) {
    sudo(["sh", "-ec", CARRY_SCRIPT, "sh", from, to, user]);
  }
  // The last page the owner's Chrome visited, from its own history (written when it closed).
  function lastVisit() {
    try {
      return sudo(["-u", OWNER, "python3", "-c", "import sqlite3,sys\n" +
        "c=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True)\n" +
        "r=c.execute('select u.url from visits v join urls u on u.id=v.url order by v.visit_time desc limit 1').fetchone()\n" +
        "print(r[0] if r else '')", OWNER_PROFILE + "/Default/History"]).trim() || undefined;
    } catch { return undefined; }
  }
  function relayDown() {
    let running = false;
    try { running = JSON.parse(run(relay, ["status", "--json"])).session?.running === true; } catch {}
    if (running) run(relay, ["down"]);
    // Every viewer pass ends with the relay process.
    let still = false;
    try { still = JSON.parse(run(relay, ["status", "--json"])).session?.running === true; } catch {}
    if (still) throw Error("relay");
  }
  let current;
  // The owner's last page, read before their profile is deleted and kept until a give-back has finished.
  let ownerPage;
  // The one place an owner profile ends, so a sign-in made in private control is never lost: its Chrome is closed,
  // only its cookies come back to the employee's profile, then it is deleted. Every way private control can end
  // goes through here: give-back, turning the computer off, a new take-over after a give-back that failed part-way,
  // and the next start after the computer stopped on its own. A step repeated after this finds no owner profile.
  async function bringHome(force) {
    await endOwner(force);
    if (sudo(["sh", "-c", "test -d " + OWNER_PROFILE + " && echo yes || echo no"]).trim() !== "yes") return;
    ownerPage = lastVisit() ?? ownerPage;
    carry(OWNER_PROFILE + "/Default/Cookies", PROFILE + "/Default/Cookies", CAFE);
    sudo(["rm", "-rf", "--", OWNER_PROFILE]);
  }
  // The employee's Chrome ends, its programs pause, and a new screen and a new profile are made for `cafeowner`.
  async function cleanScreen(rules) {
    await endChrome();
    pause();
    // An owner profile left by a give-back that failed part-way still holds the owner's sign-in: it comes home
    // before a new one is made.
    await bringHome();
    ownerPage = undefined;
    policy(rules);
    await display(OWNER_DISPLAY);
    sudo(["install", "-o", OWNER, "-g", OWNER, "-m", "600", cookie(OWNER_DISPLAY), ownerCookie]);
    // A new profile with only the café's sign-in cookies (bringHome above removed any earlier one).
    sudo(["install", "-d", "-o", OWNER, "-g", OWNER, "-m", "700", OWNER_PROFILE, OWNER_PROFILE + "/Default"]);
    carry(PROFILE + "/Default/Cookies", OWNER_PROFILE + "/Default/Cookies", OWNER);
  }
  function relayOn(name) {
    relayDown();
    run(relay, ["up", "-d", "--display", name, "--bind", "0.0.0.0", "--public", publicUrl, "--audio-output", "off", "--mic", "off", "--json"],
      { env: { XAUTHORITY: cookie(name) } });
    const session = JSON.parse(files.read(sessionFile));
    if (session.display !== name) throw Error("relay");
    current = { base: "http://127.0.0.1:" + session.port, token: files.read(session.tokenFile).trim() };
    return current;
  }
  return {
    get relay() { return current; },
    async boot() {
      sudo(["sh", "-ec", setupScript(worker)]);
      relayDown();
      await endChrome(true);
      endEmployee();
      await bringHome(true);
      quiet(() => run("pkill", ["-f", "^Xvfb " + OWNER_DISPLAY + " "]));
      quiet(() => sudo(["rm", "-f", ownerCookie]));
      own(CAFE);
      policy(employeePolicy);
      await display(EMPLOYEE_DISPLAY);
      sudo(["install", "-o", CAFE, "-g", CAFE, "-m", "600", cookie(EMPLOYEE_DISPLAY), "/home/" + CAFE + "/.Xauthority"]);
      start("sudo", ["-n", "-u", CAFE, "-H", "--", "env", "DISPLAY=" + EMPLOYEE_DISPLAY, "XAUTHORITY=/home/" + CAFE + "/.Xauthority",
        "dbus-launch", "--exit-with-session", "startxfce4"]);
      return relayOn(EMPLOYEE_DISPLAY);
    },
    // The employee's Chrome, driven by Playwright, as `cafe` on the employee's display.
    async employee() {
      await endChrome();
      // Chrome continues where it left off only for the sign-in cookies: its saved tabs are removed, so it opens
      // one page, which the controller sends where the work continues.
      quiet(() => sudo(["-u", CAFE, "sh", "-c", "rm -rf " + PROFILE + "/Singleton* " + PROFILE + "/Default/Sessions " + DOWNLOADS + "/*"]));
      return launch(WRAPPER, PROFILE, DOWNLOADS);
    },
    // Keeps a file Chrome finished downloading in the workspace's Downloads folder and returns its path there.
    async keepDownload(path, name) {
      if (!path.startsWith(DOWNLOADS + "/") || path.slice(DOWNLOADS.length + 1).includes("/")) throw Error("denied");
      const kept = state + "/kept-" + randomUUID();
      const code = await exec("bash", ["-c", 'size=$(sudo -n -u "$1" stat -c %s -- "$2") && sudo -n -u "$1" cat -- "$2" | sudo -n -u "$3" -H -- sh -ec "$4" sh "$5" "$6" "$size" > "$7"',
        "aicafe-keep", CAFE, path, TOOLS, KEEP_SCRIPT, fileName(name), DOWNLOADED, kept]);
      quiet(() => sudo(["-u", CAFE, "rm", "-f", "--", path]));
      try {
        if (code !== 0) throw Error("download");
        return DOWNLOADED + "/" + files.read(kept);
      } finally { quiet(() => run("rm", ["-f", kept])); }
    },
    // The owner's clean screen (plan section 4), where the owner signs in themselves.
    async toOwner(url) {
      await cleanScreen(ownerPolicy);
      // Not automated: no control pipe or debugging port, so nothing can attach to the browser the owner types in.
      start("sudo", ["-n", "-u", OWNER, "-H", "--", "env", "DISPLAY=" + OWNER_DISPLAY, "XAUTHORITY=" + ownerCookie, CHROME,
        "--user-data-dir=" + OWNER_PROFILE, "--no-first-run", "--no-default-browser-check", "--password-store=basic", "--hide-crash-restore-bubble",
        "--window-position=0,0", "--window-size=" + SCREEN.width + "," + SCREEN.height, url ?? "about:blank"]);
      await waitFor(() => alive("/opt/google/chrome/", OWNER), "chrome");
      return relayOn(OWNER_DISPLAY);
    },
    // The same clean screen for a login typed on the card or saved: the worker types it, so this Chrome has a control pipe.
    // Only the worker holds that pipe, and the relay keeps showing the employee's paused screen, never this one.
    async toSignIn(proxy) {
      await cleanScreen(signInPolicy);
      return launch(OWNER_WRAPPER, OWNER_PROFILE, undefined, proxy);
    },
    // Back to the employee: every step is repeatable, and the employee stays paused until all have succeeded.
    async toEmployee() {
      relayDown();
      await bringHome();
      quiet(() => run("pkill", ["-f", "^Xvfb " + OWNER_DISPLAY + " "]));
      await waitFor(() => !alive("^Xvfb " + OWNER_DISPLAY + " "), "display");
      sudo(["rm", "-f", ownerCookie, cookie(OWNER_DISPLAY)]);
      policy(employeePolicy);
      const relayed = relayOn(EMPLOYEE_DISPLAY);
      resume();
      const url = ownerPage;
      ownerPage = undefined;
      return { ...relayed, url };
    },
    // One command as `tools`, ended after `seconds` (its whole process group). Returns its exit code, how long it took
    // and its output, bounded as OUTPUT_LIMIT says.
    async shell(command, folder, seconds) {
      const log = WORKSPACE + "/.shell/" + randomUUID() + ".log";
      const began = Date.now();
      const code = await exec("sudo", ["-n", "-u", TOOLS, "-H", "--", "timeout", "-k", "5", String(seconds), "bash", "-c", SHELL_SCRIPT, "aicafe-shell", folder, command, log]);
      const durationMs = Date.now() - began;
      const as = args => run("sudo", ["-n", "-u", TOOLS, "-H", "--", ...args]);
      let size = 0;
      try { size = Number(as(["stat", "-c", "%s", "--", log]).trim()) || 0; } catch {}
      const result = { exitCode: code, durationMs, cwd: folder, ...(code === 124 || code === 137 ? { timedOut: true } : {}) };
      if (size <= OUTPUT_LIMIT) {
        let output = "";
        try { output = as(["cat", "--", log]); } catch {}
        quiet(() => as(["rm", "-f", "--", log]));
        return { ...result, output };
      }
      return { ...result, output: as(["head", "-c", String(OUTPUT_HEAD), "--", log]) + "\n…\n" + as(["tail", "-c", String(OUTPUT_TAIL), "--", log]),
        outputBytes: size, savedOutput: log };
    },
    // The workspace's files (paths relative to it), newest first. Hidden ones, such as a command's saved output, are the
    // employee's working files, not the owner's.
    files(limit = 1000) {
      let list = "";
      try { list = run("sudo", ["-n", "-u", TOOLS, "-H", "--", "find", WORKSPACE, "-mindepth", "1", "-maxdepth", "8", "-name", ".*", "-prune", "-o", "-type", "f", "-printf", "%T@\t%s\t%P\n"]); } catch {}
      const entries = list.split("\n").filter(Boolean).map(line => line.split("\t")).filter(parts => parts.length >= 3)
        .map(([time, size, ...path]) => ({ path: path.join("\t"), size: Number(size) || 0, modified: Math.round(Number(time) * 1000) || 0 }))
        .sort((a, b) => b.modified - a.modified);
      return { files: entries.slice(0, limit), ...(entries.length > limit ? { truncated: true } : {}) };
    },
    // One file's bytes. Only a regular file inside the workspace (after links) is read.
    read(path) {
      const as = (args, options) => run("sudo", ["-n", "-u", TOOLS, "-H", "--", ...args], options);
      let real = "";
      try { real = as(["realpath", "-e", "--", path]).trim(); } catch { throw Error("missing"); }
      if (!real.startsWith(WORKSPACE + "/")) throw Error("missing");
      let info = "";
      try { info = as(["stat", "-L", "-c", "%s:%F", "--", real]).trim(); } catch { throw Error("missing"); }
      const [size, ...kind] = info.split(":");
      if (kind.join(":") !== "regular file") throw Error("missing");
      if (!(Number(size) <= FILE_LIMIT)) throw Error("large");
      return as(["cat", "--", real], { encoding: "buffer" });
    },
    // Writes one file as `tools`, replacing a file at the same path in one rename.
    write(path, bytes) {
      if (bytes.length > FILE_LIMIT) throw Error("large");
      run("sudo", ["-n", "-u", TOOLS, "-H", "--", "sh", "-ec", 'mkdir -p -- "${1%/*}"; cat > "$1.part"; mv -f -- "$1.part" "$1"', "sh", path], { input: bytes });
    },
    // Turning the computer off keeps a sign-in the owner made in private control. The employee stays paused; a
    // Chrome that does not close in time is ended so the computer still turns off, keeping what it last wrote.
    // Nothing of the employee's is left running: Vercel waits 20 seconds for a program that does not end.
    async stop() {
      try {
        relayDown();
        await bringHome(true);
      } finally { endEmployee(); }
    },
  };
}

// How long the owner's tab can go without checking in before private control comes back to the employee. The
// owner's tab checks in with its "view" every 10 seconds while it holds control (src/presentation/live-browser.tsx),
// so this is about three missed check-ins: a closed tab, not an owner who is reading a code off their phone.
export const OWNER_CHECK_IN = 30_000;

// How long an action waits for a download it started before it answers.
export const DOWNLOAD_WAIT = 8_000;

// One process owns the café computer. All callers (different Vercel functions and conversations) cross this
// queue before touching it. `machine` provides the screens and Chrome; `connect({base, token})` returns the
// relay's {grants, screen} for whichever screen it serves.
export async function desktopController(machine, connect, { checkInWait = OWNER_CHECK_IN, now = Date.now, signInWaits = SIGN_IN_WAITS } = {}) {
  let relay = connect(machine.relay);
  let context, page;
  // seen: when the tab holding the lease last checked in (take, reclaim or view with that lease).
  let lease, lastRelease, seen = 0;
  // employee: the employee's screen is served; owner: the owner's clean screen is up; broken: a switch failed
  // part-way, the employee stays locked out and the owner's next take or give-back retries it.
  let phase = "employee";
  let stopped = false;
  // A login is being typed on the owner's clean screen. Asked meanwhile, the computer says so without waiting its turn.
  let signingIn = false;
  // The address the employee had when the owner took control; give-back reopens it (origin and path only).
  let handback;
  // Sends the page attempted. Reported to the employee once; shown to the owner until they allow or it is sent.
  let held = [], waiting = [];
  // The owner's Allow on a request card lets the employee's Chrome send for two minutes.
  let allowedUntil = 0;
  let tail = Promise.resolve();
  // One conversation uses the computer at a time; another waits until it has been idle for five minutes.
  let holder;
  // Downloads: those under way, and those finished or failed that the employee has not been told about.
  const arriving = new Set(), waitedFor = new Set();
  let arrived = [];
  let watchers = [], controlGrant;
  // The size of the employee's last screenshot: click and scroll positions are its pixels.
  let shown;
  const allowed = value => {
    const url = URL.parse(value);
    return !!url && !url.username && !url.password && (url.protocol === "https:" || url.protocol === "http:");
  };
  // A safety net, not a boundary (plan section 5): data a page tries to send while the employee drives is held
  // until the owner allows it, whoever started it (a click, a timer or a change handler).
  async function attach(next) {
    await next.route("**/*", async route => {
      const request = route.request(), method = request.method();
      if (method === "GET" || method === "HEAD" || method === "OPTIONS" || Date.now() < allowedUntil) return route.continue().catch(() => {});
      const what = method + " " + new URL(request.url()).origin;
      held.push(what);
      if (!waiting.includes(what)) waiting = [...waiting.slice(-9), what];
      // A held form submission answers 204: the browser stays on the filled form (values kept).
      if (request.isNavigationRequest()) return route.fulfill({ status: 204, body: "" }).catch(() => {});
      return route.abort("blockedbyclient").catch(() => {});
    });
    await next.routeWebSocket("**/*", socket => Date.now() < allowedUntil ? socket.connectToServer() : socket.close());
    const select = opened => {
      page = opened;
      opened.on("download", receive);
      opened.on("close", () => { if (opened === page) page = next.pages().at(-1); });
    };
    next.on("page", select);
    for (const existing of next.pages()) select(existing);
    if (!page || page.isClosed()) page = await next.newPage();
    // The employee may quit Chrome; the next action starts it again.
    next.on("close", () => { if (context === next) context = undefined; });
    context = next;
  }
  // Any file the employee's Chrome downloads, however it started, ends up in the workspace.
  function receive(download) {
    const name = fileName(download.suggestedFilename());
    const work = (async () => {
      if (await download.failure()) throw Error("download");
      return { path: await machine.keepDownload(await download.path(), name) };
    })().catch(() => ({ failed: name })).then(result => { arrived.push(result); arriving.delete(work); waitedFor.delete(work); });
    arriving.add(work);
  }
  async function current() {
    if (!context) { page = undefined; await attach(await machine.employee()); }
    if (!page || page.isClosed()) page = context.pages().at(-1) ?? await context.newPage();
    return page;
  }
  async function report(result) {
    // A download that just started is waited for a little, once; a longer one is told with a later action.
    const started = [...arriving].filter(work => !waitedFor.has(work));
    if (started.length) await Promise.race([Promise.all(started), new Promise(resolve => setTimeout(resolve, DOWNLOAD_WAIT))]);
    for (const work of arriving) waitedFor.add(work);
    const sends = [...new Set(held)], downloads = arrived;
    held = [];
    arrived = [];
    return { ...result, ...(sends.length ? { held: sends } : {}), ...(downloads.length ? { downloads } : {}),
      ...(arriving.size ? { downloading: arriving.size } : {}) };
  }
  async function endControl() {
    if (!controlGrant) return;
    await relay.grants.revoke(controlGrant.id);
    controlGrant = undefined;
  }
  const pass = grant => ({ token: grant.token, scope: grant.scope, expiresAt: grant.expiresAt });
  // Passes are short and the chat renews them through the app's authorization, so revoking the owner's membership
  // or the employee's grant ends the stream within these lifetimes.
  const watchSeconds = 120, controlSeconds = 300;
  async function watcher() {
    const grant = await relay.grants.mint("watch", watchSeconds);
    watchers.push(grant);
    while (watchers.length > 6) {
      try { await relay.grants.revoke(watchers[0].id); } catch { break; }
      watchers.shift();
    }
    return pass(grant);
  }
  async function controller() {
    await endControl();
    controlGrant = await relay.grants.mint("control", controlSeconds);
    return pass(controlGrant);
  }
  // A check-in keeps the owner's pass while it has a minute left, so the screen they are using is not reconnected.
  const controlPass = () => controlGrant && controlGrant.expiresAt - now() > 60_000 ? pass(controlGrant) : controller();
  async function navigate(url) {
    if (!allowed(url)) throw Error("denied");
    // An address that is a file downloads it and leaves the page as it was.
    await (await current()).goto(url, { waitUntil: "domcontentloaded", timeout: 15000 })
      .catch(error => { if (!String(error?.message).includes("Download is starting")) throw error; });
  }
  const address = () => { const url = page && !page.isClosed() ? page.url() : undefined; return url && allowed(url) ? url : undefined; };
  async function frame() {
    const image = Buffer.from(await relay.screen.screenshot());
    shown = pngSize(image);
    return { image: image.toString("base64"), ...shown, url: address() };
  }
  function at(x, y) {
    if (!shown) throw Error("screenshot");
    if (!(x >= 0 && x < shown.width && y >= 0 && y < shown.height)) throw Error("outside");
    return [x / shown.width, y / shown.height];
  }
  // The employee's Chrome closes before the owner's screen opens; a failure leaves the switch for a retry.
  async function closeEmployee() {
    const open = context;
    context = undefined;
    page = undefined;
    if (open) await open.close().catch(() => {});
  }
  async function toOwner(url) {
    phase = "broken";
    await closeEmployee();
    // Restarting the relay on the owner's screen ends every earlier viewer pass with the old relay process.
    relay = connect(await machine.toOwner(url));
    watchers = [];
    controlGrant = undefined;
    phase = "owner";
  }
  // Give-back: the owner's input ends first, then their screen and browser are destroyed and the employee's programs
  // resume. Until every step has succeeded the employee stays locked out; giving back again retries.
  async function giveBack(session, page) {
    phase = "broken";
    await endControl().catch(() => {});
    const back = await machine.toEmployee();
    relay = connect(back);
    // The owner's last page, if their browser recorded one; otherwise the page the owner took control at.
    // After a sign-in the worker made, it knows the page itself.
    const last = page ? undefined : back.url && URL.parse(back.url);
    if (page) handback = page;
    if (last && allowed(last.href)) handback = last.origin + last.pathname;
    watchers = [];
    controlGrant = undefined;
    // Given back means the employee's Chrome is running again with the profile; opening the page is best effort.
    await closeEmployee();
    await current();
    phase = "employee";
    lastRelease = lease;
    lease = undefined;
    // The computer goes to the conversation the owner handed it back to.
    if (session) holder = { session, at: Date.now() };
    const target = handback;
    handback = undefined;
    if (target) await navigate(target).catch(() => {});
    return { released: true };
  }
  // An owner who closes the tab never presses give back. Once the tab holding the lease has not checked in for
  // checkInWait, control comes back to the employee through the same give-back, keeping the owner's sign-in. A
  // give-back that fails part-way is retried after another wait. While the tab stays open, the take-over can last
  // as long as the owner needs: its check-ins keep the computer on (idleTime in vercel-desktop.ts).
  async function lapse() {
    if (stopped || !lease || now() - seen < checkInWait) return;
    seen = now();
    await giveBack().catch(() => {});
  }
  async function turnOff() {
    if (!stopped) {
      stopped = true;
      await closeEmployee();
      await machine.stop().catch(() => {});
    }
    return { stopped: true };
  }
  // Types the owner's login on their clean screen and gives the computer back at once, however it went. What went wrong
  // inside is dropped here, because a browser's own error can repeat what was typed.
  async function signIn(action, session) {
    const url = URL.parse(action.url), site = URL.parse(action.site ?? action.url);
    if ([url, site].some(at => at?.protocol !== "https:" || !allowed(at.href)) || !action.username || !action.password) throw Error("denied");
    const from = URL.parse(address() ?? "");
    handback = from ? from.origin + from.pathname : url.origin + url.pathname;
    lease = randomUUID();
    lastRelease = undefined;
    seen = now();
    phase = "broken";
    signingIn = true;
    let done = { outcome: "unreachable" }, gate;
    try {
      await closeEmployee();
      gate = await openGate();
      const clean = await machine.toSignIn(gate.server);
      try { done = await signInto(clean, { url: url.href, site: site.origin, username: action.username, password: action.password }, signInWaits, gate); }
      catch {} finally { await clean.close().catch(() => {}); }
    } catch {}
    gate?.close();
    seen = now();
    // The employee goes on where the sign-in ended, or is still at the page it was on.
    try { await giveBack(session, ["signed_in", "more"].includes(done.outcome) && done.page || handback); }
    finally { signingIn = false; }
    return { signIn: done.outcome, ...(done.outcome === "elsewhere" && done.page ? { site: new URL(done.page).origin } : {}) };
  }
  async function perform(actor, action, session) {
    // Turning off is answered the same way when it is asked again (a response lost to a time-out), so the
    // caller still stops the computer.
    if (stopped) { if (action.type === "stop") return { stopped: true }; throw Error("stopped"); }
    const owner = actor === "owner";
    if (lease && !owner) throw Error("private");
    if (!owner) {
      if (holder && holder.session !== session && Date.now() - holder.at < 300_000) throw Error("busy");
      holder = { session, at: Date.now() };
    }
    if (owner && (action.type === "take" || action.type === "reopen")) {
      if (action.type === "reopen" && (lease || !allowed(action.url))) throw Error("stale");
      // The owner reclaims control from another tab or after a reload: same screen, a new lease and pass, and the
      // earlier pass is revoked.
      if (lease && phase === "owner") {
        lease = randomUUID();
        const viewer = await controller();
        seen = now();
        return { lease, viewer };
      }
      // The owner's browser opens the page the employee is on; the employee gets back its origin and path.
      const from = action.type === "reopen" ? action.url : address();
      if (!lease) {
        const url = URL.parse(from ?? "");
        handback = url ? url.origin + url.pathname : undefined;
      }
      lease = randomUUID();
      lastRelease = undefined;
      // Counted from the start, so a switch that fails part-way and is left still ends.
      seen = now();
      await toOwner(from ?? handback);
      const viewer = await controller();
      // The tab's grace period starts once it has the lease: the switch can take most of a minute.
      seen = now();
      return { lease, viewer };
    }
    if (owner && action.type === "signin") {
      // The owner's own control comes first. A saved login does not interrupt another conversation's work.
      if (lease) throw Error("private");
      if (action.saved && holder && holder.session !== session && Date.now() - holder.at < 300_000) throw Error("busy");
      return signIn(action, session);
    }
    if (owner && action.type === "view") {
      const pending = waiting.map(what => what.split(" ").at(-1));
      if (lease && lease !== action.lease) return { locked: true };
      if (lease) {
        // The holding tab's check-in.
        seen = now();
        return phase === "owner" ? { running: true, private: true, viewer: await controlPass() } : { running: true, private: true };
      }
      return { running: true, private: false, viewer: await watcher(), ...(pending.length ? { held: [...new Set(pending)] } : {}) };
    }
    if (owner && action.type === "allow") {
      if (lease) throw Error("stale");
      allowedUntil = Date.now() + 120_000;
      waiting = [];
      return { allowed: true };
    }
    if (owner && action.type === "release" && !lease && lastRelease === action.lease && lastRelease)
      return { released: true };
    if (owner && (!lease || action.lease !== lease)) throw Error("stale");
    if (action.type === "stop") return turnOff();
    if (owner && action.type === "release") return giveBack(session);
    if (owner) throw Error("denied");
    switch (action.type) {
      case "open":
        if (action.url) await navigate(action.url);
        await (await current()).bringToFront().catch(() => {});
        return report({ url: address() });
      case "screenshot":
        await current();
        return report(await frame());
      case "click": await relay.screen.click(...at(action.x, action.y), { button: action.button ?? "left" }); break;
      case "double_click": {
        const [x, y] = at(action.x, action.y);
        await relay.screen.click(x, y);
        await relay.screen.click(x, y);
        break;
      }
      case "type": await relay.screen.type(action.text); break;
      case "key": await relay.screen.key(...action.keys); break;
      case "scroll": await relay.screen.scroll(...at(action.x, action.y), { dx: action.dx ?? 0, dy: action.dy ?? 0 }); break;
      default: throw Error("denied");
    }
    return report({ done: true, url: address() });
  }
  // Commands and files do not use the screen, so they do not wait in its queue. A command waits for nothing but
  // its own time limit; while the owner has private control it is refused, and the ones already running are paused
  // with the employee's other programs.
  async function workspace(actor, action) {
    if (actor === "agent" && action.type === "shell") {
      if (stopped) throw Error("stopped");
      if (lease) throw Error("private");
      const folder = inWorkspace(action.folder ?? WORKSPACE);
      if (!folder || typeof action.command !== "string" || !action.command) throw Error("denied");
      const seconds = Number.isInteger(action.timeout_seconds) && action.timeout_seconds > 0 ? action.timeout_seconds : 120;
      return machine.shell(action.command, folder, seconds);
    }
    if (actor === "agent" && action.type === "write") {
      const files = Array.isArray(action.files) ? action.files : [];
      const ready = files.map(file => ({ path: inWorkspace(WORKSPACE + "/uploads/" + String(file?.path ?? "")), bytes: Buffer.from(String(file?.data ?? ""), "base64") }));
      if (!ready.length || ready.some(file => !file.path?.startsWith(WORKSPACE + "/uploads/"))) throw Error("denied");
      for (const file of ready) machine.write(file.path, file.bytes);
      return { written: ready.map(file => file.path) };
    }
    if (actor === "owner" && action.type === "files") return machine.files();
    if (actor === "owner" && action.type === "download") {
      const path = inWorkspace(action.path);
      if (!path || path === WORKSPACE) throw Error("missing");
      return { path, data: machine.read(path).toString("base64") };
    }
    if (actor === "owner" && action.type === "upload") {
      const path = inWorkspace(action.path);
      if (!path || path === WORKSPACE) throw Error("denied");
      machine.write(path, Buffer.from(String(action.data ?? ""), "base64"));
      return { path };
    }
    return undefined;
  }
  function enqueue(work) {
    const result = tail.then(work);
    tail = result.catch(() => {});
    return result;
  }
  setInterval(() => void enqueue(lapse), Math.min(5_000, checkInWait)).unref?.();
  const control = async (actor, action, session) => {
    if (signingIn && actor === "agent") throw Error("private");
    if (signingIn && action.type === "view") return { running: true, private: true, signingIn: true };
    return (await workspace(actor, action)) ?? enqueue(() => perform(actor, action, session));
  };
  // The computer is ending, at its idle deadline or turned off by Vercel: the same turn-off as when it is asked for.
  return Object.assign(control, { turnOff: () => enqueue(turnOff) });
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
      res.writeHead(error.message === "private" ? 423 : error.message === "busy" ? 429 : error.message === "large" ? 413
        : error.message === "missing" ? 404 : 409).end();
    }
  });
}

// Background programs (displays, the desktop session, the owner's Chrome) outlive the call that starts them.
export function startDetached(cmd, args, env) {
  spawn(cmd, args, { detached: true, stdio: "ignore", env: { ...process.env, ...env } }).unref();
}
