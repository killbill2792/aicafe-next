# Why the chat shows "Reconnecting", and the established way to fix it (Dec 15)

Findings only. Nothing in this document changes code. Every number comes from Vercel production observability for project `aicafe-next`, Dec 8–15, 2026, or from the code at `main`.

## In plain words

The chat window and Home learn what is new by repeatedly asking the server to fetch **everything** from OpenAI again:

- **Every 20 seconds**, any open tab re-reads the whole conversation list. For each conversation it isn't sure about, it also re-reads that conversation's items.
- **Every 2 minutes**, an open chat hangs up and re-reads its whole conversation.

Nothing has to change for this to happen.

Until Dec 11 there were few conversations, so this was cheap: the 20-second list read took about 1 second. On Dec 12 every routine run started getting its own new conversation (#105). The list read now takes about 10 seconds and reads OpenAI tens of thousands of times a day. That background load runs beside the chat's own 2-minute redial, on the same server, the same OpenAI account and the same small database pool. The redial gets slower than the 3-second banner limit, and "Reconnecting" appears, even in a new, small chat.

Raising the limit (#140 waits 10 s after a planned renewal) hides the banner. It doesn't remove the cause.

## What production shows

| Day (UTC) | Conversation-list read, median | slowest 5% | OpenAI item-list calls | Chat streams that ended early (shortest) |
| --- | --- | --- | --- | --- |
| Dec 8 | 0.6 s | 1.2 s | 197 | none (all 120 s) |
| Dec 9 | 1.5 s | 2.1 s | 457 | none |
| Dec 10 | 0.9 s | 1.4 s | 2,413 | none |
| Dec 11 | 1.7 s | 9.4 s | 6,214 | none |
| Dec 12 | **8.2 s** | 13.4 s | **21,210** | yes (90 s) |
| Dec 13 | **11.5 s** | **233.5 s** | 7,838 | yes (39 s) |
| Dec 14 | **10.0 s** | 24.6 s | **28,003** | yes (2 s) |
| Dec 15 (after #140) | **10.8 s** | 28.0 s | 1,521 (partial day) | none so far |

Notes:

- **List read:** `GET /api/managed-conversations` is the conversation-list read the app polls (`workspace-data.tsx`: `setInterval(load, 20_000)` while the tab is visible).
- **Item-list calls:** `GET /v1/agents/sessions/{id}/items`, counted from Vercel's outgoing-request metric.
- **Who makes the calls:**
  - On Dec 14, four "Ongoing work" sessions were each read 25 times every 10 minutes, the same in every window. That is once per 20-second poll.
  - Chat streams (`/events`) numbered only 94 that day, so the calls come from polling, not from open chats.
- **The per-call time didn't change:** OpenAI's own per-call time stayed flat, about 0.5 s per item page and 0.2 s per session read. The number of calls grew.
- **Early-ending streams:** from Dec 8 to 11, every chat stream ran its full 120 s. From Dec 12, some ended early, which is an interruption the client must recover from. Interrupted streams aren't logged today, so their cause can't be read from the logs.
- **Database timeouts:** "timeout exceeded when trying to connect" errors cluster on the per-minute lifecycle job, e.g. Dec 14, 14:41–14:57 UTC. That shows the same small connection pool under pressure.

## What changed, by PR

| When | PR | What it did | Effect |
| --- | --- | --- | --- |
| Dec 1 | #13 | The chat stream hangs up every 120 s (Vercel stops a function at 300 s) and the page redials. Each redial re-reads the session, **all** saved items (every page), turns, files and the MCP app list (`conversationHistory`). | Every open chat repeats a full read every 2 minutes. |
| Dec 1 | #18 | "Reconnecting" waits 3 s after a stream ends (it used to flash on every renewal). | The banner appears whenever a redial takes over 3 s. |
| ≤ Dec 9 | (in the Dec 9 import) | Home polls the whole conversation list every 20 s while visible. | Background reads scale with the number of conversations. |
| Dec 11 | #97 | An owner request stays open until answered, so the list read walks each conversation's items back to the owner's last message, up to 400 items. A work session has no owner message, so it is read in full. | Each conversation costs more per poll. |
| Dec 12 | #105 | A fresh work session for every routine run. | The number of conversations grows with every run, so the 20 s poll grows with it. List read median goes from about 1.7 s to 8–11 s. |
| Dec 13 | #120 | Each new session scans up to 40 earlier sessions for open questions. | More item reads at every chat start. |
| Dec 14 | #134, #136, #138, #139 | A one-hour cache for unchanged histories, plus parallel reads. | Faster individual reads, but the list read median is still about 10 s on Dec 15. |
| Dec 15 | #140 | Planned renewals wait 10 s before the banner. | Hides the banner for typical redials. The cause remains. |

## The established way (what OpenAI and others document)

- **OpenAI Agents API (sessions guide):**
  - "Use webhooks to respond to session state changes without keeping an event stream open."
  - "Streams do not replay missed events. After a disconnect, retrieve the session and its saved items to recover the work."
  - "List endpoints return one page at a time. Use SDK pagination helpers or the `after` cursor."
  - Supported webhooks: `agent.session.created`, `in_progress`, `action_required`, `idle`, `failed`.
  - Sources: <https://developers.openai.com/api/docs/guides/agents-api/sessions/webhooks.md>, <https://developers.openai.com/api/docs/guides/agents-api/sessions/events.md>, <https://developers.openai.com/api/docs/guides/agents-api/sessions.md>
- **OpenAI's own Slack bot sample:**
  - One session per Slack thread.
  - It opens `sessions.stream(session.id, input=…)` **for the turn it starts**, posts the answer when that stream ends, and keeps no stream open while idle.
  - Source: <https://developers.openai.com/cookbook/examples/agents_api/apps/slack_bot/readme>
- **OpenAI ChatKit:**
  - Opening a past thread loads its items once, paginated (`load_thread_items(..., after=None, limit=..., order="desc")`).
  - Streaming happens per user request (`async for event in stream_agent_response(...)`).
  - Sources: <https://openai.github.io/chatkit-python/guides/browse-past-threads/>, <https://openai.github.io/chatkit-js/>
- **Vercel AI SDK resumable streams:**
  - Only an **active** generation is resumed. On mount the page asks `GET /api/chat/[id]/stream`, and the server answers `204 No Content` when nothing is running.
  - Closing a tab doesn't cancel the generation.
  - Source: <https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams>
- **Vercel durations:**
  - With Fluid compute, Hobby allows 300 s. Pro defaults to 300 s, allows up to 800 s, and 1800 s in beta per function.
  - Source: <https://vercel.com/docs/functions/configuring-functions/duration>

Common to all of them: **show what you already have immediately, stream only while work is running, and learn about changes from a push (webhook), not by re-reading everything on a timer.**

## What this means for AI Cafe (proposed, not implemented)

1. **A chat opens instantly from what the page already has.** The page keeps each conversation it has shown. Reopening it shows that copy at once, then asks OpenAI only for items after the last one it knows: `order: "desc"` until a known item, or the `after` cursor. A quiet chat costs one small read, not a full re-read.
2. **Stream only while a turn runs.** The page opens the event stream when the owner sends a message, or when it learns a turn has started. It closes the stream when the session goes idle. With nothing running there is no stream, so there is no 2-minute renewal and no banner. Turns rarely run past 300 s. If one does, the redial catches up by cursor (point 1).
3. **Learn about changes by push, not by a 20-second poll.**
   - The app already receives OpenAI's signed session webhooks (`/api/managed-lifecycle/openai`) and already runs on Supabase.
   - On each webhook, publish "conversation X changed" to the owner's page through Supabase Realtime Broadcast, an existing Supabase capability with no new service.
   - The page re-reads only that conversation.
   - The conversation list is read when the app opens and when a push arrives, not every 20 s.
4. **Show "Reconnecting" only for a real failure:** a stream that dropped during a running turn and couldn't be resumed. Never for a planned close.
5. **Log interruptions:** when the server ends a stream for a failure (`aicafe.stream.interrupted`), log the reason. Today these leave no trace, which is why the early-ending streams above can't be explained from the logs.

Points 1–3 use only existing capabilities: OpenAI's items list cursor and session webhooks, Supabase Realtime, and the page's existing history cache. They remove the 20-second full re-reads and the 2-minute full re-reads, which is the load behind the banner. They also make chats appear at once when nothing has changed.

## Still unproven

- **Contention is inferred, not proven.** The link between background polling and slow redials comes from timing: both changed on Dec 12, on the same instance and pool. No trace links a specific slow redial to a specific poll, because redial time isn't logged.
- **Early endings are unexplained.** Why the few early-ending streams on Dec 12–14 ended can't be read from the logs (point 5).
- **No fix is measured yet.** Each point above needs its own PR and a production check.
