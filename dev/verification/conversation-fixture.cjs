const http = require("node:http");
const { setTimeout: delay } = require("node:timers/promises");

const employees = [
  { id: "luna", name: "Luna", role: "General Manager" },
  { id: "mina", name: "Mina", role: "Marketing" },
  { id: "alex", name: "Alex", role: "Finance" },
  { id: "noor", name: "Noor", role: "Operations" },
  { id: "sam", name: "Sam", role: "People & Staffing" },
];
const conversations = [
  ["weekend", "Weekend service plan", 0],
  ["handoff", "Sunday handoff", 0],
  ["menu", "Winter menu launch", 0],
  ["campaign", "December campaign", 1],
  ["margin", "November margins", 2],
  ["suppliers", "Supplier check-in", 3],
  ["rota", "December rota", 4],
].map(([id, title, employee]) => ({
  id,
  title,
  employee: employees[employee],
}));

const brief = `## Saturday service plan

I checked the rota against last weekend’s orders. **The 9–11 am rush is covered**, with one adjustment to make before opening.

| Station | Coverage | Action |
| :--- | :--- | :--- |
| Espresso | 2 on bar | Keep both until 11 am |
| Counter | 1 + floater | Move floater up at 9 am |
| Prep | 1 in kitchen | Start pastries 30 min early |

**Before doors open:** prep one extra batch of cold brew. We sold out by 10:40 last Saturday.`;
const user = {
  id: "fixture-owner",
  aud: "authenticated",
  role: "authenticated",
  email: "owner@example.test",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-11-01T00:00:00Z",
};
const message = (id, role, content) => ({ id, role, content });

async function startFixture() {
  const history = new Map([
    [
      "weekend",
      [
        message(
          "request",
          "user",
          "Luna, are we ready for Saturday’s morning rush?",
        ),
        message("brief", "assistant", brief),
      ],
    ],
    [
      "handoff",
      [
        message(
          "handoff-answer",
          "assistant",
          "The Sunday handoff is ready for your review.",
        ),
      ],
    ],
    [
      "campaign",
      [
        message(
          "campaign-answer",
          "assistant",
          "The December campaign draft is ready to review.",
        ),
      ],
    ],
  ]);
  const runs = [];
  const unavailable = new Set();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const json = (body, status = 200) =>
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(body));
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "authorization, apikey, content-type, x-client-info, x-supabase-api-version",
    );
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    if (url.pathname === "/auth/v1/token") {
      const token = [
        "eyJhbGciOiJIUzI1NiJ9",
        Buffer.from(
          JSON.stringify({
            sub: user.id,
            exp: Math.floor(Date.now() / 1000) + 3600,
          }),
        ).toString("base64url"),
        "fixture",
      ].join(".");
      return json({
        access_token: token,
        refresh_token: "fixture-refresh",
        token_type: "bearer",
        expires_in: 3600,
        user,
      });
    }
    if (url.pathname === "/auth/v1/user") return json(user);
    if (url.pathname === "/auth/v1/logout") return res.writeHead(204).end();
    if (url.pathname === "/rest/v1/memberships")
      return json([{ business_id: "fixture-cafe" }]);
    if (url.pathname === "/conversations") return json({ conversations });
    const entry = conversations.find(
      ({ id }) => url.pathname === "/conversations/" + id,
    );
    if (!entry) return json({ error: "Unavailable" }, 404);
    if (req.method === "GET") {
      if (unavailable.delete(entry.id))
        return json({ error: "Temporary failure" }, 503);
      return json({ messages: history.get(entry.id) ?? [] });
    }

    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    runs.push(input);
    const messageId = "reply-" + runs.length;
    const completedAction = input.forwardedProps?.a2uiAction?.userAction?.name;
    const answer = completedAction
      ? "Cold brew added to the opening checklist."
      : "## Opening prep\n\nCold brew can go on the opening checklist.\n\n| Item | Owner |\n| --- | --- |\n| Cold brew | Opening lead |";
    const activity = {
      activityType: "a2ui-surface",
      content: {
        a2ui_operations: [
          { version: "v0.9", createSurface: { surfaceId: messageId } },
          {
            version: "v0.9",
            updateComponents: {
              surfaceId: messageId,
              components: [
                {
                  id: "root",
                  component: "Button",
                  label: "Add to checklist",
                  action: { name: "add_to_checklist" },
                },
              ],
            },
          },
        ],
      },
    };
    const updated = [
      ...input.messages,
      message(messageId, "assistant", answer),
    ];
    if (!completedAction)
      updated.push({
        id: "activity-" + messageId,
        role: "activity",
        ...activity,
      });
    history.set(entry.id, updated);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const event = (data) => res.write("data: " + JSON.stringify(data) + "\n\n");
    event({ type: "RUN_STARTED", threadId: entry.id, runId: input.runId });
    await delay(350);
    event({ type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
    event({ type: "TEXT_MESSAGE_CONTENT", messageId, delta: answer });
    event({ type: "TEXT_MESSAGE_END", messageId });
    if (!completedAction)
      event({
        type: "ACTIVITY_SNAPSHOT",
        messageId: "activity-" + messageId,
        ...activity,
      });
    event({ type: "RUN_FINISHED", threadId: entry.id, runId: input.runId });
    res.end();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(process.env.FIXTURE_PORT ?? 0), "127.0.0.1", resolve);
  });
  return {
    server,
    url: "http://127.0.0.1:" + server.address().port,
    runs,
    unavailable,
  };
}

if (require.main === module) startFixture().then(({ url }) => console.log(url));
module.exports = { startFixture };
