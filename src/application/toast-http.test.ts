import { beforeEach, expect, it, vi } from "vitest";
const workforce = { toastConnection: vi.fn(async () => ({ state: "connected" })), connectToast: vi.fn(async () => ({ state: "connected" })), disconnectToast: vi.fn(async () => ({ state: "disconnected", saved: true })) };
const owner = { businessId: "b", userId: "u" };
let signedIn = true;
vi.mock("./http", async original => ({ ...await original<typeof import("./http")>(), authorized: async () => {
  if (!signedIn) throw new (await import("./workforce")).AccessError(401, "Sign in to continue.");
  return { workforce, owner };
} }));
import { toastConnectionRequest } from "./toast-http";

const send = (method: string, body?: unknown) => toastConnectionRequest(new Request("https://cafe.test/api/workspace/toast", { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
const id = "00000000-0000-4000-8000-0000000000a1", keys = { action: "connect", clientId: " client ", clientSecret: "secret", locations: [{ id, restaurantId: id }] };
beforeEach(() => { signedIn = true; vi.clearAllMocks(); });

it("reads, connects and disconnects the café's Toast for its signed-in owner only", async () => {
  expect(await (await send("GET")).json()).toEqual({ state: "connected" });
  expect((await send("POST", keys)).status).toBe(200);
  expect(workforce.connectToast).toHaveBeenCalledExactlyOnceWith(owner, { ...keys, clientId: "client" });
  expect((await send("POST", { action: "reconnect" })).status).toBe(200);
  expect(await (await send("DELETE")).json()).toEqual({ state: "disconnected", saved: true });
  signedIn = false;
  for (const method of ["GET", "DELETE"]) expect((await send(method)).status).toBe(401);
  expect(workforce.disconnectToast).toHaveBeenCalledTimes(1);
});

it("says what is missing and never repeats the secret", async () => {
  const wrong = await send("POST", { ...keys, locations: [{ id, restaurantId: "1234" }] }), empty = await send("POST", { ...keys, clientSecret: "" });
  expect([wrong.status, empty.status]).toEqual([400, 400]);
  const said = JSON.stringify([await wrong.json(), await empty.json()]);
  expect(said).toContain("location GUID isn't complete");
  expect(said).toContain("Enter the client ID");
  expect(said).not.toContain("secret\"");
  expect(workforce.connectToast).not.toHaveBeenCalled();
});
