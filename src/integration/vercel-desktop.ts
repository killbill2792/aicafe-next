import { Sandbox } from "@vercel/sandbox";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

export const desktopOpenTool = "open_live_desktop";
export const desktopHandoffTool = {
  type: "function" as const, name: "request_desktop_handoff", defer_loading: true,
  description: "Pause this turn for the owner to sign in privately, review and send what you prepared, or operate the open live desktop. Give the page's web address as url so the owner can start there if the browser has to be restarted. Only the handback or cancellation reaches this conversation.",
  parameters: z.toJSONSchema(z.object({ reason: z.string().min(1), url: z.url({ protocol: /^https?$/ }).optional() }).strict()),
};
export type DesktopScope = {
  businessId: string; ownerId: string; employeeId: string; sessionId: string; authorizationVersion: string;
};
// "*" in AICAFE_DESKTOP_ORIGINS opens the whole web, like a hosted computer: any site, forms and
// sign-ins, with the owner watching and able to take control. "*" in AICAFE_DESKTOP_ACCOUNT
// enables the browser for every café owner's conversations.
export const openWeb = "*";
export const isOpenWeb = (sites: readonly string[]) => sites.length === 1 && sites[0] === openWeb;
export function desktopUrl(sites: readonly string[], value: string) {
  const url = URL.parse(value);
  if (!url || url.username || url.password) return false;
  return isOpenWeb(sites) ? url.protocol === "https:" || url.protocol === "http:" : sites.includes(url.origin);
}
export function desktopSites(businessId: string, ownerId: string, env: Record<string, string | undefined> = process.env) {
  if (!businessId || !ownerId) return;
  const account = env.AICAFE_DESKTOP_ACCOUNT?.trim();
  if (account !== openWeb && account !== businessId + ":" + ownerId) return;
  if (env.AICAFE_DESKTOP_ORIGINS?.trim() === openWeb) return [openWeb];
  const origins = env.AICAFE_DESKTOP_ORIGINS?.split(",").map(site => site.trim());
  if (!origins?.length || !origins.every(site => {
    const url = URL.parse(site);
    return url?.origin === site && url.protocol === "https:" && !url.port && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname);
  })) return;
  return [...new Set(origins)].sort();
}
// One computer per café owner, shared by that café's employees and conversations, so sign-ins
// carry over. No other café's name can be derived from it.
export function desktopName(scope: Pick<DesktopScope, "businessId" | "ownerId">, secret: string, sites: string[], signInUrls: string[] = []) {
  const binding = ["computer-v1", signInUrls, scope.businessId, scope.ownerId, sites];
  return "aicafe-desktop-" + createHmac("sha256", secret).update(JSON.stringify(binding)).digest("hex").slice(0, 40);
}

const position = z.number().min(0).max(1);
export const desktopInputs = {
  click: z.object({ x: position, y: position, button: z.enum(["left", "middle", "right"]).optional() }),
  key: z.object({ keys: z.array(z.string()).min(1) }),
  type: z.object({ text: z.string() }),
  scroll: z.object({ dx: z.number(), dy: z.number() }),
  back: z.object({}),
};
// The owner drives the café computer directly through Screen Relay's viewer during control,
// so the server handles only the control transitions.
export const ownerDesktopAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("view"), lease: z.uuid().optional() }),
  z.object({ type: z.literal("status") }),
  z.object({ type: z.literal("take") }),
  z.object({ type: z.literal("reopen"), url: z.url() }),
  z.object({ type: z.literal("release"), lease: z.uuid() }),
  z.object({ type: z.literal("stop"), lease: z.uuid() }),
  z.object({ type: z.literal("forget") }),
]);
export type DesktopAction = { type: string; [key: string]: unknown };
export type DesktopTools = {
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
export function vercelDesktop(scope: DesktopScope, secret: string, sites: string[], authorize: () => Promise<void>,
  provider: Pick<typeof Sandbox, "get" | "getOrCreate"> = Sandbox, fetcher = fetch): DesktopTools {
  const signInUrls = (process.env.AICAFE_DESKTOP_SIGN_IN_URLS ?? "").split(",").map(s => s.trim()).filter(s => {
    const url = URL.parse(s);
    return url && desktopUrl(sites, s) && s === url.origin + url.pathname;
  }).sort();
  const name = desktopName(scope, secret, sites, signInUrls);
  const open = isOpenWeb(sites);
  const allow = open ? [] : [...new Set(["registry.npmjs.org", "dl.google.com", "archive.ubuntu.com", "security.ubuntu.com",
    ...sites.map(site => new URL(site).hostname)])].sort();
  async function send(actor: "owner" | "agent", action: DesktopAction) {
    const reopen = actor === "owner" && action.type === "reopen";
    if (reopen && !(open ? desktopUrl(sites, String(action.url)) : sites.includes(String(action.url)))) throw new DesktopFailure("Unapproved restart.");
    const opening = reopen || actor === "agent" && action.type === "open";
    if (opening && action.url && !desktopUrl(sites, String(action.url)))
      throw new DesktopFailure(open ? "Only web addresses (http or https) can be opened." : "Site outside the authorized browser origins: " + sites.join(", "));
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
      // The computer is off. Starting it again keeps its sign-ins. The open web has no fixed
      // site to restart at; the waiting request supplies its page.
      return { expired: true, sites: open ? [] : sites };
    }
    const box = opening ? await provider.getOrCreate({
      name, image: "vercel-labs/screen-relay/sandbox-desktop@sha256:4607f6e871c45b1394d5c4d3d8944e541423ff5b8b8c6bad019fe6434fd77454",
      ports: [8080, 8081], resources: { vcpus: 2 }, timeout: 900_000, persistent: true, snapshotExpiration: desktopRetention,
      networkPolicy: open ? "allow-all" : { allow }, resume: true,
    }) : existing;
    if (box?.status !== "running") throw new DesktopFailure("The browser has stopped.");
    if (!box.persistent) throw new DesktopFailure("The café computer must keep its own storage.");
    const vm = box.currentSession();
    for (const policy of [box.networkPolicy, vm.networkPolicy]) {
      // The SDK represents header injection and forwarding as a rules object.
      if (open ? policy !== "allow-all" : !policy || typeof policy !== "object" || !Array.isArray(policy.allow) || policy.subnets?.allow?.length ||
          JSON.stringify([...policy.allow].sort()) !== JSON.stringify(allow))
        throw new DesktopFailure("Unverified browser network policy.");
    }
    const url = vm.domain(8081), relay = vm.domain(8080);
    if (![url, relay].every(u => /^https:\/\/[a-z0-9-]+\.vercel\.run$/.test(u))) throw new DesktopFailure("Unverified browser endpoint.");
    const token = createHmac("sha256", secret).update(JSON.stringify(["browser-worker", name, vm.sessionId])).digest("hex");
    const request = (body: unknown) => fetcher(url, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20000),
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
        "sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q /tmp/chrome.deb && rm -f /tmp/chrome.deb; fi; " +
        "exec node start.mjs"],
        detached: true, env: { VERCEL: "1", DESKTOP_TOKEN: token, DESKTOP_RELAY_URL: relay, DESKTOP_ORIGINS: JSON.stringify(sites),
          DESKTOP_SIGN_IN_URLS: JSON.stringify(signInUrls) } });
      const deadline = Date.now() + 45000;
      while (!await ready()) {
        if (Date.now() >= deadline) throw new DesktopFailure("The café computer is still starting. Its first start takes about two minutes; try again shortly.");
        await delay(500);
      }
    }
    await authorize();
    const response = await request({ actor, action, session: scope.sessionId });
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
