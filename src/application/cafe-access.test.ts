import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { adminRequest, cafeAccessRequest } from "./cafe-access";
import * as workforceRuntime from "./workforce";

const cafe = "abcdabcd-abcd-4bcd-8bcd-abcdabcdabcd";
const admin = { id: "admin-1", app_metadata: { aicafe_admin: true } };
function signedIn(user: unknown, answer: () => Response = () => Response.json(null)) {
  vi.spyOn(workforceRuntime, "configuredWorkforce").mockReturnValue({
    workforce: { store: { cafeAccess: async () => ({ state: "open", until: null, packageCents: 49900, priceCents: 49900 }) } },
    membership: { user: async () => user, authorize: async () => ({ owner: { businessId: cafe, userId: "owner-1" }, business: async () => null }) } } as never);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fixture.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE", "fixture-service-role");
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () => answer());
}
const request = (body?: unknown) => new Request("https://fixture.test/api/admin", { method: body === undefined ? "GET" : "POST",
  headers: { Authorization: "Bearer fixture" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
const sent = (network: ReturnType<typeof signedIn>) => network.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, JSON.parse(String(init?.body))]);

describe("who may use a café's team, and on what terms", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it("lets only an account marked in Supabase app metadata read or change cafés", async () => {
    for (const [user, status] of [[null, 401], [{ id: "a", app_metadata: {}, user_metadata: { aicafe_admin: true } }, 403], [{ id: "a", app_metadata: { aicafe_admin: "true" } }, 403]] as const) {
      const network = signedIn(user);
      for (const body of [undefined, { action: "approve", cafe }, { action: "create-code", trialDays: 7, percentOff: 0, maxCafes: 1 }])
        expect((await adminRequest(request(body))).status).toBe(status);
      expect(network).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    }
    const network = signedIn(admin);
    expect((await adminRequest(request({ action: "approve", cafe }))).status).toBe(200);
    expect(sent(network)).toEqual([["/rest/v1/rpc/admin_change_cafe_access", { p_admin: "admin-1", p_business: cafe, p_action: "approve" }]]);
  });

  it("refuses terms that are not one of the packages, cost more than it, or are not whole free days", async () => {
    const network = signedIn(admin);
    const start = { action: "start", cafe, packageCents: 49900, priceCents: 39900, trialDays: 7 };
    for (const wrong of [{ packageCents: 50000 }, { priceCents: 49901 }, { priceCents: -1 }, { trialDays: 1.5 }, { trialDays: null }, { cafe: "all" }, { approved: true }])
      expect((await adminRequest(request({ ...start, ...wrong }))).status).toBe(400);
    expect(network).not.toHaveBeenCalled();
    expect((await adminRequest(request(start))).status).toBe(200);
  });

  it("keeps only the hash of a code and finds it however the owner types it", async () => {
    const hash = createHash("sha256").update("WELCOME7").digest("hex");
    let network = signedIn(admin, () => new Response(null, { status: 201 }));
    const made = await adminRequest(request({ action: "create-code", code: "welcome-7", trialDays: 7, percentOff: 20, maxCafes: 1 }));
    expect(await made.json()).toEqual({ code: "WELCOME7" });
    expect(sent(network)).toEqual([["/rest/v1/free_access_codes", { code_hash: hash, code_hint: "OME7", trial_days: 7, percent_off: 20, max_cafes: 1, note: null, created_by: "admin-1" }]]);
    vi.restoreAllMocks();
    network = signedIn(admin);
    expect((await cafeAccessRequest(request({ code: " Wel come 7", packageCents: 49900 }))).status).toBe(200);
    // The café is the signed-in owner's own; naming another is refused.
    expect(sent(network)).toEqual([["/rest/v1/rpc/redeem_free_access_code", { p_business: cafe, p_code_hash: hash, p_package_cents: 49900 }]]);
    expect((await cafeAccessRequest(request({ code: "WELCOME7", packageCents: 49900, cafe }))).status).toBe(400);
  });
});
