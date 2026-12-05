# Kimi live engineering supervisor (internal only)

This is NOT an AI Cafe product agent. Nothing outside this directory is imported or changed.
It supervises only the six owner-configured ChatGPT coding threads, against one already running
Chrome CDP endpoint on loopback. No café role agents, no Team 5 review, no GitHub writes.

## Upstream decision

Browser-use supports an existing CDP URL and custom OpenAI-compatible ChatOpenAI base URL
([example](https://github.com/browser-use/browser-use/blob/main/examples/browser/using_cdp.py),
[README](https://github.com/browser-use/browser-use/blob/main/README.md)).
Its general agent has browser actions/focus targeting and broad execution capabilities
([agent reference](https://github.com/browser-use/browser-use/blob/main/skills/open-source/references/agent.md)).
Stagehand also supports CDP and custom endpoints ([reference](https://github.com/browserbase/stagehand/blob/main/packages/docs/v3/references/stagehand.mdx)).
Neither general-purpose agent is demonstrated to guarantee no window activation, no arbitrary
target access and one externally observed mutation per decision. Wrapping their unrestricted
actions would be more code and risk than using the narrow Playwright primitives. This implementation
therefore uses [connect_over_cdp](https://playwright.dev/python/docs/api/class-browsertype#browser-type-connect-over-cdp),
[expose_binding](https://playwright.dev/python/docs/api/class-page#page-expose-binding),
[CDP Target.getTargetInfo and createTarget](https://chromedevtools.github.io/devtools-protocol/tot/Target/),
and [MutationObserver](https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver).
CDP context IDs are routing identifiers, not independent proof of account identity. Verify the
mapping on the host; if Chrome collapses contexts, refuses background creation, or IDs change,
the supervisor refuses to guess. Do not expose the CDP port outside loopback.

The brain uses NVIDIA's [OpenAI-compatible chat completions](https://docs.api.nvidia.com/nim/reference/nvidia-nvidia-nemotron-nano-9b-v2-infer)
at https://integrate.api.nvidia.com/v1, in the requested model order, falling back on HTTP 503
or network timeouts only. Exact model entitlement/IDs require validation with the owner's key.
[GitHub conditional requests](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)
use ETags every 12 seconds (plus network latency); 304 reuses cached facts. Only GET requests
against the fixed repo are possible. [Telegram Bot API](https://core.telegram.org/bots/api#getupdates)
uses long polling; only the matching private sender/chat ID can pause, resume or request status.

## Run (Linux, Python 3.11+)

From the repo root:

```sh
cd tools/kimi-agent
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -e .
kimi-agent --inventory
cp teams.example.json teams.local.json
# Edit teams.local.json with exactly six verified chat URLs, five distinct
# browserContextId values, and optional assigned PR numbers. No credentials here.
kimi-agent --config teams.local.json
```

Set these four environment variables securely before starting:
NVIDIA_API_KEY, GH_TOKEN (read-only repo checks/pulls/metadata),
TELEGRAM_BOT_TOKEN, TELEGRAM_OWNER_CHAT_ID (positive numeric private chat ID).
Do not put secrets in command-line arguments or the repo. Use a dedicated bot and authorize
sending eligible internal chat excerpts/log data to NVIDIA before running even in shadow.
Redaction covers configured secrets and common token formats but is not a DLP guarantee;
do not configure sensitive chats or secret-containing log files.

The inventory reads target metadata only, skipping the protected chat. The example file
contains placeholders, not live chat IDs. Never infer account from tab order or switch accounts.
Missing PR values disable polling for those teams. No automatic profile creation. A missing
tab can be reopened only when an independently verified same-context team tab exists;
otherwise the owner must reopen it. All actual interactions are exact URL/context checked.

Shadow is ON by default; it runs inference and reads facts but does not submit chat directives,
open tabs, write model notes, or send unsolicited Telegram notices. The owner may request
/status; Telegram offsets are stored to avoid replay. Run for about an hour and inspect
the intended actions, then explicitly stop and restart with:

```sh
kimi-agent --config teams.local.json --live
```

No automatic transition to live. The lock is held for the process lifetime and is shared
with any older nudger. Stop the old nudger before starting unless it uses the identical
lock file (same inode, never delete/recreate). Example cooperative invocation:

```sh
mkdir -p -m 700 "$HOME/.local/state/kimi-agent"
flock -n "$HOME/.local/state/kimi-agent/browser.lock" /path/to/old-nudger
```

Default state/log/lock paths live under ~/.local/state/kimi-agent; use --state-dir,
--log-dir and --lock to override together. Restrict permissions. No old nudger changes
are made outside this directory. An uncooperative process cannot be locked out by flock.

## Behavior and operational limits

Events drive decisions: DOM state transitions, tab navigation/closure, target discovery,
GitHub changes and owner messages. No periodic browser polling or automatic nudges.
An in-page observer batches mutations via microtasks and the queue coalesces identical
states. A single decision loop allows only one mutating tool before waiting for an event.
A team is limited to three directive attempts between distinct assigned PR updates or an
explicit owner /resume; identical consecutive directives are rejected.
A directive is a reviewed fixed text template (status/diagnose/verify/continue), not
arbitrary model-authored prose. The local process cannot enforce what another ChatGPT
session subsequently chooses to do; the directive includes explicit prohibitions.
No generic click, JavaScript, shell, credential, GitHub write or arbitrary URL model tool.
The driver never calls focus, bring_to_front, OS input, or Chrome shutdown. It uses
semantic DOM input/send; ChatGPT can change its markup or reject synthetic events.
Unconfirmed sends remain blocked in-process; inspect manually before restarting.
Never retry ambiguous sends. Wrong-account, login, missing-thread and duplicate targets
require manual correction, not a different account. No guaranteed recovery when the only
tab in a profile closes. Browser disconnect or Telegram source failure stops the process.
Owner commands: /pause, /resume, /status. /resume never enables live mode.
The model receives bounded redacted data; no untrusted model text is sent to Telegram.
Logs contain event types and action labels, not raw chat replies or credentials.
Only regular non-symlink .log files under the configured log directory can be read.
Memory is local, bounded, atomically replaced; model keys start with note_.
The code intentionally does not change existing workflow or product code.

## Tests

```sh
python -m unittest discover -s tests -v
# Optional disposable Chromium, never the existing Chrome or live ChatGPT:
python -m playwright install chromium
KIMI_TEST_BROWSER=1 python -m unittest discover -s tests -v
```

Tests cover saved DOM state classification, optional DOM observer execution, URL/context
and protected-chat guard, directive allowlist, owner authentication, lock contention,
redaction, file traversal, burst coalescing, conditional 304 and model fallback.
The DOM fixtures are synthetic, not captured production ChatGPT DOM. Before live use,
verify each real profile and actual stop/error/send selectors and successful background
submission on a non-protected test conversation. The repository's existing CI is not
changed under the directory-only constraint; it may not execute this Python suite.
