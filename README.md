# AI Cafe

The Next.js App Router serves an employee conversation workspace. Supabase Auth signs in existing accounts and refreshes their sessions. Assistant UI renders the conversation and connects to the intelligence block through its AG-UI runtime.

## Development

[Mandatory development architecture](DEVELOPMENT.md). Initialize the kit before implementation.

```sh
node dev/verification/kit.cjs start
node dev/verification/kit.cjs check
node dev/verification/kit.cjs context
```

See [Development Kit](dev/verification/README.md) and the [repository coding skill](.agents/skills/aicafe-development/SKILL.md). No global plugin configuration or production dependencies.

The same repository commands and portable skills work with ChatGPT, Codex, Claude Code, Cursor and human developers. Optional Codex environment and trusted hooks are adapters only. Connector-only agents use GitHub Actions evidence for the exact head. See [host workflows](dev/verification/HOSTS.md). Full bootstrap installs pinned local development tools; no production dependencies.

## Review the conversation design

[AI Cafe design system](DESIGN.md) documents the shared components and interaction patterns. Run `node dev/verification/kit.cjs playwright test --config dev/verification/conversation-playwright.config.cjs` after kit setup and `npm ci`. The browser check starts the real app with local fixtures, exercises desktop and mobile, and compares the rendered views with the proposed reference screens. The PR's Conversation browser checks workflow publishes PNGs for owner review.

## Run locally

Use Node.js 24 and run `npm ci`, then `npm run dev`. Run `npm test`, `npm run typecheck` and `npm run build` before opening a PR. The existing Vercel Git integration can build this root Next.js app using the same lockfile.

Set the following in local or Vercel Preview environment settings. Next.js needs the public values at build time.

| Setting                              | Purpose                                                                                                                                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NEXT_PUBLIC_SUPABASE_URL             | Existing cafe Supabase project URL                                                                                                                                                                    |
| NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY | Public key for that project. The existing NEXT_PUBLIC_SUPABASE_ANON_KEY name is also supported.                                                                                                       |
| CAFE_BUSINESS_ID                     | The authorized Seiyun Cafe business ID                                                                                                                                                                |
| INTELLIGENCE_ORIGIN                  | Trusted HTTPS origin implementing the conversation contract below. The application forwards the signed-in user's Supabase bearer token to this origin. Loopback HTTP is supported for local fixtures. |

## Intelligence integration contract

The browser uses the same-origin `/api/conversations` routes. Next.js verifies the current user with Supabase Auth and reads their membership under RLS on every request. The intelligence service receives the user bearer and server-selected `X-Business-Id`. It must verify both, scope all conversation and employee lookups to that principal and business, and reauthorize interactions at execution. Conversation IDs are opaque URL segments. Catalog order determines the default conversation.

| Upstream operation           | Response or behavior                                                                                                                                                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /conversations           | JSON object with a `conversations` array of `{id, title, employee: {id, name, role}}`. Return only accessible conversations, including independently initiated work.                                                                                                            |
| GET /conversations/{id}      | JSON object with `messages` in chronological AG-UI wire format, with stable IDs. This is the authoritative history on selection and reload.                                                                                                                                     |
| POST /conversations/{id}     | Accept the native AG-UI run input with matching threadId. Stream AG-UI events as text/event-stream. The service owns persistence, run identity, deduplication and session mapping. Disconnecting the client ends its stream subscription.                                       |
| Rich output and interactions | Send text, Markdown, images, source/file references or native AG-UI A2UI activity snapshots. Assistant UI converts A2UI surfaces into its present tool and sends UI actions back through forwardedProps.a2uiAction. Include readable content for novel provider-specific parts. |

Use HTTP 401 for an expired session, 403 for denied access, 404 for an unavailable conversation, and 5xx for service failures. Preserve application errors during an open stream as standard AG-UI error events. Reopening a conversation fetches fresh history, including new proactive messages. Presentation never starts an employee run on page load.

Design references used during development include Assistant UI's AG-UI and generative UI examples, UI/UX Pro Max at revision `968fb3156775cd86f2b2be8652fa25971b9ecacd`, and Apple's guidance on typography, accessible controls and text fields.
