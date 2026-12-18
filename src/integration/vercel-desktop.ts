import { Sandbox } from "@vercel/sandbox";
import { createClient, RelayError } from "screen-relay";
import { createHmac } from "node:crypto";
import { z } from "zod";

// Pilot only: no business network traffic, credentials, or production activation.
// A browser profile containing real sign-ins requires a separate privacy acceptance.
export const desktopOpenTool = "open_live_desktop";
export const desktopResourceUri = "ui://aicafe/vercel-desktop.html";
const port = 8080;
const timeout = 15 * 60_000;

export type DesktopScope = { businessId: string; ownerId: string; employeeId: string; sessionId: string };
export function desktopPilotImage(scope: Pick<DesktopScope, "businessId" | "ownerId">, env: Record<string, string | undefined> = process.env) {
  if (env.VERCEL_ENV !== "preview" || env.AICAFE_DESKTOP_PILOT_ACCOUNT !== scope.businessId + ":" + scope.ownerId) return;
  const image = env.AICAFE_DESKTOP_PILOT_IMAGE;
  // Pin the provider image; do not silently accept a mutable latest tag.
  return image && /^vercel-labs\/screen-relay\/sandbox-desktop@sha256:[a-f0-9]{64}$/.test(image) ? image : undefined;
}
export function desktopName(scope: DesktopScope, secret: string) {
  return "aicafe-desktop-" + createHmac("sha256", secret).update(JSON.stringify([
    "vercel-desktop-v1", scope.businessId, scope.ownerId, scope.employeeId, scope.sessionId,
  ])).digest("hex").slice(0, 40);
}

const relayState = z.object({ session: z.object({ running: z.literal(true), url: z.string(), token: z.string().regex(/^[a-f0-9]{64}$/) }) });
const grantResult = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/), scope: z.literal("control"), expires_in: z.number().int().positive().max(300) });

export function desktopOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || !/^[a-z0-9-]+\.vercel\.run$/.test(url.hostname) ||
      url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash)
    throw new Error("Unverified sandbox origin.");
  return url.origin;
}

type DesktopSandbox = Pick<Sandbox, "status" | "currentSession" | "stop" | "networkPolicy">;
type Provider = {
  getOrCreate: (params: Parameters<typeof Sandbox.getOrCreate>[0]) => Promise<DesktopSandbox>;
  get: (params: Parameters<typeof Sandbox.get>[0]) => Promise<DesktopSandbox>;
};
type Authorize = () => Promise<unknown>;
export type DesktopTools = {
  open(): Promise<unknown>;
  screenshot(): Promise<Uint8Array>;
  click(x: number, y: number, button?: "left" | "middle" | "right"): Promise<unknown>;
  key(keys: string[]): Promise<unknown>;
  type(text: string): Promise<unknown>;
  stop(): Promise<unknown>;
  viewer(): Promise<{ html: string; origin: string }>;
};

