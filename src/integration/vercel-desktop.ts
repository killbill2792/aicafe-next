import { Sandbox } from "@vercel/sandbox";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

export const computerTool = "computer";
export const desktopHandoffTool = {
  type: "function" as const, name: "request_desktop_handoff", defer_loading: true,
  description: "Asks the owner about the café computer: to allow an action (reason says what), to sign in to a website, or to take private control. With signIn, a login the owner saved for that website is used first; otherwise the owner types it on the card, or signs in on the screen. No password is ever shown to you. The turn waits until the website is signed in (signed_in), or the owner allows it, says it is done or declines; the result says which. Only allowed lets a page send what was held. url is the page to start from if the computer has to restart.",
  parameters: z.toJSONSchema(z.object({ reason: z.string().min(1), url: z.url({ protocol: /^https?$/ }).optional(),
    signIn: z.url({ protocol: /^https$/ }).optional().describe("The website's own sign-in page, when it needs the owner's username and password.") }).strict()),
};
export type DesktopScope = {
  businessId: string; ownerId: string; employeeId: string; sessionId: string; authorizationVersion?: string;
  /** The café's own, for the computer's clock. */
  timeZone?: string;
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
// Code and files run on the same café computer, as its `tools` account, in one workspace folder
// (docs/cafe-computer-plan.md, phase 2). Chat attachments are written to its uploads folder.
export const shellTool = "shell";
export const workspaceFolder = "/home/tools/workspace";
export const uploadsFolder = workspaceFolder + "/uploads";
// Where the files Chrome downloads are kept (DOWNLOADED in desktop/browser.mjs).
export const downloadsFolder = workspaceFolder + "/Downloads";
export const shellLimit = { defaultSeconds: 120, maxSeconds: 240 };
export const shellAction = z.object({
  command: z.string().min(1),
  folder: z.string().min(1).optional(),
  timeout_seconds: z.number().int().min(1).max(shellLimit.maxSeconds).optional(),
}).strict();
export type ShellAction = z.infer<typeof shellAction>;
// A workspace path: relative to the workspace folder (or the folder itself), no parent steps.
export function workspacePath(value: string) {
  const relative = value.startsWith(workspaceFolder + "/") ? value.slice(workspaceFolder.length + 1) : value === workspaceFolder ? "" : value;
  const parts = relative.split("/").filter(part => part && part !== ".");
  if (relative.startsWith("/") || parts.some(part => part === ".." || /[\\\x00]/.test(part))) return undefined;
  return parts.join("/");
}
/** Original attachment bytes for the café computer's uploads folder. */
export type WorkspaceFile = { path: string; data: string };
// The owner drives the café computer directly through Screen Relay's viewer during control,
// so the server handles only the control transitions.
// How long the server waits for the computer. Switching between the two Chromes and turning off wait for a Chrome to
// close (up to 30 seconds, CHROME_CLOSE_WAIT in desktop/browser.mjs), so they get longer than one Chrome step.
export function desktopDeadline(type: string, seconds?: number) {
  if (type === "shell") return ((seconds ?? shellLimit.defaultSeconds) + 15) * 1000;
  // Two switches of Chrome, with the website's own answers in between (SIGN_IN_WAITS in desktop/browser.mjs).
  if (type === "signin") return 180_000;
  return ["take", "reopen", "release", "stop"].includes(type) ? 60_000 : type === "write" || type === "upload" ? 40_000
    : type === "open" ? 30_000 : 20_000;
}
export const ownerDesktopAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("view"), lease: z.uuid().optional() }),
  z.object({ type: z.literal("status") }),
  z.object({ type: z.literal("take") }),
  z.object({ type: z.literal("reopen"), url: z.url({ protocol: /^https?$/ }) }),
  z.object({ type: z.literal("allow") }),
  z.object({ type: z.literal("release"), lease: z.uuid() }),
  // A login of the owner's, typed on their clean screen: the sign-in starts at `url`, and only `site` gets it (by default the
  // website of `url`).
  z.object({ type: z.literal("signin"), url: z.url({ protocol: /^https$/ }), site: z.url({ protocol: /^https$/ }).optional(), username: z.string().min(1).max(320), password: z.string().min(1).max(1000), saved: z.boolean().optional() }),
  z.object({ type: z.literal("stop"), lease: z.uuid() }),
  z.object({ type: z.literal("forget") }),
  z.object({ type: z.literal("files") }),
  z.object({ type: z.literal("download"), path: z.string().min(1) }),
  z.object({ type: z.literal("upload"), path: z.string().min(1), data: z.base64().max(4_100_000) }),
]);
/** How a sign-in went (signInto in desktop/browser.mjs). `site` is the other website it was sent to. */
export const signInResult = z.object({ signIn: z.enum(["signed_in", "refused", "more", "elsewhere", "blocked", "no_form", "unreachable"]), site: z.url().optional() });
export type SignInResult = z.infer<typeof signInResult>;
/** How a shared screenshot's result begins, naming the café picture it was kept as (conversations.ts reads it). */
export const sharedImage = (id: string) => "Shown to the owner as image " + id + ".";
export const sharedImageId = (output: unknown) =>
  /Shown to the owner as image ([0-9a-f-]{36})\./.exec(typeof output === "string" ? output : JSON.stringify(output ?? ""))?.[1];
