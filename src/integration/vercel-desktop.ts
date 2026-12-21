import { Sandbox } from "@vercel/sandbox";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

export const computerTool = "computer";
export const desktopHandoffTool = {
  type: "function" as const, name: "request_desktop_handoff", defer_loading: true,
  description: "Asks the owner about the café computer: to allow an action (reason says what), or to take private control, for example to sign in. The turn waits until the owner allows it, gives control back or declines; the result says which. url is the page to start from if the computer has to restart.",
  parameters: z.toJSONSchema(z.object({ reason: z.string().min(1), url: z.url({ protocol: /^https?$/ }).optional() }).strict()),
};
export type DesktopScope = {
  businessId: string; ownerId: string; employeeId: string; sessionId: string; authorizationVersion: string;
};
export function desktopUrl(value: string) {
  const url = URL.parse(value);
  return !!url && !url.username && !url.password && (url.protocol === "https:" || url.protocol === "http:");
}
// Which café owners have a computer: "*" in AICAFE_DESKTOP_ACCOUNT for every café, or one "business:owner".
export function desktopAvailable(businessId: string, ownerId: string, env: Record<string, string | undefined> = process.env) {
  const account = env.AICAFE_DESKTOP_ACCOUNT?.trim();
  return !!businessId && !!ownerId && (account === "*" || account === businessId + ":" + ownerId);
}
// One computer per café owner, shared by that café's employees and conversations, so sign-ins
// carry over. No other café's name can be derived from it.
export function desktopName(scope: Pick<DesktopScope, "businessId" | "ownerId">, secret: string) {
  return "aicafe-desktop-" + createHmac("sha256", secret).update(JSON.stringify(["computer-v2", scope.businessId, scope.ownerId])).digest("hex").slice(0, 40);
}

// The employee's one computer tool, in the shape of the industry's computer-use tools: positions
// are pixels of the last screenshot.
const pixel = z.number().int().min(0);
export const computerAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("screenshot"), share: z.boolean().optional() }),
  z.object({ action: z.literal("open"), url: z.url({ protocol: /^https?$/ }).optional() }),
  z.object({ action: z.literal("click"), x: pixel, y: pixel, button: z.enum(["left", "middle", "right"]).optional() }),
  z.object({ action: z.literal("double_click"), x: pixel, y: pixel }),
  z.object({ action: z.literal("type"), text: z.string().min(1) }),
  z.object({ action: z.literal("key"), keys: z.array(z.string().min(1)).min(1) }),
  z.object({ action: z.literal("scroll"), x: pixel, y: pixel, dx: z.number().int().optional(), dy: z.number().int().optional() }),
  z.object({ action: z.literal("close") }),
]);
export type ComputerAction = z.infer<typeof computerAction>;
// The owner drives the café computer directly through Screen Relay's viewer during control,
// so the server handles only the control transitions.
// How long the server waits for the computer. Switching between the two Chromes and turning off wait for a Chrome to
// close (up to 30 seconds, CHROME_CLOSE_WAIT in desktop/browser.mjs), so they get longer than one Chrome step.
export function desktopDeadline(type: string) {
  return ["take", "reopen", "release", "stop"].includes(type) ? 60_000 : 20_000;
}
export const ownerDesktopAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("view"), lease: z.uuid().optional() }),
  z.object({ type: z.literal("status") }),
  z.object({ type: z.literal("take") }),
  z.object({ type: z.literal("reopen"), url: z.url({ protocol: /^https?$/ }) }),
  z.object({ type: z.literal("allow") }),
  z.object({ type: z.literal("release"), lease: z.uuid() }),
  z.object({ type: z.literal("stop"), lease: z.uuid() }),
  z.object({ type: z.literal("forget") }),
]);
export type DesktopAction = { type: string; [key: string]: unknown };
export type DesktopTools = {
  ownerHandoff?: boolean;
  agent(action: DesktopAction): Promise<Record<string, unknown>>;
  owner(action: DesktopAction, sessionId: string): Promise<Record<string, unknown>>;
};
export class DesktopFailure extends Error {}
export function desktopError(error: unknown) {
  return error instanceof DesktopFailure ? error.message : "The browser operation could not be confirmed.";
}

