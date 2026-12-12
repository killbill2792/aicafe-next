import { beforeEach, describe, expect, it, vi } from "vitest";

const owner = { userId: "11111111-1111-4111-8111-111111111111", businessId: "22222222-2222-4222-8222-222222222222" };
const staffUser = { id: "33333333-3333-4333-8333-333333333333", email: "sam@example.com", user_metadata: { full_name: "Sam" } };
const store = { staffDelegate: vi.fn(), staffConversation: vi.fn() };
const workforce = { store, createConversation: vi.fn(), submitConversation: vi.fn(), readConversation: vi.fn() };
const membership = { user: vi.fn() };

vi.mock("./workforce", async (original) => ({
  ...(await original<typeof import("./workforce")>()),
  configuredWorkforce: () => ({ membership, workforce }),
  generalManagerId: () => "gm-id",
}));
vi.mock("./conversations", () => ({ conversationHistory: vi.fn() }));

const { staffRequest } = await import("./staff-http");
const post = (message: string) => new Request("https://cafe.test/api/staff", { method: "POST", headers: { authorization: "Bearer token" },
  body: JSON.stringify({ requestId: "44444444-4444-4444-8444-444444444444", message }) });

describe("staff screen", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    membership.user.mockResolvedValue(staffUser);
    store.staffDelegate.mockResolvedValue({ business_id: owner.businessId, owner_id: owner.userId });
  });

  it("refuses accounts that are not staff", async () => {
    store.staffDelegate.mockResolvedValue(undefined);
    expect((await staffRequest(post("hi"))).status).toBe(403);
    expect(workforce.createConversation).not.toHaveBeenCalled();
  });

  it("starts the staff member's one conversation with the general manager as the owner's chat", async () => {
    store.staffConversation.mockResolvedValueOnce(undefined).mockResolvedValueOnce("sess_1");
    workforce.createConversation.mockResolvedValue({ id: "sess_1" });
    expect((await staffRequest(post("We're out of oat milk"))).status).toBe(202);
    expect(workforce.createConversation).toHaveBeenCalledWith(owner, "gm-id",
      "Sam (staff, via the staff screen): We're out of oat milk", "Staff · Sam", false, "44444444-4444-4444-8444-444444444444");
    expect(store.staffConversation).toHaveBeenLastCalledWith(owner.businessId, staffUser.id, "sess_1");
  });

  it("continues the same conversation afterwards", async () => {
    store.staffConversation.mockResolvedValue("sess_1");
    expect((await staffRequest(post("Running 20 minutes late"))).status).toBe(202);
    expect(workforce.createConversation).not.toHaveBeenCalled();
    expect(workforce.submitConversation).toHaveBeenCalledWith(owner, "gm-id", "sess_1",
      [{ type: "input_text", text: "Sam (staff, via the staff screen): Running 20 minutes late" }], "44444444-4444-4444-8444-444444444444");
  });
});
