import { beforeEach, describe, expect, it, vi } from "vitest";

const owner = { userId: "11111111-1111-4111-8111-111111111111", businessId: "22222222-2222-4222-8222-222222222222" };
const staffUser = { id: "33333333-3333-4333-8333-333333333333", email: "sam@example.com", user_metadata: { full_name: "Sam" } };
const store = { staffDelegate: vi.fn(), staffConversation: vi.fn() };
const workforce = { store, createConversation: vi.fn() };
const membership = { user: vi.fn() };

vi.mock("./workforce", async (original) => ({
  ...(await original<typeof import("./workforce")>()),
  configuredWorkforce: () => ({ membership, workforce }),
  generalManagerId: () => "gm-id",
}));

const { staffRequest } = await import("./staff-http");
const key = "44444444-4444-4444-8444-444444444444";
const request = (method: string, text?: string) => new Request("https://cafe.test/api/staff", { method, headers: { authorization: "Bearer token" },
  ...(text ? { body: JSON.stringify({ key, content: [{ type: "input_text", text }] }) } : {}) });

describe("staff screen", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    membership.user.mockResolvedValue(staffUser);
    store.staffDelegate.mockResolvedValue({ business_id: owner.businessId, owner_id: owner.userId });
  });

  it("refuses accounts that are not staff", async () => {
    store.staffDelegate.mockResolvedValue(undefined);
    expect((await staffRequest(request("POST", "hi"))).status).toBe(403);
    expect(workforce.createConversation).not.toHaveBeenCalled();
  });

  it("names the staff member's one chat", async () => {
    store.staffConversation.mockResolvedValue("sess_1");
    expect(await (await staffRequest(request("GET"))).json()).toEqual({ name: "Sam", id: "sess_1" });
  });

  it("starts that chat with the general manager as the owner's conversation", async () => {
    store.staffConversation.mockResolvedValueOnce(undefined).mockResolvedValueOnce("sess_1");
    workforce.createConversation.mockResolvedValue({ id: "sess_1" });
    const response = await staffRequest(request("POST", "We're out of oat milk"));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "sess_1" });
    expect(workforce.createConversation).toHaveBeenCalledWith(owner, "gm-id",
      [{ type: "input_text", text: "Sam (staff, via the staff screen): We're out of oat milk" }], "Staff · Sam", false, key);
    expect(store.staffConversation).toHaveBeenLastCalledWith(owner.businessId, staffUser.id, "sess_1");
  });

  it("never starts a second chat", async () => {
    store.staffConversation.mockResolvedValue("sess_1");
    expect(await (await staffRequest(request("POST", "Running late"))).json()).toEqual({ id: "sess_1" });
    expect(workforce.createConversation).not.toHaveBeenCalled();
  });
});