export type DesktopAction = { type: string; [key: string]: unknown };
export type DesktopTools = {
  agent(action: DesktopAction): Promise<Record<string, unknown>>;
  owner(action: DesktopAction, sessionId: string): Promise<Record<string, unknown>>;
};
/** Why the computer did not answer as asked. Unless `begun`, it was refused before anything was done. */
export class DesktopFailure extends Error {
  constructor(message: string, readonly begun = false) { super(message); }
}
export function desktopError(error: unknown) {
  return error instanceof DesktopFailure ? error.message : "The browser operation could not be confirmed.";
}
/** The employee's result for a failed step: what happened, and whether the step may have been done, in part or in full. */
export function desktopFailed(error: unknown) {
  return { isError: true, content: [{ type: "text" as const, text: desktopError(error) }],
    structuredContent: { begun: !(error instanceof DesktopFailure) || error.begun } };
}

// The café's computer: a persistent Vercel Sandbox running Screen Relay's desktop (port 8080,
// streamed to the owner with short viewer passes) and the employee's Chrome controller (port
// 8081). The VM never receives a platform token from the caller. Only the server knows the
// per-incarnation capability; neither it nor the relay's token reaches the UI or the model.
// Files and sign-ins are restored between uses and forgotten 30 days after the last one.
export const desktopRetention = 30 * 24 * 60 * 60 * 1000;
/** Keeps a screenshot the employee shares as the café's other pictures are kept, and adds its imageId. OpenAI keeps only
 * the start of a long tool result, so the picture inside it is gone by the time the chat is read. */
export const sharingScreenshots = (agent: DesktopTools["agent"], keep: (png: Buffer) => Promise<string>): DesktopTools["agent"] => async action => {
  const result = await agent(action);
  return action.type === "screenshot" && action.share === true && typeof result.image === "string"
    ? { ...result, imageId: await keep(Buffer.from(result.image, "base64")) } : result;
};
// The computer turns off once it has not been used for this long. Vercel has no idle timer: a session ends at its
// deadline, so the deadline starts this far away and every use moves it (keepOn). The owner's open screen checks in
// (src/presentation/live-browser.tsx), so watching and private control are uses too.
export const idleTime = 5 * 60 * 1000;
// Moved a minute further than needed, so a run of actions asks Vercel about once a minute.
const idleSlack = 60 * 1000;
// Saved with the computer: every session starts with the idle deadline, and turning off keeps one saved copy of the
// disk, replacing the one before it.
const savedSettings = { timeout: idleTime, snapshotExpiration: desktopRetention, keepLastSnapshots: { count: 1 } };
/** What one computer has used since it was made. A computer that was erased and made again counts anew. */
export type DesktopUse = { id: string; started: Date; activeCpuMs: number; runningMs: number; running: boolean;
  saved: { id: string; bytes: number; since: Date }[] };
