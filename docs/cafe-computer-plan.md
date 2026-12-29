# Café computer plan: the Grok Bot model (Dec 20, 2026)

Status: approved by the owner on Dec 20, 2026; implementation started in PR #158. Revised after Codex's reviews of `eb6320c` (clean screen for take-over), `84ad60c` (DevTools policy only on the owner's unautomated Chrome) and `363378f` (the Chrome send hold is a safety net, not the guarantee; code a site leaves behind is wiped at give-back).

## Why a new plan

The owner asked for a computer the employees use "like grokbot … handover me computer when needed to sign in … then i can do it and it can take control and work from there" (PR #151), one computer per café, sign in once and every employee reuses it, websites unrestricted, and room to use the desktop for more than Chrome later.

PR #158 so far gives the employee desktop-wide keyboard and mouse while it:

- keeps secrets the employee must not have on the same account: Screen Relay's session token, the owner's clipboard and typing;
- enforces "sends wait for the owner" inside Chrome, with Playwright request routes.

A rule inside one program cannot contain input that reaches the whole desktop. Every Codex finding on `aecdcd2`…`7336225` was another way around that one wall: a terminal, desktop shortcuts, the clipboard, a middle-click paste, `file://` pages that reach the token, a closed last tab. Patching each one leaves the wall weak. This plan replaces the wall.

## What Grok Bot does

Corrected on Dec 29, 2026 from Grok's own documentation ([Vault](https://docs.grok.com/grok-bot/vault.md), [Computer and apps](https://docs.grok.com/grok-bot/computer-and-apps.md)). The first version of this section was written from third-party guides. It said that a person always types a password on the computer itself, and it left out the vault and the sign-in form.

1. **One cloud computer, shared.** All of a person's Bots use the same computer, so cookies, sign-ins and files are shared. Each Bot has its own screen. It keeps running when the person's device is off.
2. **Sign in once, reused by every Bot.** Browser sessions persist. When a site asks again, the Bot tries the login saved in the **vault** first, then a connected password manager, and then asks the person.
3. **A sign-in form on a card.** It names the site, and what the person types is filled into the page without the Bot reading it. A choice on the form saves the login to the vault. Saved passwords stay hidden, belong to one website each, and can be changed or removed only by the person, in Settings.
4. **Hand-off for what a form cannot do.** Single sign-on, passkeys, checks for people and bank approvals hand the computer to the person, who does that one step and says to continue. For sites with a connector, connecting is preferred.
5. **Take over any time.** The person can watch live and take over at any point.
6. **Ask before what cannot be undone.** Sending, posting, buying and deleting need the person's approval (an Allow / Deny card for purchases). Organisation rules and network policy apply on top.

Muse (Meta's own safety write-up) and ChatGPT agent (OpenAI Help) follow the same shape: the agent's computer is the agent's, secrets stay out of its reach, the agent is paused and sees nothing while the person is in control, and consequential actions are confirmed by the person.

## The plan

Everything runs on the existing Vercel computer. Each point names the existing piece it reuses.

### 1. One computer per café, shared by its employees (exists)

The persistent Vercel Sandbox per café owner (`desktopName`, `persistent: true`, one saved copy of the disk kept 30 days) stays. Employees share it one conversation at a time, as today (`holder`, five idle minutes). Work sessions (routines, ongoing work) use it too, so a sign-in made once is reused by every employee without asking. Unchanged.

### 2. The employee uses the whole computer (exists, widened)

The one `computer` tool (screenshot, open, click, double-click, type, key, scroll, close) keeps driving the desktop through Screen Relay's screenshot and input. The employee may use any program on the desktop. Phase 2 adds the terminal and files to the same computer (see Phases).

### 3. Two accounts on the computer, so secrets are out of the employee's reach (new, OS-native)

| Account | Runs | Can read |
|---|---|---|
| `ubuntu` (admin, sudo) | Screen Relay engine and the worker on port 8081 | Screen Relay's session token (its own file, mode 600) |
| `cafe` (no sudo) | The employee's desktop (X display `:1`, XFCE), the employee's Chrome, and every program the employee opens | Its own home; the Chrome profile while the employee holds the computer |
| `cafeowner` (no sudo, no login shell) | Only the owner's Chrome during a take-over, on display `:2` | Its own new profile for that take-over |

- The employee's Chrome profile lives at `/srv/aicafe/profile` (mode 700, always `cafe`'s) under a root-owned `/srv/aicafe` (mode 711). The owner's Chrome gets a **new profile for each take-over**, `/srv/aicafe/owner` (mode 700, `cafeowner`'s), into which only the employee profile's `Cookies` file is copied, and from which only `Cookies` is copied back at give-back before it is deleted (revised after Codex review of `610a5f3`: the employee can write any executable state into its own profile — service workers, startup pages, settings — so the owner's browser takes none of it). The copies run as root while every `cafe` process is stopped, read only a plain file at exactly that path and write into a real folder, so a link the employee planted cannot point root at another file.

