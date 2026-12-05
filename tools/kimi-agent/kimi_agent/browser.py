"""One Playwright connection; use the installed watcher as the state authority."""
import asyncio
import contextlib
import importlib
import os
import sys
import uuid
from pathlib import Path
from .core import (BLOCKED, CDP_URL, authorize, classify, digest, directive_ok,
                   old_watcher_running, safe_text, thread_id)

ASSETS = Path(__file__).parent
OBSERVER = (ASSETS / "observer.js").read_text()
COMPOSER = (ASSETS / "composer.js").read_text()


def load_watcher(path):
    path = Path(path).resolve()
    if path.name != "watcher.py" or not path.is_file():
        raise RuntimeError("installed watcher.py required")
    sys.path.insert(0, str(path.parent))
    with open(os.devnull, "w") as null, contextlib.redirect_stdout(null), contextlib.redirect_stderr(null):
        watcher = importlib.import_module("watcher")
    if Path(watcher.__file__).resolve() != path:
        raise RuntimeError("unexpected watcher module")
    for name in ("page_cdp_context_id", "group_pages_by_cdp_context", "open_chrome_profile_window",
                 "is_signed_out", "is_wrong_account", "is_dead_thread", "read_chat"):
        if not callable(getattr(watcher, name, None)):
            raise RuntimeError("watcher helper missing")
    return watcher