export type DesktopMeter = { admit(): Promise<void>; record(use: DesktopUse): Promise<void> };
async function useOf(box: Sandbox): Promise<DesktopUse> {
  const copies = box.currentSnapshotId ? (await box.listSnapshots()).snapshots.filter(copy => copy.status === "created") : [];
  return { id: box.name + "@" + box.createdAt.getTime(), started: box.createdAt, activeCpuMs: box.totalActiveCpuDurationMs ?? 0,
    runningMs: box.totalDurationMs ?? 0, running: box.status !== "stopped",
    saved: copies.map(copy => ({ id: copy.id, bytes: copy.sizeBytes, since: new Date(copy.createdAt) })) };
}
async function lookup(provider: Pick<typeof Sandbox, "get">, name: string) {
  try { return await provider.get({ name, resume: false }); }
  catch (error) {
    if ((error as { json?: { error?: { code?: string } } })?.json?.error?.code !== "not_found") throw error;
  }
}
/** Reads a computer's use again without starting it; nothing once that computer was erased. */
export async function desktopUse(id: string, provider: Pick<typeof Sandbox, "get"> = Sandbox) {
  const box = await lookup(provider, id.slice(0, id.lastIndexOf("@")));
  const use = box && await useOf(box);
  return use?.id === id ? use : undefined;
}
export function vercelDesktop(scope: DesktopScope, secret: string, authorize: () => Promise<void>, meter: DesktopMeter,
  provider: Pick<typeof Sandbox, "get" | "getOrCreate"> = Sandbox, fetcher = fetch): DesktopTools {
  const name = desktopName(scope, secret);
  async function send(actor: "owner" | "agent", action: DesktopAction) {
    const reopen = actor === "owner" && action.type === "reopen";
    // The employee's open, command or attachment, and the owner's upload, Allow or login, start the computer when it is off:
    // a request can wait for the owner longer than an unused computer stays on.
    const opening = reopen || actor === "agent" && ["open", "shell", "write"].includes(action.type)
      || actor === "owner" && ["upload", "allow", "signin"].includes(action.type);
    if (opening && action.url && !desktopUrl(String(action.url))) throw new DesktopFailure("Only web addresses (http or https) can be opened.");
    await authorize();
    if (opening) await meter.admit();
    const existing = !opening || reopen ? await lookup(provider, name) : undefined;
    if (actor === "owner" && action.type === "forget") {
      // Erases the café computer: its files, sign-ins and saved state.
      if (existing) {
        await meter.record(await useOf(existing));
        await existing.delete({ deleteOrphanSnapshots: true });
      }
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
    if (actor === "owner" && ["view", "files", "download"].includes(action.type) && (!existing || existing.status === "stopped")) {
      await authorize();
      // The computer is off. Starting it again keeps its sign-ins and files; the waiting request supplies its page.
      return { expired: true };
    }
    const box = opening ? await provider.getOrCreate({
      name, image: "vercel-labs/screen-relay/sandbox-desktop@sha256:4607f6e871c45b1394d5c4d3d8944e541423ff5b8b8c6bad019fe6434fd77454",
      ports: [8080, 8081], resources: { vcpus: 2 }, persistent: true, networkPolicy: "allow-all", resume: true, ...savedSettings,
    }) : existing;
    if (box && opening) {
      // A computer made with other settings takes these from its next session on, and its older saved copies go.
      if (box.keepLastSnapshots?.count !== savedSettings.keepLastSnapshots.count || box.timeout !== savedSettings.timeout) await box.update(savedSettings);
      await meter.record(await useOf(box));
    }
    if (box?.status !== "running") throw new DesktopFailure("The browser has stopped.");
    if (!box.persistent) throw new DesktopFailure("The café computer must keep its own storage.");
    const vm = box.currentSession();
    // Open web, like any hosted computer; never header injection or forwarding rules.
    if (box.networkPolicy !== "allow-all" || vm.networkPolicy !== "allow-all") throw new DesktopFailure("Unverified browser network policy.");
    const seconds = action.type === "shell" ? (typeof action.timeout_seconds === "number" ? action.timeout_seconds : shellLimit.defaultSeconds) : 0;
    // Every use leaves the idle time after it, and a command its own time first. Past the café's weekly limit, what is
    // open can still be used until its deadline, which no longer moves.
    const keepOn = async () => {
      const needed = idleTime + seconds * 1000, left = (vm.startedAt ?? vm.createdAt).getTime() + vm.timeout - Date.now();
      if (left >= needed || !opening && !await meter.admit().then(() => true, () => false)) return;
      // At the longest a session may run the deadline stays; the computer is used until then and starts anew after it.
      await vm.extendTimeout(needed + idleSlack - Math.max(left, 0)).catch(error => { if (left < seconds * 1000) throw error; });
    };
    if (action.type !== "stop") await keepOn();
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
      // Its clock is set to the café's time zone, for commands and for the pages Chrome shows; it would be UTC.
      await vm.runCommand({ cmd: "flock", args: ["-n", "aicafe/.desktop-lock", "sh", "-ec", "cd aicafe; " +
        "if [ -n \"$TZ\" ] && [ -f \"/usr/share/zoneinfo/$TZ\" ]; then sudo ln -sfn \"/usr/share/zoneinfo/$TZ\" /etc/localtime; fi; " +
        "if ! cmp -s package-lock.json .installed-lock; then npm ci --ignore-scripts --no-audit --no-fund && " +
        "node_modules/.bin/screen-relay install --yes && cp package-lock.json .installed-lock; fi; " +
        "if ! command -v google-chrome >/dev/null; then curl -fsSLo /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb && " +
        "sudo apt-get update -q && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q /tmp/chrome.deb && rm -f /tmp/chrome.deb; fi; " +
        "exec node start.mjs"],
        detached: true, env: { VERCEL: "1", DESKTOP_TOKEN: token, DESKTOP_RELAY_URL: relay, ...(scope.timeZone ? { TZ: scope.timeZone } : {}) } });
      const deadline = Date.now() + 45000;
      while (!await ready()) {
        if (Date.now() >= deadline) throw new DesktopFailure("The café computer is still starting. Its first start takes about two minutes; try again shortly.");
        await delay(500);
      }
    }
    // A computer that is still starting answers with that state, never a failure the owner sees as a lost connection.
    if (!opening && actor === "owner" && !await ready()) {
      await authorize();
      if (["view", "files"].includes(action.type)) return { starting: true };
      throw new DesktopFailure("The café computer is still starting. Try again shortly.");
    }
    await authorize();
    const response = await request({ actor, action, session: scope.sessionId }, desktopDeadline(action.type, seconds || undefined));
    if (response.status === 423) throw new DesktopFailure("The owner has private control. Browser input and screenshots are paused.");
    if (response.status === 429) throw new DesktopFailure("The café computer is in use in another conversation. Try again in a few minutes.");
    if (response.status === 413) throw new DesktopFailure("The file is larger than 4 MB.");
    if (response.status === 404) throw new DesktopFailure("No such file in the café computer's workspace.");
    if (!response.ok) throw new DesktopFailure("The browser changed or the action was refused. Its outcome is unconfirmed.", true);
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
