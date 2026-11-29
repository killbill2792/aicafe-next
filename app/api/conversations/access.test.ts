import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "./[[...path]]/route";

const context = { params: Promise.resolve({ path: ["thread"] }) };
const headers = { Authorization: "Bearer test-user", "X-Business-Id": "other" };
const request = () =>
  new Request("http://application.test/api/conversations/thread", { headers });
const network = vi.fn<typeof fetch>();
const json = (value: unknown) => Response.json(value);

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://identity.example.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture");
  vi.stubEnv("CAFE_BUSINESS_ID", "cafe");
  vi.stubEnv("INTELLIGENCE_ORIGIN", "https://agent.example.test");
  vi.stubGlobal("fetch", network);
});
afterEach(() => {
  network.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("requires a signed-in user before reading any history", async () => {
  expect((await GET(new Request(request().url), context)).status).toBe(401);
  expect(network).not.toHaveBeenCalled();
});

it("rejects a revoked membership before contacting intelligence", async () => {
  network
    .mockResolvedValueOnce(json({ id: "owner" }))
    .mockResolvedValueOnce(json([]));
  expect((await GET(request(), context)).status).toBe(403);
  expect(network).toHaveBeenCalledTimes(2);
  const lookup = new URL(String(network.mock.calls[1][0]));
  expect(lookup.searchParams.get("user_id")).toBe("eq.owner");
  expect(lookup.searchParams.get("business_id")).toBe("eq.cafe");
});

it("binds a run to the selected conversation", async () => {
  network
    .mockResolvedValueOnce(json({ id: "owner" }))
    .mockResolvedValueOnce(json([{ business_id: "cafe" }]));
  const req = new Request(request().url, {
    method: "POST",
    headers,
    body: JSON.stringify({ threadId: "other" }),
  });
  expect((await POST(req, context)).status).toBe(400);
  expect(network).toHaveBeenCalledTimes(2);
});

it("streams the provider payload with verified workspace scope", async () => {
  const event = 'data: {"type":"RUN_FINISHED"}\n\n';
  network
    .mockResolvedValueOnce(json({ id: "owner" }))
    .mockResolvedValueOnce(json([{ business_id: "cafe" }]))
    .mockResolvedValueOnce(
      new Response(event, { headers: { "Content-Type": "text/event-stream" } }),
    );
  const input = {
    threadId: "thread",
    runId: "run",
    forwardedProps: { interaction: "confirmed" },
  };
  const req = new Request(request().url, {
    method: "POST",
    headers,
    body: JSON.stringify(input),
  });
  const response = await POST(req, context);
  expect(await response.text()).toBe(event);
  const [target, init] = network.mock.calls[2];
  expect(String(target)).toBe(
    "https://agent.example.test/conversations/thread",
  );
  expect(new Headers(init?.headers).get("X-Business-Id")).toBe("cafe");
  expect(JSON.parse(String(init?.body))).toEqual(input);
});
