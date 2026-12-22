# Café computer, part 1: one Computer side panel, and the owner-control fixes (plan, Dec 22, 2026)

Status: plan and findings only, written by Claude after a live production investigation on Dec 21–22. No code changes in this PR. Another agent implements; Claude then verifies on production. Part 2 (terminal, files, retiring the OpenAI hosted workspace) is a separate plan: see the linked PR.

## Business outcome

**Owner request, in plain words.** The owner wants the café computer to work the way Grok Bot and ChatGPT's computer do: a desktop icon in the chat that opens the computer in the side panel, a full-screen expand that actually fills the screen, a "Turn off computer" that responds, and a sign-in handover that the owner can always take (including in "Ongoing work" threads). The owner also wants one native path: the side panel that already exists, not a second inline viewer.

**Earlier decisions this exposes.** PR #156 removed OpenAI's hosted browser and made the Vercel café computer the only computer. PR #158 built the live Screen Relay desktop, but in the chat thread, beside the existing Computer panel that still reads the OpenAI hosted computer. The result is two paths for one capability.

**Rules for the implementer (owner's standing rules).**
1. Investigate, then implement. Fix root causes, not the symptom a review comment names. Do not discover and patch one case at a time.
2. Use the existing native path. Where a path already exists (the Computer side panel, its Expand button, `TerminalBlock`, `ToolTimeline`, the existing approval/handoff requests), connect to it. Do not create a parallel path. When something replaces an older path, delete the older path in the same change.
3. No instructions added to employee prompts or tool descriptions. Tool descriptions state facts only.
4. UI is native assistant-ui. No custom viewer chrome beyond what the existing panel provides.
5. Independent review means a Codex review of the exact head (`@codex review <sha>`). No self-approval. Merge only through the protected merge.
6. Anything that adds paid infrastructure, stores secrets, or deploys to production needs the owner's explicit approval.
7. Tests must not send real outbound messages or answer real owner decisions.
8. This repository is public: no credentials, no account emails, no customer data in code, docs, logs or PR text.

## Findings (all observed on production, `c2fc21b` and later)

**F1. Two paths for one computer.**
- The header icon (`thread.tsx:190`) and the Computer panel (`workspace.tsx:405-417`, `hosted-computer.tsx`) read the OpenAI hosted computer: Screen tab = read-only OpenAI screenshot, Terminal tab = hosted commands, "Workspace files", "OpenAI hosted computer · status".
- The live Vercel desktop is rendered inline in the chat by `BrowserControl` (`live-browser.tsx`).
- The icon only shows when the session has an OpenAI hosted environment (`workspace.tsx:325`: `computerView = selectedView?.history.environment ? …`). In a normal conversation created with no hosted environment there is no icon at all (observed in a fresh Alex chat: `Open computer` button count 0).

**F2. Expand never reaches full screen.** The inline card's Larger button applies `.live-browser.large { position: fixed; inset: 12px }` (`system.css:762-764`). assistant-ui's thread root has `container-type: inline-size`, which makes the thread (not the window) the containing block for fixed elements. Measured in a 1280×950 window: the card became 664×105 px at (444,177); the desktop iframe was not visible at all, and the composer overlapped it. The panel's own Expand (`panel.expanded` → `computer-expanded`) sits outside the thread and does not have this problem.

**F3. Turn off computer takes ~30 s with no feedback.** Measured: the `stop` request took 32,114 ms; in the same run `take` took 30,254 ms. The button is `disabled={busy}` and nothing else changes, so the owner keeps clicking. The worker's `closeChrome` (`browser.mjs`, `CHROME_CLOSE_WAIT = 30_000`) sends SIGTERM and waits up to 30 s for Chrome to exit before it force-kills. In this run Chrome did not exit when asked. Earlier runs the same day took about 4 s. The reason Chrome did not exit is not diagnosed.

**F4. "Ongoing work" threads have no handover.** `ownerHandoff: presentation?.kind === "conversation"` (`workforce.ts:5568`) and `desktopEnabled` require `metadata.kind === "conversation"`. In Luna's "Ongoing work" thread the owner asked "open desktop and sign into starbucks". Luna took 21 computer steps, never asked for help, and ended with "the browser is ready for you to take over" while the thread's snapshot said `environment: { type: "openai_hosted", desktop: false }`. The owner had no card, no live view and no Take control. The words were not true.

**F5. Shared screenshots often arrive as "The browser screenshot is unavailable."** In the same thread 10 screenshots were shared (`share: true`): 4 arrived (≈44 KB base64 each, small loading screens) and 6 completed without an image. The conversion (`conversations.ts` ~113-121) shows a screenshot only if the `mcp_call` output has a PNG image part with valid base64. The same message appeared in the first production test on Dec 21 and was missed. Cause not confirmed; the large-image hypothesis is untested.

**F6. The send hold breaks real sign-in pages.** The Starbucks sign-in page repeatedly tried to send a request to a third-party host (`prod.accdab.net`, apparently fraud or bot telemetry). The tool result said "The page tried to send data to … It was not sent." five times, and the login form stayed on its loading screen. That the hold is the cause is likely but not proven (Starbucks may also block data-centre computers). The hold is Chrome's safety net from `docs/cafe-computer-plan.md`; it holds every outgoing POST, including a page's own loading requests.

**F7. First start flashes an error.** The first `view` request after the computer was off returned 503 twice (16:32:22 and :26 on Dec 21, log category "service failure"), and the card said "Not connected. The connection to the café computer was lost." for about 12 s before recovering on its own.

**F8. Already fixed, do not redo.** A closed owner tab left the computer locked ("You're in control on another screen"). PR #162 (merged Dec 21) gives control back about 30 s after the tab stops checking in.

**What works and must be preserved.** Request card → Take control (≈4 s) → live desktop, input reaches the page (desktop and phone-size window) → employee blocked while owner has control → Give back → employee continues. Sends are asked about first. One persistent computer per café.

## Change and ownership

Owning block: presentation (side panel and card), integration (café computer worker and tool), application (session kinds). Smallest native implementation: reuse the existing Computer panel, its Expand, header icon and the existing handoff/approval request. No new service, dependency, endpoint or database change is expected.

**To do (each item: reuse X, delete Y).**
1. **Live desktop in the existing Computer panel.** Render `BrowserControl` in the Screen tab for the café computer. Keep in the chat only the one-line handoff request (Take control / Allow sending / Decline, one prompt per request) that opens the panel. Reuse: `HostedComputerWorkspace` tabs, `panel.expanded`. Delete: the inline live viewer, the `Larger`/`Smaller` button, `.live-browser.large` CSS, the `Check a source in the shared browser` duplicate entry points if the icon replaces them.
2. **Header icon whenever the café computer is available to the owner in a thread** (conversation or work), not only when an OpenAI environment exists. Change the `computerView` condition (`workspace.tsx:325`) and `thread.tsx:190`; remove the dependence on `history.environment` for the café computer.
3. **Expand** = the panel's Expand. Verify it fills the window at desktop and phone sizes (screenshots).
4. **Progress for take, give back, reopen and turn off.** Native pending state (button label and spinner, e.g. "Turning off…"). Server deadline stays 60 s.
5. **Chrome close wait.** Reproduce on a disposable café computer why Chrome did not exit on SIGTERM; fix the cause. Shortening the timer without the cause risks losing the owner's sign-ins, because the close writes the profile (`bringHome` copies the owner's cookies).
6. **Handover in "Ongoing work" threads.** Remove the `kind === "conversation"` limits on `ownerHandoff` and `desktopEnabled` for the café computer, using the existing approval path (`workforce.ts:261` `desktop:<call_id>`) so an unattended routine surfaces the request in Work. The employee's final text must not claim a handover that does not exist.
7. **Shared screenshots.** Find where the image is lost (provider output size vs. our parser; capture one raw `mcp_call` item for a failing screenshot). Fix at the cause (image format or size, or parser), not by retrying.
8. **Page-load requests vs. sends.** Decide, with evidence, which requests the hold covers so a sign-in page's own loading requests pass while a send the employee caused is still held and still shown on the card. Record the decision and the trade-off (the Grok model asks the employee first; the hold is only a safety net).
9. **First-start state.** Return a typed "starting" state instead of a 503; the card says "Starting the café computer…".
10. **Docs and decision record.** Update `docs/cafe-computer-plan.md`, `docs/native-vercel-desktop-pilot.md` and the architecture decision entry; remove statements about the inline viewer.

