# Café computer, part 2: terminal, files and a visible run record; retire the OpenAI hosted workspace (plan, Dec 22, 2026)

Status: plan and findings only, written by Claude after a live production investigation on Dec 22. No code changes in this PR. Another agent implements; Claude then verifies on production. Depends on part 1 (one Computer side panel), linked below. This is phase 2 of `docs/cafe-computer-plan.md`.

## Business outcome

**Owner request, in plain words.** Only the Vercel café computer is used. Everything the OpenAI hosted computer did must work there: running code, working with files (including files attached in chat), and the Terminal and Files views in the side panel. The owner also wants to **see the code when an employee calculates**, so a figure can be checked. This matters for PR #152 (café evidence): a saved figure should show how it was computed. Owner decisions already given: storing chat attachments on the café computer's disk (30-day snapshot retention) is acceptable; OpenAI's `run_hosted_task` and hosted computer are to be removed.

**Earlier decisions this exposes.** PR #156 removed OpenAI's hosted browser but kept `run_hosted_task` "for code and files". PR #158 recorded this plan as phase 2. PR #152 records calculations as a fixed "sum of labelled quantities" that the app re-adds (`workforce.ts` ~5350); any other calculation leaves no checkable trail, and #152's own failed Maya replay says "the retained evidence does not identify why the result diverged".

**Rules for the implementer (owner's standing rules).**
1. Investigate, then implement. Fix root causes, not the symptom a review comment names.
2. Use the existing native path. Reuse the existing business MCP server (where the `computer` tool already lives), the existing `TerminalBlock` and `ToolTimeline`, the Computer panel's Terminal and Files tabs, the existing artifact path and the existing evidence fields. Do not create a parallel path. When a path is replaced, delete the old one in the same change.
3. No instructions added to employee prompts. Tool descriptions state facts only.
4. UI is native assistant-ui.
5. Independent review means a Codex review of the exact head (`@codex review <sha>`). No self-approval. Merge only through the protected merge.
6. Paid infrastructure, secrets, production deploys and destructive migrations need the owner's explicit approval.
7. Tests must not send real outbound messages or answer real owner decisions.
8. Public repository: no credentials, account emails or customer data in code, docs, logs or PR text.

## Findings (observed on production, Dec 22)

**F1. Today the code is shown only in the side panel, and only while the task runs.** I asked Maya to compute "the sum of the squares of 1 to 50 times 37" with code in the hosted workspace. The Computer panel's Terminal tab showed the exact command (`/bin/bash -lc "python3 -c 's = sum(i*i for i in range(1, 51)); print(s); print(s * 37)'"`), `exit 0`, and the output (`42925 1588225`). The chat showed only a collapsed "1 tool call". The code appeared in Maya's answer only because the request asked her to show it.

**F2. How it works today.** In a normal conversation (`environment: none`) the employee has a deferred `run_hosted_task` function (`workforce.ts:231-236`, handled `~1430-1560`). Each call starts a separate hosted child session (`hostedParent`, metadata `aicafe_hosted_parent`) in an `openai_hosted` environment (`managed-agents.ts:457-476`). That child holds the `command_execution` items (`conversations.ts:135-138`, command/cwd/output exposed only for hosted sessions). The parent thread shows the child's view only while its `run_hosted_task` call is active (`thread.tsx:~183`). Sessions created with attachments (`files`) or hosted work threads get an `openai_hosted` environment directly (`workforce.ts:2978-2983`).

**F3. What the OpenAI computer provides that the Vercel computer does not yet.**
- A terminal (the `command_execution` items), in the panel's Terminal tab.
- Files: attachments mounted at `/workspace`; list, upload and artifact publishing through `computerStatus`, `listComputerFiles`, `uploadComputerFile` (`conversations.ts`, `managed-conversation-adapter.ts`, `workforce.ts`), shown in the panel's "Workspace files".
- The employee's `computer` tool on the café computer has no shell and no file operations (screenshot, open, click, type, key, scroll, close only).

**F4. The café computer can host this.** `browser.mjs` already runs `python3` on it (`browser.mjs:165`), the network policy is allow-all, the plan's account model has a third account `tools` (no sudo, no access to `cafe`'s Chrome profile, shares a Downloads folder with `cafe`; `docs/cafe-computer-plan.md` phase 2), and Vercel's sandbox exposes command and file operations. Python libraries on the image are unchecked.

**F5. A shell tool call is already a saved, visible record.** Every business-MCP call is stored by OpenAI as an `mcp_call` item with its arguments and output, and the app already converts these into chat tool parts (`conversations.ts` ~98-132). A shell tool on the café MCP server would therefore keep the command, output, exit code and duration with the conversation, with no child session.

**F6. What #152 stores for a saved figure.** `evidence.calculation = { operation: "sum", inputs: [{ labels, quantity }] }`, re-added by the app (`workforce.ts` ~5350-5361, `workforce-store.ts:75`). It links a figure to source reads, not to code.

**F7. Footprint to remove.** References to the hosted path (files, excluding tests): `conversations.ts` (14), `hosted-computer.tsx` (13), `managed-conversation-adapter.ts` (9), `workforce.ts` (5, plus `hostedParent`/`nativeHostedTasks` ~13), `managed-agents.ts` (3), `workspace.tsx`, `conversation-contract.ts`, `tool-labels.ts`, `thread.tsx`, `rich.tsx`; verification fixtures `dev/verification/app-fixture*.cjs`, `outcome-production.cjs`, `architecture-decisions.json`; docs `cafe-computer-plan.md`, `native-vercel-desktop-pilot.md`, `native-conversation-ui-parity-dec6.md`, `issue-21-token-usage-findings-dec8.md`; and the matching tests.

