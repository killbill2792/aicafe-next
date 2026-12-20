# Café computer plan: the Grok Bot model (Dec 20, 2026)

Status: proposed, for owner and Codex review before implementation. No code in this document is built yet.

## Why a new plan

The owner asked for a computer the employees use "like grokbot … handover me computer when needed to sign in … then i can do it and it can take control and work from there" (PR #151), one computer per café, sign in once and every employee reuses it, websites unrestricted, and room to use the desktop for more than Chrome later.

PR #158 so far gives the employee desktop-wide keyboard and mouse while it:

- keeps secrets the employee must not have on the same account: Screen Relay's session token, the owner's clipboard and typing;
- enforces "sends wait for the owner" inside Chrome, with Playwright request routes.

A rule inside one program cannot contain input that reaches the whole desktop. Every Codex finding on `aecdcd2`…`7336225` was another way around that one wall: a terminal, desktop shortcuts, the clipboard, a middle-click paste, `file://` pages that reach the token, a closed last tab. Patching each one leaves the wall weak. This plan replaces the wall.

## What Grok Bot does

Source caveat: no xAI documentation was found; these points come from third-party guides and reviews (listed at the end), which disagree on some details.

1. **One cloud computer, shared.** A virtual machine with its own screen, browser, files and terminal. It keeps running when the owner's device is off. Sources disagree on whether it is one per account (shared by all Bots) or one per Bot.
2. **Sign in once, reused by every Bot.** Browser sessions persist on the computer and are shared across Bots. The Bot never types or sees a password: it hands the computer to the person, who types it themselves.
3. **Hand-off for sign-ins.** When a Bot reaches a login or a code, it hands the computer to the person. A sign-in waits up to 20 minutes. For sites with a connector (Google, GitHub, QuickBooks) the hand-off offers the connector, and connecting ends the hand-off.
4. **Take over any time.** The person can watch live and take over at any point.
5. **Ask before what cannot be undone.** Sending, posting, buying and deleting need the person's approval (an Allow / Deny card for purchases). Organisation rules and network policy apply on top.

Muse (Meta's own safety write-up) and ChatGPT agent (OpenAI Help) follow the same shape: the agent's computer is the agent's, secrets stay out of its reach, the agent is paused and sees nothing while the person is in control, and consequential actions are confirmed by the person.

## The plan

Everything runs on the existing Vercel computer. Each point names the existing piece it reuses.

### 1. One computer per café, shared by its employees (exists)

The persistent Vercel Sandbox per café owner (`desktopName`, `persistent: true`, 30-day snapshot) stays. Employees share it one conversation at a time, as today (`holder`, five idle minutes). Work sessions (routines, ongoing work) use it too, so a sign-in made once is reused by every employee without asking. Unchanged.

### 2. The employee uses the whole computer (exists, widened)

The one `computer` tool (screenshot, open, click, double-click, type, key, scroll, close) keeps driving the desktop through Screen Relay's screenshot and input. The employee may use any program on the desktop. Phase 2 adds the terminal and files to the same computer (see Phases).

### 3. Two accounts on the computer, so secrets are out of the employee's reach (new, OS-native)

| Account | Runs | Can read |
|---|---|---|
| `ubuntu` (admin, sudo) | Screen Relay engine and the worker on port 8081 | Screen Relay's session token (its own file, mode 600) |
| `cafe` (no sudo) | The desktop session (X display, XFCE), Chrome with the café's sign-ins, and every program the employee opens | Its own home: Chrome profile, Downloads |

- The desktop is started as `cafe`. Screen Relay, running as `ubuntu`, attaches to that display with its documented `--display` mode and `XAUTHORITY`, instead of starting its own desktop. Screen Relay's docs: an attached session "starts no desktop" and leaves the display running.
- Nothing the employee can start runs as `ubuntu`, so no terminal, shortcut, file page or script can read the token or use sudo. This replaces the launcher lock-down, the key filter and the Chrome `file://` policy: those were patches for programs running as the token's owner.
- The worker's own token comes from the server's HMAC and is never written where `cafe` can read it (as today).

### 4. Hand-off and take-over (exists, tightened)

- One card, Take control / Decline, Screen Relay's live viewer through a one-connection control grant, watch grants revoked first. Unchanged.
- **The employee is paused and sees nothing while the owner is in control.** Today the worker refuses the employee's screenshots and input (the lease). Programs the employee left running on the desktop could still read the screen or keys through X. On Take control the worker (as `ubuntu`) therefore freezes (`SIGSTOP`) every process of the `cafe` account except the ones the owner needs, before the control grant is issued, and resumes them (`SIGCONT`) only after give-back. The owner needs Chrome and its own child processes, and the X server, session manager, window manager and settings daemon the worker started, identified by the process IDs the worker recorded, not by name. Anything else the employee left running (a terminal, a script, a program opened from a menu) is frozen, wherever it was started from: a program cannot make itself a child of Chrome, and a renamed process does not match a recorded ID. In phase 2 the employee's tools run under their own account, which makes this a single freeze of that account.
- **Give-back** closes the owner's control grant, empties the clipboard with Screen Relay's `setClipboard("")`, then lifts the pause. A failure keeps the employee paused and giving back again retries it (as today).
- **Sign-in waits up to 20 minutes** (Grok's figure): the control grant and the waiting card last 20 minutes.
- **Connector offered at sign-in.** When the page needing a sign-in belongs to a service the café can connect (Google Workspace today), the hand-off card also offers that connection; connecting ends the hand-off. Reuses the existing Google connection flow.

### 5. Ask before what cannot be undone (reuses the existing approval card)

Before sending, posting, buying or deleting, the employee asks the owner through the hand-off card with the exact action ("Submit the order on supplier.example for $212.40?"), Allow / Decline. Allow lets the employee do it; Decline tells it not to.

The Chrome request routes that hold every send are removed. This is the honest trade-off, the same as Grok, Muse and ChatGPT: a send is stopped by the employee asking, not by a hard block. A hard block needs a gatekeeper that inspects each request; Vercel's firewall sees only which site a connection goes to (see 6), and a guard inside Chrome is reachable by the employee's own input.

Decision for the owner and Codex: keep the Chrome hold as a best-effort net for the browser path (it catches a form submitted in Chrome, not a send from another program), or remove it as Grok does. This plan removes it, because the net is the in-reach guard that caused the findings above.

### 6. Network rules outside the computer (Vercel-native)

Vercel Sandbox's firewall runs on the host, "where code inside the sandbox cannot modify or disable it". The computer's policy stays open web (`allow-all`), as the owner asked. The firewall is where a site deny list or a per-café allow list goes if one is wanted later, and where API keys are added to requests (header injection) so that a key "never enters" the computer. No API key is placed on the computer.

### 7. What is removed

- Chrome request routes and WebSocket routes that hold sends, `ownerSends`, and the held-send report.
- The launcher lock-down (`unlockDesktop` / `lockDesktop` / `desktopLaunchers`), the key filter (`allowedKey`), and the middle-click refusal.
- The unpushed Chrome policy patch (local files, DevTools, file pickers): not needed once nothing the employee runs can read the token.

## Phases

1. **Computer and take-over** (this PR): two accounts with Screen Relay attached to the `cafe` display; pause-and-resume around take-over; clipboard clearing; 20-minute sign-in; connector offer; approval before consequential actions; removals in 7. Downloads go to `cafe`'s Downloads and uploads pick from there, through Chrome's own dialogs.
2. **Terminal and files on the same computer** (next PR): the employee's terminal and file work run on the café computer under a third account, `tools` (no sudo, no access to `cafe`'s Chrome profile), sharing a Downloads folder with `cafe`. These are the processes paused during take-over. When it matches what `run_hosted_task` does today (code, file generation, files kept between tasks), `run_hosted_task` is retired so there is one platform.

## Verification plan

On a real Vercel computer, not only fakes:

- As `cafe`, and as `tools` in phase 2: reading Screen Relay's token file and `sudo -n true` both fail; a terminal opened by the employee runs as `cafe`/`tools`.
- During take-over, an employee-started process that captures the screen is stopped (no frames written) and resumes after give-back.
- After give-back the clipboard is empty.
- A sign-in made by the owner in one conversation is used by another employee's work session without asking.
- The approval card appears before a submit, Decline leaves the form unsent, Allow sends it.
- Screen Relay's live viewer, the 20-minute wait and the connector offer in the real app.

## Open questions

1. Grok sources disagree: one computer per café (this plan, as today) or one per employee. One per café matches "sign in once for all employees".
2. Keep or remove the Chrome hold as a best-effort net (section 5).
3. Whether Screen Relay's `setClipboard("")` also clears X's primary selection; if not, the employee's middle-click paste needs the same clearing (verify on a real computer).

## Sources

- Grok Bot (third-party): [ngram, Muse vs Grok Bot](https://www.ngram.com/blog/anatomy-of-a-modern-ai-agent), [INLEVEL9, One computer per agent](https://inlevel9.com/en/issues/agent-computers-and-keys), [Grok Bot computer use guide](https://aiprofitboardroom.com/blog/grok-bot-computer-use/), [Grok Bot browser guide](https://aiprofitboardroom.com/blog/grok-bot-browser/), [VKTR, xAI launches Grok Bot](https://www.vktr.com/collaboration-productivity/xai-launches-grok-bot-ai-agents-in-beta/).
- Muse (official): [How we built safety into Muse](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse).
- ChatGPT agent (official): [OpenAI Help](https://help.openai.com/en/articles/11752874-chatgpt-agent).
- Vercel (official): [A sandbox without a network boundary is only half a sandbox](https://vercel.com/blog/a-sandbox-without-a-network-boundary-is-only-half-a-sandbox), [credential injection](https://vercel.com/changelog/safely-inject-credentials-in-http-headers-with-vercel-sandbox), [egress filtering](https://vercel.com/changelog/advanced-egress-firewall-filtering-for-vercel-sandbox).
- Screen Relay (official): `docs/content/docs/linux.mdx` (attached `--display` sessions), `remote-access.mdx` (tokens and grants), `configuration.mdx` (`desktop: none` or a command), in [vercel-labs/screen-relay](https://github.com/vercel-labs/screen-relay).
- OpenAI computer use (official): [guide](https://developers.openai.com/api/docs/guides/tools-computer-use).
