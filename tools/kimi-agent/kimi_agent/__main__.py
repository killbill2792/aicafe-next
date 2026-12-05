import argparse
import asyncio
import contextlib
import json
import logging
import os
import sys
from pathlib import Path

from .core import Burst, Journal, WriterLock, load_teams, old_watcher_running, safe_text

DEFAULT_WATCHER = "/workspace/openbot/nudger/watcher.py"
DEFAULT_LOCK = "/workspace/openbot/nudger/kimi-browser.lock"


def required(name):
    value = os.environ.get(name)
    if not value:
        raise RuntimeError("required environment variable missing")
    return value


def watcher_path():
    return Path(os.environ.get("KIMI_WATCHER_PATH", DEFAULT_WATCHER)).resolve()


def lock_path():
    return os.environ.get("KIMI_BROWSER_LOCK", DEFAULT_LOCK)


async def inventory():
    from playwright.async_api import async_playwright
    from .browser import load_watcher
    from .core import CDP_URL, thread_id, BLOCKED
    watcher = load_watcher(watcher_path())
    async with async_playwright() as pw:
        browser = await pw.chromium.connect_over_cdp(CDP_URL, timeout=20000)
        for context in browser.contexts:
            for page in context.pages:
                tid = thread_id(page.url)
                if tid and tid != BLOCKED:
                    # Metadata only; never read conversation contents.
                    print(json.dumps({"url": page.url.split("?")[0].split("#")[0],
                                      "browser_context_id": await watcher.page_cdp_context_id(page)}))


async def run(shadow, config=None):
    import httpx
    from playwright.async_api import async_playwright
    from .agent import Agent
    from .browser import Browser, load_watcher
    from .services import Brain, GitHub, Telegram, RemoteError

    teams = load_teams(Path(config).read_text() if config else required("KIMI_TEAMS_JSON"))
    nvidia = required("NVIDIA_API_KEY")
    github_token = os.environ.get("GH_TOKEN") or required("GITHUB_TOKEN")
    telegram_token = os.environ.get("TELEGRAM_BOT_TOKEN") or required("KIMI_TELEGRAM_BOT_TOKEN")
    owner = os.environ.get("TELEGRAM_OWNER_CHAT_ID") or required("KIMI_OWNER_CHAT_ID")
    if not owner.isdecimal() or int(owner) <= 0:
        raise RuntimeError("owner must be a private Telegram user ID")
    rules_path = Path(os.environ.get("KIMI_RULES_PATH", "/workspace/openbot/nudger/rules.md"))
    rules = safe_text(rules_path.read_text(), 12000)
    if not rules.strip():
        raise RuntimeError("owner rules required")
    logs = json.loads(os.environ.get("KIMI_LOGS_JSON", "{}"))
    if not isinstance(logs, dict) or not all(isinstance(k, str) and isinstance(v, str) and Path(v).is_absolute()
                                             for k, v in logs.items()):
        raise RuntimeError("invalid log allowlist")
    journal = Journal(Path(os.environ.get("KIMI_STATE_DIR", "~/.local/state/kimi-agent")).expanduser())
    watcher = load_watcher(watcher_path())
    events = Burst()
    browser = Browser(watcher, teams, events, journal, shadow)
    for record in journal.records:
        if record.get("team") == "supervisor" and record.get("kind") == "control":
            browser.paused = bool(record.get("paused"))
    async with httpx.AsyncClient(timeout=20, follow_redirects=False, trust_env=False) as client:
        github = GitHub(github_token, teams, events, client)
        telegram = Telegram(telegram_token, owner, client, shadow, journal)
        brain = Brain(nvidia, client)
        agent = Agent(browser, github, telegram, brain, journal, events, rules, logs)
        async with async_playwright() as pw:
            try:
                await browser.start(pw)
            except Exception:
                await telegram.notify("supervisor", "cdp_start_failed",
                    "Kimi could not attach to Chrome on port 9230. No tabs were changed. Please check the browser and watcher installation.")
                raise
            print("Kimi listening in " + ("shadow" if shadow else "live") + " mode.", flush=True)
            tasks = [asyncio.create_task(c) for c in (
                github.run(), telegram.run(browser), agent.run(), browser.disconnected.wait())]
            try:
                await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                browser.paused = True
                journal.add("supervisor", "listener_stopped", shadow=shadow)
                try:
                    await telegram.notify("supervisor", "listener_stopped",
                        "Kimi's event listener stopped. Browser actions are paused. Please inspect Chrome and service status.")
                except RemoteError:
                    pass
                raise RuntimeError("listener stopped")
            finally:
                for t in tasks + list(browser.tasks):
                    t.cancel()
                await asyncio.gather(*tasks, *list(browser.tasks), return_exceptions=True)
                # Do not call browser.close(): it is the owner's running Chrome.
                # Exiting async_playwright disconnects our CDP client only.