// Vercel owns provisioning/persistence and Screen Relay owns screenshots/input,
// streaming, and the native viewer. This adapter only binds their authority.
export function vercelDesktop(scope: DesktopScope, secret: string, image: string, authorize: Authorize,
  provider: Provider = Sandbox, relay = createClient, fetcher = fetch): DesktopTools {
  const name = desktopName(scope, secret);
  async function checked(sandbox: DesktopSandbox) {
    await authorize();
    if (sandbox.networkPolicy !== "deny-all") throw new Error("Desktop pilot must have no outbound network access.");
    return sandbox;
  }
  async function running() {
    await authorize();
    const sandbox = await checked(await provider.get({ name, resume: false }));
    if (sandbox.status !== "running") throw new Error("The desktop is stopped. Open it to resume.");
    return sandbox;
  }
  async function state(sandbox: DesktopSandbox) {
    const session = sandbox.currentSession();
    const origin = desktopOrigin(session.domain(port));
    const command = await session.runCommand("screen-relay", ["status", "--json", "--show-token"]);
    if (command.exitCode !== 0) return;
    const data = relayState.safeParse(JSON.parse(await command.stdout()));
    if (!data.success || data.data.session.url !== origin) return;
    return { origin, token: data.data.session.token };
  }
  async function connection() {
    const sandbox = await running();
    const info = await state(sandbox);
    if (!info) throw new Error("The desktop stream is unavailable.");
    await authorize();
    return info;
  }
  async function use<T>(fn: (client: ReturnType<typeof createClient>) => Promise<T>) {
    const { origin, token } = await connection();
    const result = await fn(relay({ url: origin, token }));
    await authorize();
    return result;
  }
  return {
    async open() {
      await authorize();
      const sandbox = await provider.getOrCreate({
        name, image, ports: [port], resources: { vcpus: 2 }, timeout, persistent: true,
        networkPolicy: "deny-all", keepLastSnapshots: { count: 1 }, snapshotExpiration: 7 * 86400_000, resume: true,
      });
      try {
        await checked(sandbox);
        if (!await state(sandbox)) {
          const session = sandbox.currentSession();
          const origin = desktopOrigin(session.domain(port));
          const start = await session.runCommand("screen-relay", ["up", "-d", "--public", origin,
            "--audio-output", "off", "--mic", "off", "--json"]);
          if (start.exitCode !== 0 || !await state(sandbox)) throw new Error("The native desktop did not start.");
        }
        await authorize();
        return { status: "running", mode: "offline desktop pilot", note: "No external sites or real sign-in credentials. The owner can use the native viewer in chat." };
      } catch (error) {
        await sandbox.stop().catch(() => {});
        throw error;
      }
    },
    screenshot: () => use(client => client.screenshot()),
    click: (x, y, button) => use(client => client.click(x, y, { button })),
    key: keys => use(client => client.key(...keys)),
    type: text => use(client => client.type(text)),
    async stop() {
      await authorize();
      const sandbox = await checked(await provider.get({ name, resume: false }));
      const result = await sandbox.stop();
      await authorize();
      return { status: result.status };
    },
    async viewer() {
      // Called only by the owner-authenticated MCP App resource endpoint. Neither
      // the Sandbox token nor the limited viewer grant is returned to the agent.
      const { origin, token } = await connection();
      const response = await fetcher(new URL("/grants/control?ttl=300", origin), {
        method: "POST", headers: { Authorization: "Bearer " + token }, redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error("The native viewer grant could not be issued.");
      const grant = grantResult.parse(await response.json());
      if (grant.token === token) throw new Error("Invalid viewer grant.");
      await authorize();
      // Native Screen Relay viewer; the fragment is not sent in the HTTP request.
      // Its Take/Release controls own input. No custom video, input, or clipboard.
      const url = origin + "/#token=" + grant.token + "&amp;scope=control";
      return { origin, html: '<!doctype html><html><body style="margin:0"><p style="margin:0;padding:8px;font:14px system-ui">Offline test desktop — do not enter real credentials.</p><iframe title="Live test desktop" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" src="' + url + '" style="width:100%;height:480px;border:0"></iframe><script>const rpc=(method,params,id)=>window.parent.postMessage({jsonrpc:"2.0",method,params,...(id===undefined?{}:{id})},"*");window.addEventListener("message",event=>{if(event.source!==window.parent||event.data?.jsonrpc!=="2.0"||event.data?.id!==1||!event.data.result)return;rpc("ui/notifications/initialized",{});rpc("ui/notifications/size-changed",{height:520});});rpc("ui/initialize",{protocolVersion:"2026-01-26",appInfo:{name:"screen-relay",version:"0.2.0"},appCapabilities:{availableDisplayModes:["inline"]}},1);</script></body></html>' };
    },
  };
}

export function desktopError(error: unknown) {
  // Never forward provider URLs, credentials, native command output or raw errors.
  return error instanceof RelayError && error.reason === "control_taken" ? "The owner took control." :
    error instanceof RelayError && error.reason === "busy" ? "Desktop input is busy. The owner can release control." :
    "The native desktop operation was unavailable. Its outcome is unconfirmed.";
}
