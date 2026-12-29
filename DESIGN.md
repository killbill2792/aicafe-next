# AI Cafe design system

AI Cafe is an autonomous business management team with a conversational interface. The owner talks to employees, answers the decisions they raise and steers ongoing work. The interface should feel like a polished native app: calm, premium and quiet until something needs the owner.

The approved visual reference is the AI Cafe prototype artifact (v6). Production reproduces it in `src/presentation`. Before you change or add any screen, compare it with that reference and with the screenshots produced by the owner journeys (see Verification).

## Principles

- **Conversation first.** Business capabilities appear inside conversations as text, charts, tables, decisions, drafts and documents. Do not add a dashboard, a page per feature or a card per data type.
- **One thing at a time.** Home shows decisions one at a time in a stack and folds finished work into one expandable line. Never answer "what happened?" with a long list.
- **Matte content, lit controls.** Text, charts and tables sit on matte surfaces with hairline edges. Only things the owner touches are glossy: the composer, primary buttons, decision cards, drafts and floating panels.
- **Pure canvas.** Light mode uses pure white and dark mode uses pure black, including the sidebar. Depth comes from elevation tokens, never from grey page backgrounds.
- **Identity through employees.** Each employee has an avatar mark and a colour. Their conversation, Send button, decision cards and profile use that colour (`--emp`).
- **The answer first, said by the employee.** An answer to the owner opens with the employee's face and a few words that settle the question, the main number beside them, and what is missing right under it. Each figure is its own small card, headings stand outside, long tables fold, and the next step is a marked line. Colleagues send each other plain messages, never this layout.
- **One decision card.** Every decision looks and answers the same in a conversation, on Home and in Work (`docs/owner-requests.md`). It reacts the moment it is tapped and leaves on its own.
- **Nothing moves by itself.** A face speaks once, for the newest answer, when the owner is looking at it. Home's light is drawn once. Nothing repeats while the app is idle.
- **Adaptive, never templated.** Employees choose how to answer. Render any structured component through the generative UI allowlist. Unknown components fall back to their readable text. Never hide valid output because no component exists.
- **Honest states.** Show loading skeletons, empty states with a next step, and recoverable errors in plain language. Never show controls that do nothing.
- **Confirmed or not, never guessed.** Workspace data carries its certainty: `confirmed`, `refreshing` (known to be superseded by the owner's change or by native activity, with a read due), `stale` (the latest read failed) or `unavailable` (never read). Say "nothing needs you", "no routines" or "no employees" only from confirmed, complete data. While refreshing, say you're checking; when stale or unavailable, show the last known state with a retry, or say it couldn't be loaded. A decision is an employee's `prompt_user` call and stays open exactly until the owner answers it in the rendered prompt, which returns as the call's native tool result; ordinary chat never settles it. The workspace stores only server snapshots; an open conversation renders its live stream and asks the workspace to re-read when the stream records a settled change. A paused employee's decisions stay visible without actions.

## Tokens

All colour, material and motion tokens are on `:root` in `src/presentation/design/system.css`. They are redefined for system dark mode (`prefers-color-scheme`) and for an explicit choice (`[data-theme]`). Components use tokens only.

Anything Assistant UI provides is used, not redrawn. Its registry components (tool and approval cards, tool groups, reasoning, the mention and slash popover, directive chips) live unmodified in `src/presentation/assistant-ui/`, styled by Tailwind utilities generated only from that folder. `src/presentation/design/index.css` sets the layer order (`theme, base, app, utilities`), maps the kit's colour names onto our tokens and skips Tailwind's preflight, so our own screens are unchanged. Give a surface the `aui-kit` class when it hosts kit components. Icons are Lucide (`icons.tsx` only names them), and overlays (Settings, Search, the employee menu, toasts) are Radix primitives styled by our classes, so focus, Escape and ARIA are not hand-written.

Rich content from employees is drawn by Assistant UI's generative UI vocabulary and styled by its official stylesheet, `src/presentation/design/generative-ui.css`, which is vendored unchanged (its header records the source and checksum). Don't edit it: take a newer registry entry. `generative-ui-tokens.css` maps our tokens onto the variable names that stylesheet reads, so it follows both themes, and holds the few adjustments we make through its documented hooks: attribute selectors and the `--aui-*` variables.

| Group | Tokens |
| --- | --- |
| Canvas and text | `--bg`, `--rail`, `--surface`, `--raised`, `--bubble`, `--fg`, `--fg-2`, `--fg-3`, `--line`, `--line-strong` |
| Material | `--fill`, `--fill-hover`, `--sel`, `--hl`, `--hl-soft`, `--edge`, `--ink-top`, `--ink-hl`, `--glass`, `--glass-strong`, `--scrim` |
| Elevation | `--elev-1` (resting), `--elev-2` (interactive), `--elev-3` (floating) |
| Status | `--good`, `--warn`, `--bad` with `-soft` fills. Status colours are never used for identity or chart series. |
| Accent | `--accent` for links, focus and the "thinking" status |
| Charts | `--series-a` to `--series-d` |
| Ambient | `--amb-warm`, `--amb-cool`, `--amb-rose`, `--mote`, `--mote-a` |
| Type | Inter (bundled, SIL OFL) via `--font`. Body 15–16 px, headings −0.02 em tracking, tabular numbers for figures. |

## Components

| Component | Where | Use |
| --- | --- | --- |
| `Mark` | `avatar.tsx` | Employee identity. Every kind shares one grammar: one silhouette, a two-mark face, gloss, shade and glint. States (thinking, working, needs you, done, paused) are driven by real activity, play a few times and stop, and are not shown as settings. Movement appears only at 44 px and above. |
| Avatar families | `avatar.tsx` | Bakery & café items start in their natural colour; Ceramics use glaze colours. Add a kind by drawing it on the 64-unit grid with `sil`, `det`, eye positions and a glint. |
| `EmployeeMark` | `ui.tsx` | `Mark` with the stored appearance and the owner's family preference. Use it everywhere an employee appears. |
| Composer | `thread.tsx`, `ui.tsx` | Assistant UI `ComposerPrimitive` in conversations; `HomeComposer` starts a conversation with a chosen employee. Both glow while work is running. |
| Messages | `thread.tsx` | Assistant UI `ThreadPrimitive` and `MessagePrimitive`. User messages use the employee colour. Employee text sits in grey bubbles. Reasoning and tool calls render in the registry `Reasoning` and `ToolGroup` cards, and a pending approval is a decision card. |
| Rich content and decisions | `rich.tsx` | Assistant UI's generative UI vocabulary (`@assistant-ui/generative-ui`), registered as the `present` and `prompt_user` tools, plus `Document`, which opens beside the conversation. What employees see is `src/application/generative-ui.ts`. |
| Verdict | `verdict.tsx` | The first line of an answer: face, sign, few words, main figure, and the catch. An extension of the vocabulary, with its schema in `generative-ui.ts`. |
| Source line | `thread.tsx`, `tool-labels.ts` | One small line under an answer with the services its employee really read for it, such as "Source: Toast". Plain text: no box, no link. An answer that read nothing has none. |
| Decision card | `decision-card.tsx`, `needs-you.tsx` | The one card for questions, plans, routines, emails, posts, computer requests and approvals; the stack on Home and the list in Work. |
| Shell | `workspace.tsx` | Sidebar, floating title pill, side panel, Settings, Search and toast. |
| Management lists | `work.tsx`, `team.tsx` | Linear-style grouped rows (`.lrow`) with status icons, grouped native rows (`.g-row`) on profiles. |

Prefer a composition of the vocabulary's components. To add one only when the vocabulary can't express it: add its description and zod schema to `src/application/generative-ui.ts` and its render under the same name in `ownerComponentLibrary` in `rich.tsx`, Assistant UI's documented way to extend the vocabulary.

## Layout and accessibility

- The reading column is 720 px. The sidebar is 272 px and becomes a drawer below 860 px. Side panels float on desktop and become full screen on phones.
- Touch targets are at least 44 px. Every icon-only button has a label. Focus is always visible.
- `prefers-reduced-motion` stops all motion, including avatar states and the ambient light.
- Nothing scrolls sideways. Tables scroll inside their own container.

## Verification

Run the owner journeys against the real application, disposable PostgreSQL and the Agents API emulator:

```sh
node dev/verification/kit.cjs playwright test --config dev/verification/owner-app.config.cjs
```

The run saves desktop and mobile screenshots in light and dark to `.next/owner-app-screenshots`. Compare them with the approved reference and correct discrepancies at their cause instead of accepting them.
