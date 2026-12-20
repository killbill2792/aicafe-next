import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { chromium } from "playwright-core";
import { createClient } from "screen-relay";
import { desktopController, desktopServer, freshRelay, lockDesktop, relayGrants, unlockDesktop } from "./browser.mjs";

// The café's computer: Screen Relay's desktop (streamed to the owner on port 8080) with one
// Chrome window driven for the employee. The relay's session token stays inside this VM.
const token = process.env.DESKTOP_TOKEN;
const relayUrl = process.env.DESKTOP_RELAY_URL;
if (!token || !/^https:\/\/[a-z0-9-]+\.vercel\.run$/.test(relayUrl ?? "")) throw Error("Missing browser configuration");
delete process.env.DESKTOP_TOKEN;
const relay = "node_modules/.bin/screen-relay";
// Chrome is the only program the employee can reach; see lockDesktop.
const exec = (cmd, args) => execFileSync(cmd, args, { stdio: ["ignore", "ignore", "inherit"] });
unlockDesktop(exec);
freshRelay((args, options) => execFileSync(relay, args, options), relayUrl);
lockDesktop(exec);
const session = JSON.parse(readFileSync((process.env.HOME ?? "/vercel") + "/.local/state/screen-relay/default/session.json", "utf8"));
const relayToken = readFileSync(session.tokenFile, "utf8").trim();
// Sign-ins live in this profile, which the persistent VM restores between uses.
const profile = (process.env.HOME ?? "/vercel") + "/aicafe/profile";
for (const lock of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) rmSync(profile + "/" + lock, { force: true });
const context = await chromium.launchPersistentContext(profile, {
  // Chrome's own process sandbox stays on; the VM is a second boundary.
  channel: "chrome", headless: false, viewport: null, acceptDownloads: false, chromiumSandbox: true,
  // Service workers would bypass the request routes, in every mode.
  serviceWorkers: "block",
  args: ["--start-maximized", "--no-first-run", "--no-default-browser-check", "--password-store=basic", "--disable-features=Translate",
    // The VM stops without closing Chrome; reopen quietly instead of offering to restore pages.
    "--hide-crash-restore-bubble"],
  env: { PATH: process.env.PATH, HOME: process.env.HOME, DISPLAY: session.display, XAUTHORITY: session.xauthority, ...session.environment },
});
// If Chrome itself quits, the worker ends with it, so its health check fails and the next open restarts both.
context.on("close", () => process.exit(1));
// The employee's screenshots and input go through the relay's local session, like the owner's viewer.
const base = "http://127.0.0.1:" + session.port;
desktopServer(await desktopController(context, relayGrants(base, relayToken), createClient({ url: base, token: relayToken })), token)
  .listen(8081, "0.0.0.0");