## Change and ownership

Owning blocks: integration (café computer worker and MCP tool), application (sessions, attachments, artifacts), presentation (panel tabs, tool rendering). Smallest native implementation: one more tool and one more file path on the existing café computer and MCP server, existing panel tabs, existing artifact path. No new service, dependency or provider.

**To do (each item: reuse X, delete Y).**
1. **Shell tool.** Add one tool to the café MCP server beside `computer` (same `desktop.agent` path, `vercel-desktop.ts`): command, optional folder and time limit; returns output, exit code and duration. Runs as the `tools` account, never `cafe` or `ubuntu`. Tool description states facts only. Apply the take-over pause to its processes (plan: employee processes are paused while the owner is in control).
2. **Output limits.** Return a bounded amount of output; send the rest to a file in the workspace and say so in the result. Record the chosen limit and why.
3. **Render shell calls.** Convert shell `mcp_call` items to the existing terminal shape (command, cwd, output, exit code) so the chat's tool group and the panel's Terminal tab show them with `TerminalBlock`, collapsed by default, copyable. They must remain visible after the task ends (not only while active).
4. **Files on the café computer.** Workspace folder on the `tools` account: list, upload, download and publish-as-artifact, using Vercel's sandbox file operations and the existing artifact path. The panel's Files tab reads this. Replace `computerStatus`/`listComputerFiles`/`uploadComputerFile` implementations; keep their callers.
5. **Chat attachments.** Write them to the workspace's uploads folder instead of mounting them in an OpenAI environment. Owner-accepted: stored on the café computer disk and snapshot (30-day retention). Say so where attachments are described.
6. **Remove OpenAI hosted.** Delete `run_hosted_task` and its handling, the `openai_hosted` environment creation (sessions use `none`), hosted child sessions and `hostedParent`/`aicafe_hosted_parent`, `nativeHostedTasks`, `command_execution` and `computer_use_call` conversion and rendering for the old path, the "OpenAI hosted computer" panel text and file APIs, and their tests, fixtures and docs (F7). Handle existing conversations that still contain these items: they must still open and display (read-only) without errors.
7. **Run record on a saved figure.** Let the existing evidence carry an optional reference to the shell call (turn and call IDs) so "how was this computed?" opens the exact run. Reuse the existing `evidence` field and the existing exact-revision lookup; no new table. Scope for the owner to confirm before implementing, since it adds a field to saved facts.
8. **Python libraries.** Check what the image has; if a library is missing, an install at run time is allowed by the open network. Record what is and isn't available. No new infrastructure.
9. **Docs and decision record.** Update `docs/cafe-computer-plan.md` phase 2 as done, `native-vercel-desktop-pilot.md`, and the architecture decision entry.

**Risks to record.**
- Employees may still calculate "in their head"; with no prompt edits, code appears only when they choose the shell. Tool description facts only; measure it, do not force it.
- Commands and outputs can contain sensitive data; they are visible to the owner and stored in OpenAI history as before.
- Running code beside saved sign-ins: the `tools` account must be unable to read the `cafe` Chrome profile or the relay token (test it; do not assume).

**Not in this PR:** the panel's live desktop, expand, turn-off progress and the handover fixes (part 1).

## Fresh upstream evidence (material capabilities)

- OpenAI Agents API: hosted shell items (`command_execution`) are returned only for hosted environments; MCP tool calls are returned with arguments and output. Re-verify the installed SDK version at implementation.
- Vercel Sandbox: command and file operations, persistent snapshots (30-day retention as configured). Re-verify against the installed SDK.

## Verification evidence

**Observed (production, Dec 22):** F1 with the Maya run above; the hosted computer icon and panel remained available in that conversation after the task.

**Verification Claude will run on production after implementation:**
1. The same calculation as F1 on the café computer: the command and output appear in the chat tool group and the panel Terminal tab, remain after the task ends, and match the answer.
2. A file attached in chat (a small test CSV) is readable by the employee; an output file is published as an artifact and downloads.
3. Files tab lists, uploads and downloads on the café computer.
4. `tools` account isolation: reading the `cafe` Chrome profile and the relay token fails; `sudo -n true` fails.
5. During owner take-over, a running command is paused and resumes after give-back.
6. An older conversation that contains hosted items still opens.
7. A saved figure with a run reference (if item 7 is approved) opens its run.
8. Vercel runtime logs: no new errors; deployment READY. No remaining reference to the OpenAI hosted path in running code.
No real sends, posts or owner decisions are used.

## Independent review

Request `@codex review <sha>` on the exact head. Ask Codex to assess: no leftover hosted path, `tools` account isolation, data retention of attachments, backward display of old hosted items, and that no prompt text was added.

## Mandatory merge readiness
- [ ] Every item implemented and linked to verification evidence; no silent deferrals (item 7 only with the owner's confirmation).
- [ ] Unit, integration and browser suites pass on the exact head.
- [ ] Codex review clean on the exact head; threads resolved only with the owner's permission.
- [ ] Superseded paths deleted (F7) and nothing duplicates the café MCP server's tools.
- [ ] Production verification above passed after deploy.

## Material architecture decisions
Run `node dev/verification/kit.cjs architecture-audit --inventory`; update the existing decision `live-desktop-takeover-20261219` or add a decision for the shell and files capability and the removal of the hosted path, with the native alternatives considered (the OpenAI hosted environment being retired by owner decision).

