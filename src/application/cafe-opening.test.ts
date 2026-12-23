import { afterEach, describe, expect, it, vi } from "vitest";
import * as workforceRuntime from "./workforce";
import { workspaceRequest } from "./workspace-http";

const week = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map(day => [day, day === "sun" ? [] : [["06:30", "18:00"]]]));
const cafe = { name: "River Street Coffee", address: "12 River St", suite: "", city: "Chicago", region: "Illinois", postalCode: "60601", timezone: "America/Chicago", openHours: week };

function signedIn(user: { id: string } | null, answer: () => Response = () => Response.json("cafe-1")) {
  vi.spyOn(workforceRuntime, "configuredWorkforce").mockReturnValue({ workforce: {} as never, membership: { user: async () => user } as never });
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fixture.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE", "fixture-service-role");
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () => answer());
}
const open = (body: unknown) => workspaceRequest(new Request("https://fixture.test/api/workspace", { method: "POST",
  headers: { Authorization: "Bearer fixture" }, body: JSON.stringify(body) }));

describe("opening a new owner's café", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it("uses the account Supabase Auth confirmed and the details the owner gave", async () => {
    const network = signedIn({ id: "owner-1" });
    expect((await open(cafe)).status).toBe(201);
    expect(network).toHaveBeenCalledTimes(1);
    expect(String(network.mock.calls[0][0])).toBe("https://fixture.test/rest/v1/rpc/open_owner_cafe");
    expect(JSON.parse(String(network.mock.calls[0][1]?.body))).toEqual({ p_owner: "owner-1", p_name: "River Street Coffee", p_timezone: "America/Chicago",
      p_address: "12 River St", p_suite: "", p_city: "Chicago", p_region: "Illinois", p_postal_code: "60601", p_open_hours: week });
  });

  it("opens nothing without a confirmed account, for another account, or with details missing", async () => {
    let network = signedIn(null);
    expect((await open(cafe)).status).toBe(401);
    expect(network).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    network = signedIn({ id: "owner-1" });
    for (const wrong of [{ ...cafe, owner: "owner-2" }, { ...cafe, name: " " }, { ...cafe, city: "" }, { ...cafe, address: " " }, { ...cafe, postalCode: "606" }, { ...cafe, timezone: "Chicago" },
      { ...cafe, openHours: { ...week, mon: [["25:00", "18:00"]] } }, { ...cafe, openHours: { ...week, mon: [["", ""]] } },
      { ...cafe, openHours: { ...week, sun: undefined } }, { ...cafe, address: undefined }, null]) {
      expect((await open(wrong)).status).toBe(400);
    }
    expect(network).not.toHaveBeenCalled();
  });

  it("tells a staff member to use another email", async () => {
    signedIn({ id: "staff-1" }, () => Response.json({ code: "42501", message: "staff_account_restricted" }, { status: 403 }));
    const response = await open(cafe);
    expect(response.status).toBe(403);
    expect((await response.json()).error).toContain("Use another email");
  });
});