// The café's computer: a persistent Vercel Sandbox running Screen Relay's desktop (port 8080,
// streamed to the owner with short viewer passes) and the employee's Chrome controller (port
// 8081). The VM never receives a platform token from the caller. Only the server knows the
// per-incarnation capability; neither it nor the relay's token reaches the UI or the model.
// Files and sign-ins are restored between uses and forgotten 30 days after the last one.
export const desktopRetention = 30 * 24 * 60 * 60 * 1000;
// How long a take-over can wait for a sign-in. The running VM ends at its native timeout, so a
// take-over first makes sure at least this much of the session is left.
export const signInWait = 20 * 60 * 1000;
export function vercelDesktop(scope: DesktopScope, secret: string, authorize: () => Promise<void>,
  provider: Pick<typeof Sandbox, "get" | "getOrCreate"> = Sandbox, fetcher = fetch): DesktopTools {
  const name = desktopName(scope, secret);
  async function send(actor: "owner" | "agent", action: DesktopAction) {
    const reopen = actor === "owner" && action.type === "reopen";
    const opening = reopen || actor === "agent" && action.type === "open";
    if (opening && action.url && !desktopUrl(String(action.url))) throw new DesktopFailure("Only web addresses (http or https) can be opened.");
    await authorize();
    const lookup = async () => {
      try { return await provider.get({ name, resume: false }); }
      catch (error) {
        if ((error as { json?: { error?: { code?: string } } })?.json?.error?.code !== "not_found") throw error;
      }
    };
    const existing = !opening || reopen ? await lookup() : undefined;
    if (actor === "owner" && action.type === "forget") {
      // Erases the café computer: its files, sign-ins and saved state.
      if (existing) await existing.delete({ deleteOrphanSnapshots: true });
      await authorize();
      return { forgotten: true };
    }
    // Discovery uses the scoped sandbox name only. Never resume, launch
    // Chromium or request a frame when reopening an older conversation.
    if (actor === "owner" && action.type === "status") {
      await authorize();
      return { running: existing?.status === "running" && existing.persistent === true };
    }
    if (reopen && existing?.status === "running") throw new DesktopFailure("Already running.");
    if (actor === "owner" && action.type === "view" && (!existing || existing.status === "stopped")) {
      await authorize();
      // The computer is off. Starting it again keeps its sign-ins; the waiting request supplies its page.
      return { expired: true };
    }
    const box = opening ? await provider.getOrCreate({
      name, image: "vercel-labs/screen-relay/sandbox-desktop@sha256:4607f6e871c45b1394d5c4d3d8944e541423ff5b8b8c6bad019fe6434fd77454",
      ports: [8080, 8081], resources: { vcpus: 2 }, timeout: 900_000, persistent: true, snapshotExpiration: desktopRetention,
      networkPolicy: "allow-all", resume: true,
    }) : existing;
    if (box?.status !== "running") throw new DesktopFailure("The browser has stopped.");
    if (!box.persistent) throw new DesktopFailure("The café computer must keep its own storage.");
    const vm = box.currentSession();
    // Open web, like any hosted computer; never header injection or forwarding rules.
    if (box.networkPolicy !== "allow-all" || vm.networkPolicy !== "allow-all") throw new DesktopFailure("Unverified browser network policy.");
    if (actor === "owner" && (action.type === "take" || action.type === "reopen")) {
      const started = (vm.startedAt ?? vm.createdAt).getTime();
      const left = started + vm.timeout - Date.now();
      if (left < signInWait + 60_000) await vm.extendTimeout(signInWait + 60_000 - Math.max(left, 0));
    }
    const url = vm.domain(8081), relay = vm.domain(8080);
    if (![url, relay].every(u => /^https:\/\/[a-z0-9-]+\.vercel\.run$/.test(u))) throw new DesktopFailure("Unverified browser endpoint.");
    const token = createHmac("sha256", secret).update(JSON.stringify(["browser-worker", name, vm.sessionId])).digest("hex");
    const request = (body: unknown, wait = 20000) => fetcher(url, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(wait),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const ready = async () => {
      const response = await request({ actor: "health" }).catch(() => undefined);
      return response?.ok && await response.text() === "ready";
    };
    if (opening && !await ready()) {
      await authorize();
      const files = await Promise.all(["browser.mjs", "start.mjs", "package.json", "package-lock.json"].map(async file => ({
        path: "aicafe/" + file, content: await readFile(process.cwd() + "/src/integration/desktop/" + file),
      })));
      await vm.writeFiles(files);
      // A competing open joins the same process. No user input enters a command,
      // environment variable, provider log or browser launch argument. The first start installs
      // the pinned Screen Relay engine and Google Chrome; the persistent disk keeps them.
      await vm.runCommand({ cmd: "flock", args: ["-n", "aicafe/.desktop-lock", "sh", "-ec", "cd aicafe; " +
        "if ! cmp -s package-lock.json .installed-lock; then npm ci --ignore-scripts --no-audit --no-fund && " +
        "node_modules/.bin/screen-relay install --yes && cp package-lock.json .installed-lock; fi; " +
        "if ! command -v google-chrome >/dev/null; then curl -fsSLo /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb && " +
        "sudo apt-get update -q && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q /tmp/chrome.deb && rm -f /tmp/chrome.deb; fi; " +
        "exec node start.mjs"],
        detached: true, env: { VERCEL: "1", DESKTOP_TOKEN: token, DESKTOP_RELAY_URL: relay } });
      const deadline = Date.now() + 45000;
      while (!await ready()) {
        if (Date.now() >= deadline) throw new DesktopFailure("The café computer is still starting. Its first start takes about two minutes; try again shortly.");
        await delay(500);
      }
    }
    await authorize();
    const response = await request({ actor, action, session: scope.sessionId }, desktopDeadline(action.type));
    if (response.status === 423) throw new DesktopFailure("The owner has private control. Browser input and screenshots are paused.");
    if (response.status === 429) throw new DesktopFailure("The café computer is in use in another conversation. Try again in a few minutes.");
    if (!response.ok) throw new DesktopFailure("The browser changed or the action was refused. Its outcome is unconfirmed.");
    const result = await response.json() as Record<string, unknown>;
    await authorize();
    if (action.type === "stop" && result.stopped === true) await vm.stop();
    // A viewer pass reaches only the owner, with the relay address it opens.
    if (actor === "owner" && result.viewer && typeof result.viewer === "object") result.viewer = { ...result.viewer, url: relay };
    else delete result.viewer;
    return result;
  }
  return {
    agent: action => send("agent", action),
    owner: (action, sessionId) => {
      if (sessionId !== scope.sessionId) throw new DesktopFailure("Wrong conversation.");
      return send("owner", ownerDesktopAction.parse(action));
    },
  };
}
