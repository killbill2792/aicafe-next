import { Sandbox } from "@vercel/sandbox";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

export const desktopOpenTool = "open_live_desktop";
export const desktopHandoffTool = {
  type: "function" as const, name: "request_desktop_handoff", defer_loading: true,
  description: "Pause this turn for the owner to sign in privately or operate the open live desktop. Only the handback or cancellation reaches this conversation.",
  parameters: z.toJSONSchema(z.object({ reason: z.string().min(1) }).strict()),
};
export type DesktopScope = {
  businessId: string; ownerId: string; employeeId: string; sessionId: string; authorizationVersion: string;
};
export function desktopSites(businessId: string, ownerId: string, env: Record<string, string | undefined> = process.env) {
  if (!businessId || !ownerId || env.AICAFE_DESKTOP_ACCOUNT !== businessId + ":" + ownerId) return;
  const origins = env.AICAFE_DESKTOP_ORIGINS?.split(",").map(site => site.trim());
  if (!origins?.length || !origins.every(site => {
    const url = URL.parse(site);
    return url?.origin === site && url.protocol === "https:" && !url.port && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname);
  })) return;
  return [...new Set(origins)].sort();
}
export function desktopName(scope: DesktopScope, secret: string, sites: string[]) {
  const binding = ["browser-v2", scope.businessId, scope.ownerId, scope.employeeId, scope.sessionId, scope.authorizationVersion, sites];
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
const control = z.object({ lease: z.uuid(), origin: z.string(), documentId: z.uuid() });
export const ownerDesktopAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("view"), lease: z.uuid().optional() }),
  z.object({ type: z.literal("take") }),
  z.object({ type: z.literal("release"), lease: z.uuid() }),
  z.object({ type: z.literal("stop"), lease: z.uuid() }),
  ...Object.entries(desktopInputs).map(([type, input]) => control.extend({ ...input.shape, type: z.literal(type) })),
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

// The VM never receives a platform token from the caller. Only the server knows
// the per-incarnation capability. Neither endpoint returns it to the UI or MCP.
export function vercelDesktop(scope: DesktopScope, secret: string, sites: string[], authorize: () => Promise<void>,
  provider: Pick<typeof Sandbox, "get" | "getOrCreate"> = Sandbox, fetcher = fetch): DesktopTools {
  const name = desktopName(scope, secret, sites);
  const allow = [...new Set(["registry.npmjs.org", ...sites.map(site => new URL(site).hostname)])].sort();
  async function send(actor: "owner" | "agent", action: DesktopAction) {
    const open = actor === "agent" && action.type === "open";
    if (open && action.url && !sites.includes(new URL(String(action.url)).origin))
      throw new DesktopFailure("Site outside the authorized browser origins: " + sites.join(", "));
    await authorize();
    const box = open ? await provider.getOrCreate({
      name, image: "vercel-labs/screen-relay/sandbox-desktop@sha256:4607f6e871c45b1394d5c4d3d8944e541423ff5b8b8c6bad019fe6434fd77454",
      ports: [8080], resources: { vcpus: 2 }, timeout: 900_000, persistent: false,
      networkPolicy: { allow }, resume: true,
    }) : await provider.get({ name, resume: false });
    if (box.status !== "running") throw new DesktopFailure("The browser has stopped.");
    if (box.persistent) throw new DesktopFailure("Browser storage must be temporary.");
    const vm = box.currentSession();
    for (const policy of [box.networkPolicy, vm.networkPolicy]) {
      // The SDK represents header injection and forwarding as a rules object.
      if (!policy || typeof policy !== "object" || !Array.isArray(policy.allow) || policy.subnets?.allow?.length ||
          JSON.stringify([...policy.allow].sort()) !== JSON.stringify(allow))
        throw new DesktopFailure("Unverified browser network policy.");
    }
    const url = vm.domain(8080);
    if (!/^https:\/\/[a-z0-9-]+\.vercel\.run$/.test(url)) throw new DesktopFailure("Unverified browser endpoint.");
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
    if (open && !await ready()) {
      await authorize();
      const files = await Promise.all(["browser.mjs", "start.mjs", "package.json", "package-lock.json"].map(async file => ({
        path: file, content: await readFile(process.cwd() + "/src/integration/desktop/" + file),
      })));
      await vm.writeFiles(files);
      // A competing open joins the same process. No user input enters a command,
      // environment variable, provider log or browser launch argument.
      await vm.runCommand({ cmd: "flock", args: ["-n", ".desktop-lock", "sh", "-ec",
        "if [ ! -f .installed ]; then npm ci --ignore-scripts --no-audit --no-fund && touch .installed; fi; exec node start.mjs"],
        detached: true, env: { DESKTOP_TOKEN: token, DESKTOP_ORIGINS: JSON.stringify(sites) } });
      const deadline = Date.now() + 40000;
      while (!await ready()) {
        if (Date.now() >= deadline) throw new DesktopFailure("The browser did not start in time.");
        await delay(500);
      }
    }
    await authorize();
    const response = await request({ actor, action });
    if (response.status === 423) throw new DesktopFailure("The owner has private control. Browser input and screenshots are paused.");
    if (!response.ok) throw new DesktopFailure("The browser changed or the action was refused. Its outcome is unconfirmed.");
    const result = await response.json() as Record<string, unknown>;
    await authorize();
    if (action.type === "stop" && result.stopped === true) await vm.stop();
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