- The desktop is started as `cafe`. Screen Relay, running as `ubuntu`, attaches to that display with its documented `--display` mode and `XAUTHORITY`, instead of starting its own desktop. Screen Relay's docs: an attached session "starts no desktop" and leaves the display running.
- Nothing the employee can start runs as `ubuntu`, so no terminal, shortcut, file page or script can read the token or use sudo. This replaces the launcher lock-down, the key filter and the Chrome `file://` policy: those were patches for programs running as the token's owner.
- The worker's own token comes from the server's HMAC and is never written where `cafe` can read it (as today).

### 4. Hand-off and take-over on a clean screen (revised after Codex review of `eb6320c`)

Codex showed that freezing processes cannot make a shared screen private: a script the employee planted in Chrome (DevTools can monitor keyboard events) keeps running in the Chrome the owner types into; an X RECORD client keeps recording inside the X server even while its process is stopped; and highlighting text fills X's PRIMARY selection, which Screen Relay's clipboard call does not clear. One root cause: the owner would type on a screen and in a browser the employee has had full control of. Grok's own answer is a form on a card, or a hand-off. This plan gives the owner a clean screen each time:

1. **Take control** (the owner's choice on the card):
   - The worker closes the employee's Chrome completely (every Chrome process of the `cafe` account ends), so anything the employee did inside it is gone, and pauses the rest of the employee's processes.
   - It starts a fresh X display (`:2`) for the owner. Its authority cookie is given only to `cafeowner`, so no `cafe` program can connect to it to record, capture or read selections.
   - It opens a fresh Chrome on that display with the same profile, at the page the employee was on, so the café's existing sign-ins are there. That Chrome runs as `cafeowner` on its own new profile seeded with the café's sign-in cookies; at give-back the owner's cookies, including the new sign-in, are copied back to the employee's profile. Every `cafe` process stays paused (checked: each is stopped or gone) for the whole take-over, and the display and its cookies are destroyed at give-back. The two Chromes differ in one way, because Chromium's `DeveloperToolsAvailability: 2` also refuses direct Chrome DevTools Protocol access, including Playwright's `--remote-debugging-pipe` (Codex, citing Chromium's policy definition):
     - **The owner's Chrome is not automated at all.** It is started directly, with no control pipe, so nothing (Playwright included) can attach to it. While it runs, the machine policy refuses extensions (`ExtensionInstallBlocklist: ["*"]`) and developer tools (`DeveloperToolsAvailability: 2`), so neither something the employee left in the profile nor a DevTools setting it saved can run in the owner's browser.
     - **The employee's Chrome keeps Playwright's control pipe** for the send hold and service-worker blocking. Extensions stay refused; developer tools are allowed there (the employee may use DevTools on its own screen, which the owner never types on).
     - Chrome reads machine policy when it starts, and only one Chrome runs at a time during the switch: the worker writes the owner policy after the employee's Chrome has closed and before the owner's starts, and restores the employee policy after the owner's Chrome has closed and before the employee's restarts. A Chrome that starts under the wrong policy is a failed switch: the worker reads each policy file back after writing it and stops (employee paused) on any mismatch, and the owner's Chrome is started with no remote-debugging port or pipe.
   - Screen Relay is pointed at the owner's display (`down`, then `up --display :2`, which ends every earlier pass) and the owner gets the one-connection control grant.
   - **The computer stays on while the owner has control**: every check-in of the owner's screen is a use, and the computer turns off five minutes after its last use (`idleTime`, [how it stays on](native-vercel-desktop-pilot.md#time-storage-and-turning-off-december-23-2026)). A sign-in is not cut off, whatever it takes.
   - **Reclaim**: Take control again from a reloaded page while the owner already holds the computer issues a new lease and pass on the same owner screen and revokes the old pass; nothing is restarted.
   - **Closed tab** (production test, Dec 21): the screen holding the lease checks in with its existing `view` every 10 seconds, and a check-in keeps the control pass it already has while more than a minute of it is left, so the owner's screen is not reconnected. When no check-in has arrived for 30 seconds (`OWNER_CHECK_IN`), the worker gives control back by the same give-back as the button (step 3), so the owner's sign-in is kept, and a give-back that fails part-way is retried after another 30 seconds; a take-over that failed part-way and was left ends the same way. Before this, a closed tab kept the employee locked out until the sandbox timed out (then up to 20 minutes or more). The timer counts missed check-ins, not owner inactivity, so an owner reading a code off their phone with the tab open keeps control. A screen that shows control on another screen keeps checking every 10 seconds and shows the computer again once control comes back. A tab that returns after the give-back sees the computer, and its late give-back is answered as given back. A waiting request is answered neither by the timer nor by giving control back (section 4a): the owner's card stays up. Known limit: a phone browser that suspends the page for more than 30 seconds (the owner switches apps) ends control the same way.
2. **The owner signs in on that screen** with their own mouse and keyboard, exactly as a Grok hand-off: the same computer, the same sign-ins, a live desktop. The sign-in waits for as long as the owner's screen is open. When the page is a Google sign-in, the card also offers "Connect Google instead", which opens the existing Connections panel. Connecting there does not end the hand-off by itself; the owner declines the card.
3. **Give back**: the owner's Chrome closes (the new sign-in is saved in the profile), the owner's display is destroyed with its clipboard and selections, only the owner profile's cookies are copied back and the owner's profile is deleted (so nothing a site installed during the owner's session — service workers, push, background sync — reaches the employee's Chrome, and nothing the employee planted reached the owner's), Screen Relay returns to the employee's display, the employee's Chrome reopens at the last page the owner's Chrome visited (read from that profile's own history after it closed; origin and path only; the page the owner took control at if none; the computer keeps that address until a give-back finishes, so a retried give-back still returns there), and the employee's processes resume. Sign-in cookies without an expiry (session cookies) cross too: both Chromes run with Chrome's own RestoreOnStartup policy (continue where you left off), under which Chrome saves those cookies and reloads them at its next start; the employee's saved tab list is removed before its Chrome starts, so it reloads the sign-ins but not old tabs (Codex, `943a0bf`). Site storage other than cookies (local storage, IndexedDB) does not cross; sites that keep a sign-in only there need the owner again. Known limit: Chrome writes its history and its tab list on a timer (history about every 10 seconds, tabs about every 3), not when it closes, so a page the owner moved to in the last few seconds before give-back is not seen and the employee continues at the owner's earlier page or the page the owner took control at. Chrome is closed the way it closes itself (SIGTERM to the browser process, which writes the profile, cookies included, before exiting; helpers end after it), so a sign-in made just before give-back is kept; a Chrome that does not close within 30 seconds fails the give-back instead of being killed. Give-back counts as done only once the employee's Chrome is running again; opening the page is best effort (Codex, `e7cd73c`). A failure at any step keeps the employee paused and giving back again retries it.
   - **Turned off, or stopped on its own, instead of given back** (Codex, `45467e7`): the owner's sign-ins are never deleted with the owner's profile. Turn off computer closes the owner's Chrome the way Chrome closes (ending it only if it will not close), copies only its cookies back to the employee's profile and deletes the owner's profile before the VM stops; the employee stays paused and its Chrome is not restarted. If the computer stops in private control without that (the sandbox time-out), the next start does the same step, after every `cafe` process has ended and before anything else runs. Steps that wait for a Chrome to close (take, give back, turn off) get a 60-second server deadline, longer than Chrome's 30-second close wait, and a repeated Turn off is answered the same way, so a lost answer cannot leave the computer running (Codex, `ba94b2b`). The same rule covers a new take-over after a give-back that failed part-way: an owner profile still on the computer has its cookies brought home before a new owner profile is made, and if that copy fails the take-over fails without deleting it (Codex, `1d8ca1a`). These were one cause, not separate cases: the owner's profile was deleted in more than one place. Now one step (`bringHome`) is the only place an owner profile is ever deleted, and it always copies the cookies first; every way private control ends goes through it. The copy itself replaces sign-ins only with a real file, in one rename, so a missing or half-made source (an owner profile that was never seeded) never deletes the sign-ins already there (Codex, `8ff103a`).

The employee therefore never shares a screen, an X server, a clipboard, a selection or a browser process with the owner's typing. Nothing depends on what the employee left behind being found and removed.

### 4a. Signing in with a login the owner typed or saved (Dec 29, 2026)

The owner's request of Dec 29: a card to type the login on, a choice to save it securely, a choice to open the screen instead, and the card still there when nothing was done. It joins the paths that were there:

| Part | Path it joins |
|---|---|
| The employee asks | `request_desktop_handoff`, with the website's sign-in page in `signIn`. There is no other tool, and nothing the employee can call takes or returns a login. |
| The card | `ComputerRequest`, the computer request's one card in the chat, on Home and in Work. With `signIn` it opens on the form, whose **Sign in** and **Decline** are the two buttons every decision has; **Open the screen instead** is the take-over of section 4. |
| The answer | `POST /api/managed-conversations/:id/desktop` and `desktopRequest`, with the action `signin`. The employee is told `signed_in` and the website, never the name or the password. |
| Typing it | The owner's clean screen of section 4 (`cleanScreen`): the employee's Chrome is closed and its programs are paused, and a new Chrome of `cafeowner` opens on a new profile. This time the worker types (`signInto`), so that Chrome has a control pipe, which only the worker holds. Screen Relay stays on the employee's paused screen, so no viewer shows it. Then `toEmployee` as always: only cookies come back. |
| Trying a saved login first | The signed OpenAI webhook that already answers other calls (`reconcileSavedSignIn`). The owner's card waits meanwhile and says so. |
| Keeping it | `tokenCrypto`, the AES-256-GCM lock of the Toast keys and the Gmail grant, in `aicafe_workforce.site_logins`. OpenAI's vaults, which hold the Google and Square connections, only add a credential to calls OpenAI makes to a connector. They cannot give it back, and a website's form has to be typed. |
| Everyone who waits for the same website | One card on Home and in Work, as for a question several employees ask (`oneSignIn` beside `followUpQuestions`), and one answer: what the owner says about it, or a sign-in, also answers the others (`answerSameSignIn`), because the team shares one computer. |
| Managing it | Connections, under **Website logins**: which websites, a new password for one, and deleting one. |

**The request waits until it is settled**: signed in, **I'm done**, **Allow** or **Decline**. Before, giving control back, turning the computer off or erasing it answered the request, also when nothing had been done. In control the panel now has **I'm done**, which gives back and answers, and **Give control back**, which only gives back.

**One request is one card, and it offers one way at a time**: the form, or the screen. While the computer is open beside the chat, the card has no buttons and the panel has them all. When the screen is open on another device, the card follows it there. A conversation asks for the computer once at a time. Allow is about one held page, so it never answers another request.

**What keeps the password in**:

- It is typed only into a field of the page itself, never of a frame, while that page is at the exact address (scheme, host and port) the login belongs to. A look-alike, another part of the same website, a redirect and an insecure page get nothing. When a website signs people in on another one, the card names that one and the owner presses again.
- From when it is typed, nothing leaves the website for another address, whatever runs in the page: a form, a script, a picture, a beacon or a socket. It does not matter what the request says, because a page can hide the password in it in any way it likes (Codex, `a7d597f`). What the page already had from other addresses, such as its scripts, is answered from memory without asking again, because even the choice of address could spell it. This ends once the website itself has sent the browser on to another one, whose page never had the password. The usual ways of writing it are still looked for, only to tell the owner that it was sent and to keep it out of the answer.
- An employee names the website. It does not choose the page a saved login is typed on: that is the page the owner saved it with.
- A saved login is used by the app once for a request. One the website refused waits for the owner. One used in the last ten minutes did not help the employee who asks again, so the owner is asked.
- Signed in means that the website showed it: it offers to sign out, or its sign-in page no longer asks for a login. A page that shows neither, such as one about a locked account, is left to the owner (Codex, `a7d597f`).
- What comes back is one word for how it went and the page without its query. A browser's own errors, which can repeat what was typed, end inside the worker.
- It is locked together with its café, owner and website, so a row that is moved opens for nobody.

- That limit is held by the network, not by reading requests: the Chrome a login is typed in has one way out, a proxy inside the worker (`openGate`). From when the password is typed it leads only to that website, and every other connection, also one opened before, is cut (Codex, `08f145d`). The request routes hold the same limit and see what was tried, so the card can say so.

**Limits**: a code, a passkey, single sign-on and a check for people are done on the screen. Google keeps its connection. A website whose own server passes the login on is outside what the browser can see. A website whose page sends the sign-in to a second address of its own, goes on to one by itself, or needs a check of another company for the sign-in is stopped there, and the owner finishes on the screen.

### 5. Sends: the employee asks; Chrome's hold is a safety net (revised after Codex reviews; owner decision Dec 20)

- **The guarantee is the employee asking**, as in Grok, Muse and ChatGPT agent: before sending, posting, buying or deleting, the employee asks through the existing card with the exact action ("Submit the order on supplier.example for $212.40?"), Allow / Decline. Network rules that must hold whatever the employee does sit outside the computer, in Vercel's firewall (section 6).
- **Chrome's send hold stays as a safety net** in the employee's Chrome (non-GET/HEAD/OPTIONS requests and WebSockets held, as `desktopController` does today), for pages that send on their own from a timer or change handler before the employee sees anything to ask about. Every handoff card has **Allow** next to Decline, so the employee's own question ("Submit the order…?") can be allowed before anything is sent (Codex, `e7cd73c`); when Chrome held a send, the card names the site and the button reads **Allow sending**; Allow lets sends through for two minutes so the employee can repeat that action, and the card settles as "You allowed the send". The computer tool's description states this as a fact; no instruction was added to any prompt. It is not a boundary: a hold inside one program cannot cover every path out of a computer the employee uses (Codex's findings on `7336225` and `363378f` were such paths), so nothing in this plan depends on it being complete.
- **What it does not cover**: a program outside Chrome (phase 2's terminal) and code that runs below Chrome's request layer. That is the same as Grok, and is why phase 2 tools run under their own account with no access to Chrome's sign-ins.

### 6. Network rules outside the computer (Vercel-native)

Vercel Sandbox's firewall runs on the host, "where code inside the sandbox cannot modify or disable it". The computer's policy stays open web (`allow-all`), as the owner asked. The firewall is where a site deny list or a per-café allow list goes if one is wanted later, and where API keys are added to requests (header injection) so that a key "never enters" the computer. No API key is placed on the computer.

### 7. What is removed

- The launcher lock-down (`unlockDesktop` / `lockDesktop` / `desktopLaunchers`), the key filter (`allowedKey`) and the middle-click refusal: the employee may use the whole desktop, and the owner never types on it.
- The fresh-page give-back inside one Chrome and the per-tab clean-up loop: replaced by the clean screen.
- The unpushed Chrome policy patch: replaced by the profile policy in section 4.

## Phases

1. **Computer and take-over** (this PR): the accounts with Screen Relay attached to the `cafe` display; the clean screen for take-over; Google connector offer; Allow on the card with Chrome's send hold kept; removals in 7. The computer tool's click takes left, middle or right. Downloads stay off in this PR (`acceptDownloads: false`); turning them on, into `cafe`'s Downloads with uploads through Chrome's own dialog, comes with phase 2's shared folder.
2. **Terminal and files on the same computer** (PR 163): the employee's commands and file work run on the café computer under a third account, `tools` (no sudo, no access to `cafe`'s Chrome profile), through the business MCP's `shell` tool, in `/home/tools/workspace` on the persistent disk. These are the processes paused during take-over. The owner asked on Dec 22 for one path, so `run_hosted_task` and every OpenAI hosted environment are retired in the same PR: new sessions are environment-free, chat attachments go to the workspace's `uploads` folder, and the Computer panel's Files tab lists, downloads and uploads workspace files. Chrome downloads were off in PR 163.
3. **Downloads, screenshots and time** (Dec 23): what the employee's Chrome downloads is kept in the workspace's `Downloads` folder; a screenshot an employee shares is kept as a café picture and shown in chat; the computer turns off five minutes after its last use, keeps one saved copy of its disk, and turns off in seconds. See [the pilot document](native-vercel-desktop-pilot.md#time-storage-and-turning-off-december-23-2026).

## Verification plan

On a real Vercel computer, not only fakes:

- As `cafe` (and `tools` in phase 2): reading Screen Relay's token file and `sudo -n true` both fail; a terminal the employee opens runs as `cafe`.
- Codex's three take-over cases, each with the employee's attempt set up before Take control: a page script monitoring keyboard events in the employee's Chrome, an X RECORD client on the employee's display, and text highlighted (PRIMARY) and copied (CLIPBOARD) on the owner's screen. After give-back the employee has none of the owner's keystrokes, selection or clipboard, and the `cafe` account cannot open the owner's display at any point.
- Extensions are refused in both Chromes; developer tools are refused in the owner's Chrome (no DevTools window, no CDP attach) and Playwright interception (held POST, held WebSocket, blocked service worker) works in the employee's Chrome after a full take-over and give-back cycle.
- A sign-in made by the owner on the clean screen is present in the employee's Chrome after give-back and is used by another employee's work session without asking.
- A page that sends on its own (timer) is held; the card's Decline leaves it unsent and Allow sends that one action.
- A service worker a site installs while the owner is in control is gone from the profile after give-back, and the owner's sign-in from that session is still present.
- A sign-in made in private control survives every way private control can end, on the real computer: Turn off computer, a Take control after a give-back that failed part-way, and the computer's own time-out followed by the next start. So far these are covered by the recorded-command fixture and by running the copy script itself on Linux, not on a real Vercel computer.
- Signing in with a typed and with a saved login on two or three of the café's real suppliers, with the employee trying to look meanwhile. The steps on a page are tested in a real browser against made-up websites, and the switch of screens against the recorded-command fixture.
- Screen Relay's live viewer, switching displays, the 20-minute wait and the connector offer in the real app.

## Verified on a real Vercel computer (Dec 20, Screen Relay 0.2.0 desktop image, non-persistent test machine)

- `cafe` cannot read Screen Relay's session file and `sudo -n true` fails as `cafe`.
- Take control: the employee's Chrome closed; every `cafe` process was stopped; the computer tool answered 423 to the employee; `cafe` could not read the owner's X cookie or the profile and could not open display `:2`.
- The owner's Chrome ran as `cafeowner` with no debugging port, under `DeveloperToolsAvailability: 2` and the extension block.
- (Earlier design, Dec 20 morning) a service worker registered during owner control did not survive give-back.
- **Session-cookie sign-ins** (`e2bb9c4`, Dec 20): with the worker running, the employee signed in with a cookie that has no expiry; two take-over and give-back rounds followed, the owner signing in each time with another such cookie. The owner's Chrome started with the employee's sign-in, and after each give-back the employee's profile held every sign-in (`emp_sess`, `own_sess1`, `own_sess2`); the employee's Chrome stayed at one tab across both rounds. Without the policy, Chrome dropped such a cookie at its next start (checked with a copied cookie file on a fresh profile). The same runs showed the history limit above: the owner's last page, opened 3 seconds before give-back, was not yet in its history, with or without the policy.
- **New owner profile per take-over** (`26d6833`, Dec 20): the employee planted a real service worker (squoosh.app) in its own profile with a separate Chrome outside the worker; after Take control the owner's Chrome ran on `/srv/aicafe/owner`, which held the employee's sign-in cookie and no trace of that worker (no file in the owner profile mentions it); `cafe` could not list the owner profile and the employee profile stayed `cafe`'s. The owner set a new cookie and moved to another page; an immediate give-back (2.2 s) deleted the owner profile, left the employee profile with both the employee's and the owner's cookies, and reopened the employee's Chrome at the owner's last page (`/anything/orders/777`, query dropped).
- Closing Chrome: a persistent cookie set 1.5–3 s before closing survived 7 of 7 SIGTERM closes and was lost in 2 of 7 SIGKILLs (Chrome 159).
- Give-back returned the profile to `cafe`, resumed its processes, left no `cafeowner` process and only display `:1`, and restored the employee policy; `cafeowner` could no longer read the profile.
- A POST on a test form (httpbin.org) was held and reported to the employee and on the owner's card; Allow sent the same submission.

Not yet run: the X RECORD and keyboard-listener attempts from Codex's cases (the design removes their access rather than detecting them), the live viewer in the real app, phone take-over, a full 20-minute wait, and the closed-tab give-back on the real computer (covered by the controller fixture only).

## Open questions

1. Resolved Dec 29: Grok's own documentation says one computer shared by all of a person's Bots, as here.
2. Resolved Dec 20: Chrome's hold stays as a safety net; the guarantee is the employee asking plus the firewall (section 5).
3. Whether Screen Relay can switch the display it serves without a full `down`/`up` (a restart issues a new session token, which the worker reads as today; grants end with it, which the take-over needs anyway).
4. Resolved after Codex review of `84ad60c`: the developer-tools policy does block Playwright's control pipe, so only the owner's (unautomated) Chrome runs under it; verify the switch on the real computer.

## Sources

- Grok Bot (official, read Dec 29, 2026): [Vault](https://docs.grok.com/grok-bot/vault.md), [Computer and apps](https://docs.grok.com/grok-bot/computer-and-apps.md).
- Grok Bot (third-party, used for the first version): [ngram, Muse vs Grok Bot](https://www.ngram.com/blog/anatomy-of-a-modern-ai-agent), [INLEVEL9, One computer per agent](https://inlevel9.com/en/issues/agent-computers-and-keys), [Grok Bot computer use guide](https://aiprofitboardroom.com/blog/grok-bot-computer-use/), [Grok Bot browser guide](https://aiprofitboardroom.com/blog/grok-bot-browser/), [VKTR, xAI launches Grok Bot](https://www.vktr.com/collaboration-productivity/xai-launches-grok-bot-ai-agents-in-beta/).
- Muse (official): [How we built safety into Muse](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse).
- ChatGPT agent (official): [OpenAI Help](https://help.openai.com/en/articles/11752874-chatgpt-agent).
- Vercel (official): [A sandbox without a network boundary is only half a sandbox](https://vercel.com/blog/a-sandbox-without-a-network-boundary-is-only-half-a-sandbox), [credential injection](https://vercel.com/changelog/safely-inject-credentials-in-http-headers-with-vercel-sandbox), [egress filtering](https://vercel.com/changelog/advanced-egress-firewall-filtering-for-vercel-sandbox).
- Screen Relay (official): `docs/content/docs/linux.mdx` (attached `--display` sessions), `remote-access.mdx` (tokens and grants), `configuration.mdx` (`desktop: none` or a command), in [vercel-labs/screen-relay](https://github.com/vercel-labs/screen-relay).
- OpenAI computer use (official): [guide](https://developers.openai.com/api/docs/guides/tools-computer-use).
