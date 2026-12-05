
# Kimi: internal development supervisor

**Not an AI Cafe product agent.** This isolated Python package observes the
engineering teams' ChatGPT tabs and PRs. It does not modify the product, use
its workforce runtime, access its databases, merge/close PRs, post comments,
or control any running service on installation. Team 5 review is not a
release prerequisite for this internal package (owner exception only).

## Upstream evaluation (2026-12-04)

* [browser-use browser and model options](https://docs.browser-use.com/open-source/all-parameters)
  documents CDP attachment and ChatOpenAI with an OpenAI-compatible base URL.
  [Its agent loop](https://docs.browser-use.com/open-source/agent) executes
  model-generated Python with raw CDP in a task run. This is not a narrow,
  enforceable allowlist of team-scoped actions and is not a persistent
  cross-profile event source. We cannot safely expose its generic REPL,
  browser navigation, secret typing or screenshot actions. Do not install it
  as another browser driver. NVIDIA compatibility is documented at the
  protocol level, not demonstrated for browser-use against the requested models.
* [Playwright MCP](https://playwright.dev/docs/getting-started-mcp) can attach
  with a CDP endpoint. No documented push notification of these specific DOM
  transitions to a model loop was established; adding a second MCP browser
  client would duplicate the existing watcher.
* [Playwright connect_over_cdp](https://playwright.dev/python/docs/api/class-browsertype#browser-type-connect-over-cdp),
  [Page.expose_binding and page events](https://playwright.dev/python/docs/api/class-page),
  [CDP Runtime.addBinding](https://chromedevtools.github.io/devtools-protocol/tot/Runtime/#method-addBinding),
  [CDP Target](https://chromedevtools.github.io/devtools-protocol/tot/Target/)
  provide the native primitives. We use one Playwright CDP attachment exactly
  as watcher.py does and import its page_cdp_context_id, group_pages_by_cdp_context,
  is_signed_out, is_wrong_account, is_dead_thread and read_chat. The existing
  open_chrome_profile_window helper is recognized but deliberately not invoked:
  the owner prohibited opening windows unless necessary. Instead a missing
  tab can be created in an existing verified CDP context with background=true;
  otherwise the owner opens the profile. The narrow composer action uses
  guarded DOM operations, not a new general browser driver. No screen-coordinate
  clicks, account selector, password field, browser focus command, or shell tool.
* [GitHub conditional requests](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests-if-appropriate)
  documents ETags and authenticated 304 responses not counting toward the
  primary rate limit. GET only, every 12 seconds, honoring rate-limit backoff.
* [NVIDIA OpenAI-compatible tool calling](https://docs.nvidia.com/nim/large-language-models/advanced-use-cases/tool-calling-and-mcp),
  [hosted LLM API](https://docs.api.nvidia.com/nim/reference/llm-apis):
  chat completions tools over HTTPS, Kimi first, then Nemotron 3 Ultra,
  Nemotron 3.5 Super VL, GLM 5.3 Flash. The owner's supplied Dec 4 test
  reported a Kimi 503 and success with the three fallbacks; the hosted model
  IDs/entitlements and zero-cost assumption must be verified on the box.
* [Telegram Bot API](https://core.telegram.org/bots/api#getupdates) supports
  long polling; use a distinct bot token so the existing reporter does not
  consume the same update stream.

## Run (inside the existing Grokbot host system, Linux)

The owner requires Kimi to keep the Grokbot computer awake, even if the
original Grokbot agent is not running. Kimi now holds a native
[logind Inhibit FD](https://www.freedesktop.org/software/systemd/man/latest/org.freedesktop.login1.html)
for both idle and sleep, verifies it in ListInhibitors under its own PID,
and retains it for the entire agent process lifetime, including shadow,
owner pause, idle conversation periods and model outages. It uses
[dbus-next's native UNIX FD support](https://python-dbus-next.readthedocs.io/en/latest/low-level-interface/index.html).
No synthetic input, screen focus, AI heartbeat, polling loop or global power
configuration changes. When the process exits, the OS releases the FD.
The existing Grokbot watchdog must restart Kimi if it crashes. If both
supervisors and Kimi are stopped, no process-level lock can keep the host
awake; provider-level idle rules or a separate desktop lock are not controlled
by logind. This is not a screen-lock or provider-idle bypass.

Use the existing Grokbot supervisor's native service registration/launcher
mechanism, not a second watchdog. Register the same command below as its
Kimi child (working directory /workspace/aicafe-next/tools/kimi-agent,
existing private environment configuration, restart on unexpected exit).
Do not replace Grokbot's current keep-awake mechanism or restart the existing
Chrome, reporter or watchdog during installation. Both old and new supervisors
can use OS-native locks independently; no duplicate custom idle loops.
The existing Grokbot host service files are not in this repository; actual
registration and restart policy must be applied in the existing runtime on
the box, not assumed from this source tree.

Before starting, run the native host check as the same user as Grokbot:
it acquires, verifies and releases the real inhibitor, without touching
Chrome or using a model or Telegram credential. A failed check blocks startup by default
rather than silently allowing idle. On a provider-managed VM, where logind
is unavailable or does not control hibernation, the operator may explicitly
set KIMI_HOST_POWER_MODE=provider-managed after recording the host-check
result. This starts Kimi without claiming an OS inhibitor or continuous
availability; no simulated activity or paid wake routine is installed.
Do not grant broad root or polkit access;
use the existing service account's narrowly authorized logind access.

Existing box Chrome: 127.0.0.1:9230.

From a checked-out branch, using a Python >=3.11 environment compatible with
the existing nudger's dependencies (install its existing requirements first
if needed):

```sh
cd /workspace/aicafe-next/tools/kimi-agent
python3 -m venv --system-site-packages .venv
.venv/bin/python -m pip install .
.venv/bin/kimi-agent --host-check
# Metadata-only inventory; never reads the protected owner thread.
.venv/bin/kimi-agent --inventory
cp teams.example.json teams.local.json
# Populate verified team IDs/context IDs and private environment config.
# Start shadow (no chat writes, no tab creation, no unsolicited Telegram):
.venv/bin/kimi-agent --config teams.local.json
```

Shadow is ON by default. Compare private shadow records with the old nudger
for about an hour. Do not auto-enable writes on a timer. Once checked, stop
shadow and stop the old writer. Before enabling live, migrate the old nudger's
service launch command to the **same** lock wrapper below (including any
watchdog restart command) and confirm no unwrapped watcher can be restarted.
Do not start a second old writer. The wrapper execs the existing installed
watcher under flock for its lifetime, so it and live Kimi cannot coexist as
writers. If the old nudger is to run as fallback, stop Kimi first:

```sh
.venv/bin/python -m kimi_agent --legacy-nudger
```

After host migration and stopping the old nudger:

```sh
KIMI_NUDGER_LOCK_MIGRATED=1 .venv/bin/kimi-agent --config teams.local.json --live
```

A legacy process check also fails closed before live startup and each action.
The lock is cooperative: **an unmodified watchdog restarting an unwrapped
watcher can bypass flock**. This PR cannot install a host service; operator
migration is mandatory before live. Do not merely set the confirmation
variable without doing the migration. No automatic shadow-to-live switch.

### Environment

| Name | Required / default |
|---|---|
| NVIDIA_API_KEY | Required; NVIDIA key |
| GH_TOKEN | Required; fine-grained read-only token for this repo (PRs, contents, checks, commit statuses); GITHUB_TOKEN alias |
| TELEGRAM_BOT_TOKEN | Required; dedicated bot, not reporter token; KIMI_TELEGRAM_BOT_TOKEN alias |
| TELEGRAM_OWNER_CHAT_ID | Required; positive numeric private owner chat/user ID; KIMI_OWNER_CHAT_ID alias |
| KIMI_TEAMS_JSON | Required unless --config is used; exact team thread UUID and current CDP browserContextId, optional PR IDs |
| KIMI_WATCHER_PATH | /workspace/openbot/nudger/watcher.py |
| KIMI_RULES_PATH | /workspace/openbot/nudger/rules.md (required file, trusted owner rules) |
| KIMI_BROWSER_LOCK | /workspace/openbot/nudger/kimi-browser.lock (same absolute path for both services) |
| KIMI_STATE_DIR | ~/.local/state/kimi-agent (0700; files 0600) |
| KIMI_LOGS_JSON | {} (optional alias -> absolute path to approved sanitized log, not arbitrary shell/files) |
| KIMI_NUDGER_LOCK_MIGRATED | must be 1 for --live after actual host migration |
| KIMI_HOST_POWER_MODE | logind by default; provider-managed only by explicit operator choice after host check |

Example shape only (synthetic IDs; replace with verified host values, never
guess from partial IDs):

```json
{
  "T1": {"thread": "11111111-1111-4111-8111-111111111111", "context": "ABCDEF123456", "prs": [42]},
  "T2": {"thread": "22222222-2222-4222-8222-222222222222", "context": "BCDEF1234567", "prs": []}
}
```

Use the existing nudger chats.json and its read-only page_cdp_context_id /
group_pages_by_cdp_context helper to verify the mappings before launch.
Only T1, T2, T4, T5, T6 are accepted; T2 and T4 share Profile 3. The owner
brainstorm thread is forbidden even if configured. Wrong context, duplicate
tabs, unexpected navigation and unavailable profile fail closed. CDP context
IDs may change after Chrome restarts; reverify mappings before restarting
Kimi. An absent profile is a human handoff, not a new window or account
switch. The provided brief did not include the full team UUIDs or live
context IDs, so none are embedded in source.

Owner commands in a private bot chat only: /status, /pause, /resume.
No historical Telegram backlog is executed. A shadow instance never sends unsolicited
messages. Authenticated owner commands may receive a status response. Keep its bot separate from the reporter. Non-owner messages,
groups, forwarded command text, and arbitrary commands are ignored.

## Behavior and safety

* MutationObserver watches team-tab DOM state transitions, not streaming text
  tokens. Native Page close/navigation and CDP target events wake the same
  queue. A 2.5s event-triggered debounce coalesces per-team bursts. No quiet
  check or periodic browser scan; an initial attach establishes a baseline.
* GitHub conditional GETs read recent PRs on team1/, team2/, team4/, team5/,
  team6/ branches and explicitly mapped PRs, including current head check
  runs, review and combined commit status. The recent-list window is 100 PRs;
  pin older active PRs explicitly. A 304 uses cached facts without a model
  wake. No GitHub write tools or generic HTTP/shell tool exist.
* One serialized decision loop, at most six sequential tool turns per event;
  no multi-tool batch and at most one browser action, with revalidation and
  observation before the next. A finished reply's fingerprint prevents
  duplicate delivery. A durable send intent precedes composer writes;
  an unknown result is not retried. Existing human drafts are never
  overwritten. Owner chat is blocked in the route guard executed inside
  the same JavaScript task as any composer write.
* Live mode uses the existing watcher classifiers as authority. Unexpected
  login, wrong account, unavailable thread, rate/approval banner, unreadable
  composer or profile conflict stops action. The owner receives a concise,
  deduplicated handoff, not automatic login, approval or account switching.
* The model gets only the current team's sanitized latest reply, mapped PR
  facts, recent memory and trusted owner rules. All external content is
  untrusted evidence. Model output is validated before a narrow tool runs.
* Secrets are read from environment only by this package. Known env values
  and recognizable token/password patterns are redacted before model input,
  notes or shadow records. Exceptions, request URLs, response bodies,
  credentials and raw logs are never printed by Kimi. Log access is opt-in
  and restricted to explicitly allowlisted regular files. Pattern redaction
  cannot identify arbitrary unlabeled secrets, so allowlist only sanitized
  logs and never place credentials in team chats or owner rules. Existing
  watcher.py is a host dependency and its import side effects, dependencies
  and own logging must be checked on the box before live.
* Private journal: memory.jsonl (notes, action outcomes, durable send
  fingerprints and notification metadata); kimi-agent-shadow.jsonl
  (sanitized would-send directives, open and notification decisions).
  No raw chat transcript is persisted. Unknown sends need human inspection.
The journal is shared across restarts; the observer binding is unique per
process and replaces the previous observer after shadow-to-live restart.
Durable per-team, per-thread, per-mode event checkpoints compare the
latest observed reply and mapped PR facts after restart. First startup
baselines an existing reply without model use; changes during downtime
are evaluated once after GitHub becomes healthy, unless a durable send
intent already forbids replay. Only the latest observable state is recovered,
not every transient event during hibernation. Shadow decisions cannot
consume live events. Owner pause persists across modes and restarts.
Keep configuration and the private state directory in persistent host
storage; do not recreate them when reinstalling dependencies.
  No logs or secrets are committed.

## Tests and acceptance

```sh
cd /workspace/aicafe-next/tools/kimi-agent
.venv/bin/python -m playwright install chromium
.venv/bin/python -m unittest discover -s tests -v
```

The dedicated CI workflow uses the owner's existing Linux x64 self-hosted
runner pool (the verified shared aicafe-box label), an isolated venv, a disposable Chromium instance and offline
routed DOM fixtures. It never connects to the live 9230 endpoint, reads a real
profile or uses real tokens. It is limited to same-repository PRs; it does
not install OS packages. The existing application CI is unchanged. The
initial hosted runner job was rejected before any step executed.

Tests cover DOM reply completion, banners and sign-in signals, blocked
brainstorm route including SPA navigation, password surface, human drafts,
send observation, debounce, ETags, fallback models, Telegram owner checks,
durable intent, lock contention, tool scope and log redaction. Native
inhibitor tests exercise the D-Bus request/verification contract, actual FD
lifetime, cancellation, exception cleanup and fail-closed startup without
changing the CI runner's power settings.

Host-only acceptance (not possible with repository connector alone): first
run --host-check from the actual Grokbot service identity, register Kimi
with the existing Grokbot supervisor, start shadow, and confirm
systemd-inhibit --list includes Grokbot Kimi with both idle and sleep in
block mode. Leave the test chat idle and stop only the old Grokbot agent
(not the host supervisor); confirm the Kimi inhibitor remains. Stop Kimi
normally and confirm its own lock disappears without affecting other
inhibitors. Restart via the existing watchdog and confirm the lock returns.
No real suspend attempt, fake input, or desktop security change is required.
Then verify
the watcher import and live team/context mapping; confirm legacy wrapper
and watchdog respect the same lock; use shadow to compare events, including
T5 missing, banner and login; verify actual NVIDIA models and Telegram owner
chat; then perform a single approved live directive in a synthetic team
thread and confirm the observed user turn. Do not use the owner brainstorm
or customer data. This is a build and offline test suite, not certification
that the live host or real ChatGPT DOM has already passed.
