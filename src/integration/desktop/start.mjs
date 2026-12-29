import { execFileSync, spawn } from "node:child_process";
import { userInfo } from "node:os";
import { chromium } from "playwright-core";
import { createClient } from "screen-relay";
import { cafeMachine, desktopController, desktopServer, relayGrants, startDetached } from "./browser.mjs";

// The café computer (docs/cafe-computer-plan.md): Screen Relay streams the employee's desktop or the owner's
// clean screen on port 8080; this controller serves the app on port 8081. It runs as the machine's admin
// account; the employee's desktop and Chrome run as `cafe`, which cannot read the relay's token or this
// process's capability.
const token = process.env.DESKTOP_TOKEN;
const relayUrl = process.env.DESKTOP_RELAY_URL;
if (!token || !/^https:\/\/[a-z0-9-]+\.vercel\.run$/.test(relayUrl ?? "")) throw Error("Missing browser configuration");
delete process.env.DESKTOP_TOKEN;
const home = process.env.HOME ?? "/vercel";
const run = (cmd, args, options = {}) => execFileSync(cmd, args, {
  encoding: options.encoding ?? "utf8", stdio: ["pipe", "pipe", "inherit"], input: options.input, env: { ...process.env, ...options.env },
  maxBuffer: 16 * 1024 * 1024,
});
// A long-running command (the employee's) without blocking the controller; resolves with its exit code.
const exec = (cmd, args) => new Promise(resolve => {
  const child = spawn(cmd, args, { stdio: "ignore" });
  child.on("error", () => resolve(127));
  child.on("close", code => resolve(code ?? 1));
});
const machine = cafeMachine({
  run, start: startDetached, exec, relay: "node_modules/.bin/screen-relay", publicUrl: relayUrl, worker: userInfo().username,
  state: process.cwd(), sessionFile: home + "/.local/state/screen-relay/default/session.json",
  // The employee's Chrome, and the one a login is typed in (which downloads nothing): Playwright's control pipe, Chrome's own sandbox on,
  // service workers blocked (they would bypass the request routes).
  // Signals stay this process's own: Playwright's handling closes Chrome and leaves the process running.
  // A login's Chrome goes out through the gate alone (openGate).
  launch: (executablePath, profile, downloadsPath, proxy) => chromium.launchPersistentContext(profile, {
    executablePath, headless: false, viewport: null, acceptDownloads: !!downloadsPath, ...(downloadsPath ? { downloadsPath } : {}), ...(proxy ? { proxy: { server: proxy } } : {}), chromiumSandbox: true, serviceWorkers: "block",
    handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false,
    args: ["--start-maximized", "--no-first-run", "--no-default-browser-check", "--password-store=basic",
      // After a Chrome that was ended before it closed, reopen quietly instead of offering to restore pages.
      "--hide-crash-restore-bubble"],
  }),
});
await machine.boot();
const connect = ({ base, token: relayToken }) => ({ grants: relayGrants(base, relayToken), screen: createClient({ url: base, token: relayToken }) });
const control = await desktopController(machine, connect);
desktopServer(control, token).listen(8081, "0.0.0.0");
// Vercel asks every program to end before it saves the disk, also at the idle deadline: Chrome closes and writes its
// sign-ins first, and a program that ends on its own is not waited for.
process.on("SIGTERM", () => void control.turnOff().finally(() => process.exit(0)));