**Not in this PR:** terminal, files, shell tool, removing `run_hosted_task` or the OpenAI hosted environment (part 2).

## Fresh upstream evidence (material capabilities)

- Screen Relay 0.2.0 (pinned image digest in `vercel-desktop.ts`): grants are the only way to view or control without the master token; checked Dec 21. Unchanged by this plan.
- assistant-ui: the thread root's `container-type: inline-size` is the cause of F2. Verify the installed version's behavior before choosing the fix.

## Verification evidence

**Observed (production, Dec 21–22):** F1–F7 above, with the measurements stated there. Local test results were not part of this investigation.

**Verification Claude will run on production after implementation (real triggered situations, not fixtures):**
1. Fresh conversation with no OpenAI environment: header icon present; opens the panel; Screen tab shows the live desktop; Take control works; typing reaches the page; Give back; employee continues.
2. Expand fills the window at 1280×950 and at a phone size; screenshots recorded.
3. Turn off computer: button shows progress immediately; measure total time; sign-in kept after restart (sign in with a disposable test login on a public practice site only).
4. "Ongoing work" thread: ask the employee to open a site and sign in; the owner gets the handover card and can take control.
5. A page that loads telemetry on sign-in (a public site with a bot check): the form loads; a real form submit is still held and asked about.
6. Several large-page screenshots shared in one task: all arrive in the chat.
7. First start after the computer is off: card says "Starting…", no "connection lost" flash.
8. Vercel runtime logs for the window: no new errors; deployment READY.
Real sign-ins, sends and posts are never used; the owner's credentials are used only through environment variables on the command line and never written down.

## Independent review

Request `@codex review <sha>` on the exact head. Ask Codex to assess specifically: the single-path outcome (no leftover inline viewer or `large` code), authorization of the handoff in work threads, and that the send hold still protects real sends. No self-approval.

## Mandatory merge readiness
- [ ] Every item above implemented and linked to verification evidence; no silent deferrals.
- [ ] Unit, integration and browser suites pass on the exact head; UI changes have Playwright screenshots at desktop and phone size.
- [ ] Codex review clean on the exact head; threads resolved only with the owner's permission.
- [ ] Superseded paths deleted (inline viewer, `large` CSS, duplicate entry points).
- [ ] Production verification above passed after deploy.

## Material architecture decisions
Run `node dev/verification/kit.cjs architecture-audit --inventory` and update the existing decision `live-desktop-takeover-20261219`; any new fingerprint must be committed with the change.