async def run_on_grokbot(shadow, config=None):
    from .keepawake import keep_awake
    power_mode = os.environ.get("KIMI_HOST_POWER_MODE", "logind")
    if power_mode == "provider-managed":
        # Explicit operator choice for a managed VM whose lifecycle is outside
        # logind. Never pretend an inhibitor is held or the VM stays awake.
        print("Grokbot Kimi: provider-managed power; VM availability not guaranteed.", flush=True)
        await run(shadow=shadow, config=config)
        return
    if power_mode != "logind":
        raise RuntimeError("invalid host power mode")
    # Held for the entire listener lifetime, including shadow, model outages
    # and owner pause. No timer, GUI activity, or second watchdog.
    async with keep_awake():
        print("Grokbot Kimi: native host idle/sleep lock verified.", flush=True)
        await run(shadow=shadow, config=config)


async def host_check():
    from .keepawake import keep_awake
    async with keep_awake():
        print("Grokbot Kimi: native host idle/sleep lock verified; released after check.", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Internal Grokbot Kimi supervisor (shadow by default)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--live", action="store_true", help="enable writes after host lock migration")
    mode.add_argument("--inventory", action="store_true", help="read only non-protected chat target metadata")
    mode.add_argument("--host-check", action="store_true", help="verify native host inhibitor without Chrome, models or Telegram")
    parser.add_argument("--config", help="operator team JSON file, alternative to KIMI_TEAMS_JSON")
    mode.add_argument("--legacy-nudger", nargs=argparse.REMAINDER,
                      help="run installed watcher.py under the same exclusive writer lock")
    args = parser.parse_args()
    os.umask(0o077)
    logging.disable(logging.CRITICAL)
    try:
        if args.legacy_nudger is not None:
            path = watcher_path()
            if not path.is_file() or old_watcher_running():
                raise RuntimeError("legacy watcher missing or already running")
            with WriterLock(lock_path()) as lock:
                os.set_inheritable(lock.fd, True)
                # Exec keeps the flock for the lifetime of the old watcher.
                os.execv(sys.executable, [sys.executable, str(path), *args.legacy_nudger])
        if args.inventory:
            asyncio.run(inventory())
            return 0
        if args.host_check:
            asyncio.run(host_check())
            return 0
        if args.live and (os.environ.get("KIMI_NUDGER_LOCK_MIGRATED") != "1" or old_watcher_running()):
            raise RuntimeError("legacy lock migration not confirmed")
        state = Journal(Path(os.environ.get("KIMI_STATE_DIR", "~/.local/state/kimi-agent")).expanduser())
        # One Kimi listener per state directory (including shadow). The old
        # nudger may coexist only as a cooperating writer during shadow.
        with WriterLock(state.root / "supervisor.lock"):
            with WriterLock(lock_path()) if args.live else contextlib.nullcontext():
                asyncio.run(run_on_grokbot(shadow=not args.live, config=args.config))
        return 0
    except KeyboardInterrupt:
        return 0
    except Exception:
        # Never print exception objects, tracebacks, request URLs or environment.
        print("Kimi stopped: configuration, writer lock, host power inhibitor, or service error. Check the documented prerequisites.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