class Browser:
    def __init__(self, watcher, teams, events, journal, shadow):
        self.watcher, self.teams, self.events = watcher, teams, events
        self.journal, self.shadow = journal, shadow
        self.browser = self.cdp = None
        self.pages = {}
        self.bound = set()
        self.binding = "__kimiWake_" + uuid.uuid4().hex
        self.registered = set()
        self.previous = {}
        self.pending_open = {}
        self.issues = {}
        self.tasks = set()
        self.guard = asyncio.Lock()
        self.disconnected = asyncio.Event()
        self.paused = False

    def spawn(self, coroutine):
        task = asyncio.create_task(coroutine)
        self.tasks.add(task)
        def done(t):
            self.tasks.discard(t)
            if not t.cancelled() and t.exception() is not None:
                # Do not log exceptions containing browser/page data.
                self.disconnected.set()
        task.add_done_callback(done)

    async def start(self, pw):
        self.browser = await pw.chromium.connect_over_cdp(CDP_URL, timeout=20000)
        self.browser.on("disconnected", lambda *_: self.disconnected.set())
        self.cdp = await self.browser.new_browser_cdp_session()
        # Playwright's context/page events supply the Page object. CDP target
        # events wake missing targets too; no background DOM polling.
        self.cdp.on("Target.targetCreated", lambda e: self.target_event(e))
        self.cdp.on("Target.targetInfoChanged", lambda e: self.target_event(e))
        self.cdp.on("Target.targetDestroyed", lambda e: self.target_event(e))
        await self.cdp.send("Target.setDiscoverTargets", {"discover": True})
        for context in self.browser.contexts:
            context.on("page", lambda page: self.register(page))
            for page in context.pages:
                self.register(page)
        await self.reconcile()
        for team in self.teams:
            self.events.emit(team, "startup")

    def target_event(self, event):
        info = event.get("targetInfo", {})
        tid = thread_id(info.get("url", ""))
        # No DOM access or actions on non-team targets, including owner chat.
        if tid and tid != BLOCKED:
            for team in self.teams.values():
                if tid == team.thread:
                    self.events.emit(team.name, "target_changed")
        elif info.get("type") == "page" and tid != BLOCKED:
            # Metadata-only wake when an already-configured profile acquires
            # another page. Never inspect its DOM or infer a different context.
            for team in self.teams.values():
                if team.name not in self.pages and info.get("browserContextId") == team.context:
                    self.events.emit(team.name, "profile_changed")
        elif "targetId" in event:
            # Page.close handles registered targets. A destroyed target can also
            # invalidate a pending open before Playwright has exposed its Page.
            for name, target in tuple(self.pending_open.items()):
                if target == event["targetId"]:
                    self.pending_open.pop(name, None)
                    self.events.emit(name, "target_destroyed")

    def register(self, page):
        if page in self.registered or thread_id(page.url) not in {t.thread for t in self.teams.values()}:
            return
        self.registered.add(page)
        page.on("close", lambda *_: self.closed(page))
        page.on("framenavigated", lambda frame: self.spawn(self.navigated(page))
                if frame == page.main_frame else None)
        self.spawn(self.reconcile())

    def closed(self, page):
        self.registered.discard(page)
        self.bound.discard(page)
        prior = self.previous.pop(page, None)
        if prior:
            self.events.emit(prior, "tab_closed")
        for name, p in tuple(self.pages.items()):
            if p is page:
                self.pages.pop(name, None)
                self.events.emit(name, "tab_closed")

    async def navigated(self, page):
        prior = self.previous.get(page)
        if prior:
            self.events.emit(prior, "navigation")
        await self.reconcile()

    async def reconcile(self):
        async with self.guard:
            pages = [p for c in self.browser.contexts for p in c.pages if not p.is_closed()]
            new = {}
            issues = {}
            for p in pages:
                if p not in self.registered:
                    self.register(p)
                tid = thread_id(p.url)
                if not tid or tid == BLOCKED:
                    continue
                team = next((t for t in self.teams.values() if t.thread == tid), None)
                if not team:
                    continue
                cid = await self.watcher.page_cdp_context_id(p)
                if not authorize(team, p.url, cid):
                    issues[team.name] = "wrong_profile"
                    continue
                if team.name in new:
                    new[team.name] = None
                    issues[team.name] = "duplicate_tab"
                    continue
                new[team.name] = p
            for name in set(issues) | set(self.issues):
                if issues.get(name) != self.issues.get(name):
                    self.events.emit(name, issues.get(name, "profile_recovered"))
            self.issues = issues
            self.pages = new
            for name, page in new.items():
                if page is None or name in issues:
                    continue
                if self.previous.get(page) != name:
                    self.previous[page] = name
                    self.events.emit(name, "tab_attached")
                self.pending_open.pop(name, None)
                team = self.teams[name]
                if page not in self.bound:
                    async def wake(source, *, page=page):
                        if source["page"] is not page or source["frame"] != page.main_frame:
                            return
                        tid = thread_id(page.url)
                        if tid and tid != BLOCKED:
                            for t in self.teams.values():
                                if tid == t.thread:
                                    self.events.emit(t.name, "dom")
                    try:
                        await page.expose_binding(self.binding, wake)
                        self.bound.add(page)
                    except Exception:
                        if page.is_closed():
                            continue
                        raise
                # Route checked again inside observer before any DOM access.
                try:
                    if authorize(team, page.url, await self.watcher.page_cdp_context_id(page)):
                        await page.evaluate(OBSERVER, {"thread": team.thread, "binding": self.binding})
                except Exception:
                    if not page.is_closed() and thread_id(page.url) == team.thread:
                        raise

    async def snapshot(self, name):
        team = self.teams[name]
        await self.reconcile()
        if name in self.issues:
            return {"state": self.issues[name]}
        page = self.pages.get(name)
        if not page:
            # A formerly authorized tab can navigate to login or a different
            # thread. Never read the new page, including the owner's chat.
            for p, prior in tuple(self.previous.items()):
                if prior == name and not p.is_closed():
                    u = p.url
                    if self.watcher.is_signed_out(None, u):
                        return {"state": "login_page"}
                    if thread_id(u) != team.thread:
                        return {"state": "navigated_away"}
            return {"state": "missing"}
        if not authorize(team, page.url, await self.watcher.page_cdp_context_id(page)):
            return {"state": "wrong_profile"}
        try:
            data = await self.watcher.read_chat(page)
        except Exception:
            return {"state": "unreadable"}
        if not authorize(team, page.url, await self.watcher.page_cdp_context_id(page)):
            return {"state": "navigated_away"}
        state = classify(self.watcher, data, page.url)
        reply = str(data.get("last_assistant") or "")
        result = {"state": state}
        if state in ("reply_finished", "idle", "generating"):
            marker = await page.evaluate("""thread => {
              const m=location.pathname.match(/\\/c\\/([0-9a-f-]{36})\\/?$/i);
              if(location.origin!=='https://chatgpt.com'||!m||m[1].toLowerCase()!==thread) return null;
              const turns=[...document.querySelectorAll('[data-message-author-role]')];
              const assistants=turns.filter(e=>e.getAttribute('data-message-author-role')==='assistant');
              return [assistants.at(-1)?.getAttribute('data-message-id')||'', assistants.length];
            }""", team.thread)
            if marker is None or not authorize(team, page.url, await self.watcher.page_cdp_context_id(page)):
                return {"state": "navigated_away"}
            result["fingerprint"] = digest(repr(marker) + "\\0" + reply)
            result["reply"] = safe_text(reply)
        return result

    async def send(self, name, text, fingerprint):
        if self.paused or not directive_ok(text):
            return "rejected"
        team = self.teams[name]
        current = await self.snapshot(name)
        if current.get("state") != "reply_finished" or current.get("fingerprint") != fingerprint:
            return "state_changed"
        if self.journal.seen(name, fingerprint):
            return "already_attempted"
        if self.shadow:
            self.journal.add(name, "would_send", shadow=True, fingerprint=fingerprint,
                             directive=safe_text(text, 1800))
            return "shadow"
        if old_watcher_running():
            self.paused = True
            return "legacy_driver_detected"
        page = self.pages.get(name)
        if page is None or not authorize(team, page.url, await self.watcher.page_cdp_context_id(page)) or self.paused:
            return "state_changed"
        # Persist intent before touching the composer. Unknown outcomes are
        # never retried automatically (even after restart).
        self.journal.add(name, "send_intent", fingerprint=fingerprint,
                         directive_hash=digest(text))
        try:
            filled = await page.evaluate(COMPOSER, {"thread": team.thread, "text": text, "phase": "fill"})
            if filled != "filled":
                self.journal.add(name, "uncertain", fingerprint=fingerprint, outcome=filled)
                return filled
            after_fill = await self.snapshot(name)
            if (self.paused or old_watcher_running() or self.pages.get(name) is not page
                    or after_fill.get("state") != "reply_finished"
                    or after_fill.get("fingerprint") != fingerprint
                    or not authorize(team, page.url, await self.watcher.page_cdp_context_id(page))):
                self.journal.add(name, "uncertain", fingerprint=fingerprint, outcome="fill_not_sent")
                return "fill_not_sent"
            clicked = await page.evaluate(COMPOSER, {"thread": team.thread, "text": text, "phase": "send"})
            if clicked != "clicked":
                self.journal.add(name, "uncertain", fingerprint=fingerprint, outcome=clicked)
                return clicked
            # A bounded observation of this specific action, not an idle timer.
            await page.wait_for_function(
                """({thread,text}) => {
                  const m=location.pathname.match(/\\/c\\/([0-9a-f-]{36})\\/?$/i);
                  if(location.origin!=='https://chatgpt.com'||!m||m[1].toLowerCase()!==thread) return false;
                  const e=[...document.querySelectorAll('[data-message-author-role]')].at(-1);
                  return e?.getAttribute('data-message-author-role')==='user' &&
                    e.innerText.trim()===text.trim();
                }""", arg={"thread": team.thread, "text": text}, timeout=10000)
            self.journal.add(name, "sent", fingerprint=fingerprint, directive_hash=digest(text))
            return "sent_verified"
        except Exception:
            self.journal.add(name, "uncertain", fingerprint=fingerprint, outcome="observation_failed")
            return "observation_failed"

    async def open(self, name):
        if self.paused:
            return "paused"
        team = self.teams[name]
        if (await self.snapshot(name))["state"] != "missing":
            return "not_missing"
        if name in self.pending_open:
            return "open_pending"
        pages = [p for c in self.browser.contexts for p in c.pages
                 if not p.is_closed() and thread_id(p.url) != BLOCKED]
        groups = await self.watcher.group_pages_by_cdp_context(pages)
        # Never create a window or switch accounts. Existing CDP context is
        # mandatory; absent profile is a human handoff, including in shadow.
        if team.context not in groups:
            return "profile_not_open"
        if self.shadow:
            self.journal.add(name, "would_open", shadow=True)
            return "shadow"
        if self.paused:
            return "paused"
        if old_watcher_running():
            self.paused = True
            return "legacy_driver_detected"
        self.pending_open[name] = None
        try:
            target = await self.cdp.send("Target.createTarget", {
                "url": team.url, "browserContextId": team.context,
                "background": True, "newWindow": False})
            if not target.get("targetId"):
                raise RuntimeError("target not returned")
            if name in self.pending_open:
                self.pending_open[name] = target["targetId"]
            self.journal.add(name, "open_requested")
            return "open_requested_awaiting_page_event"
        except Exception:
            self.pending_open.pop(name, None)
            return "open_failed"
