import { beforeEach, describe, expect, it, vi } from "vitest";

const owner = { userId: "11111111-1111-4111-8111-111111111111", businessId: "22222222-2222-4222-8222-222222222222" };
const staffUser = { id: "33333333-3333-4333-8333-333333333333", email: "sam@example.com", user_metadata: { full_name: "Sam" } };
const store = { staffDelegate: vi.fn(), staffMessages: vi.fn(), staffPicture: vi.fn(), staffMembers: vi.fn() };
const workforce = { store, messageFromStaff: vi.fn(), cafeZone: async () => "America/Los_Angeles" };
const membership = { user: vi.fn() };

vi.mock("./workforce", async (original) => ({
  ...(await original<typeof import("./workforce")>()),
  configuredWorkforce: () => ({ membership, workforce }),
}));

const { staffRequest, ownerStaffRequest } = await import("./staff-http");
const id = "44444444-4444-4444-8444-444444444444";
const request = (method: string, text?: string) => new Request("https://cafe.test/api/staff", { method, headers: { authorization: "Bearer token" },
  ...(text ? { body: JSON.stringify({ id, text }) } : {}) });
const saved = [
  { id, author: "staff", body: "2 cartons of oat milk left", employee_session_id: null, created_at: "2026-12-12T22:54:00Z" },
  { id: "55555555-5555-4555-8555-555555555555", author: "manager", body: "Thanks Sam, noted.", employee_session_id: "sess_work", created_at: "2026-12-12T22:55:00Z" },
];

describe("staff chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    membership.user.mockResolvedValue(staffUser);
    store.staffDelegate.mockResolvedValue({ business_id: owner.businessId, owner_id: owner.userId });
    store.staffMessages.mockResolvedValue(saved);
  });

  it("treats a signed-in nonstaff probe as an empty result without granting staff access", async () => {
    store.staffDelegate.mockResolvedValue(undefined);
    const probe = new Request("https://cafe.test/api/staff?access", { headers: { authorization: "Bearer token" } });
    expect((await staffRequest(probe)).status).toBe(204);
    expect((await staffRequest(request("GET"))).status).toBe(403);
    expect(store.staffMessages).not.toHaveBeenCalled();
    membership.user.mockResolvedValue(null);
    expect((await staffRequest(probe)).status).toBe(401);
  });

  it("refuses accounts that are not staff", async () => {
    store.staffDelegate.mockResolvedValue(undefined);
    expect((await staffRequest(request("POST", "hi"))).status).toBe(403);
    expect(workforce.messageFromStaff).not.toHaveBeenCalled();
  });

  it("shows only the two people's messages, without sessions or anyone's work", async () => {
    const response = await staffRequest(request("GET"));
    expect(await response.json()).toEqual({ name: "Sam", timeZone: "America/Los_Angeles", messages: [
      { id, author: "staff", body: "2 cartons of oat milk left", at: "2026-12-12T22:54:00Z" },
      { id: "55555555-5555-4555-8555-555555555555", author: "manager", body: "Thanks Sam, noted.", at: "2026-12-12T22:55:00Z" },
    ] });
    expect(store.staffMessages).toHaveBeenCalledWith(owner.businessId, staffUser.id);
  });

  it("shows a staff member the picture sent with their own message", async () => {
    store.staffMessages.mockResolvedValue([{ ...saved[1], image_id: "77777777-7777-4777-8777-777777777777" }]);
    expect((await (await staffRequest(request("GET"))).json()).messages).toEqual([{ id: saved[1].id, author: "manager", body: "Thanks Sam, noted.", at: saved[1].created_at, picture: true }]);
    const picture = (message: string) => staffRequest(new Request("https://cafe.test/api/staff?picture=" + message, { headers: { authorization: "Bearer token" } }));
    store.staffPicture.mockResolvedValueOnce({ content_type: "image/png", data: Buffer.from("sign") });
    const shown = await picture(saved[1].id);
    expect([shown.status, shown.headers.get("content-type"), await shown.text()]).toEqual([200, "image/png", "sign"]);
    expect(store.staffPicture).toHaveBeenCalledWith(owner.businessId, staffUser.id, saved[1].id);
    store.staffPicture.mockResolvedValue(undefined);
    for (const other of [id, "not-an-id"]) expect((await picture(other)).status).toBe(404);
  });

  it("sends a staff text to the general manager as the staff member", async () => {
    expect((await staffRequest(request("POST", "  The grinder is fixed  "))).status).toBe(202);
    expect(workforce.messageFromStaff).toHaveBeenCalledWith(owner, { id: staffUser.id, name: "Sam" }, id, "The grinder is fixed", undefined);
  });

  it("lets the owner read a staff member's chat, and only their own staff", async () => {
    store.staffMembers.mockResolvedValue([{ user_id: staffUser.id, name: "Sam" }]);
    const read = (userId: string) => ownerStaffRequest(new Request("https://cafe.test/api/workforce/staff/" + userId), owner, store as never, userId);
    expect((await (await read(staffUser.id)).json()).messages).toHaveLength(2);
    await expect(read("66666666-6666-4666-8666-666666666666")).rejects.toMatchObject({ status: 404 });
  });
});
