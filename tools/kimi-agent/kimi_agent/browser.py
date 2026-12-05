import asyncio
import json
from importlib.resources import files
from .core import authorize, chat_url, classify, directive, redact

OBSERVER = files("kimi_agent").joinpath("observer.js").read_text()

class Browser:
    def __init__(self, browser, teams, events, shadow):
        self.browser, self.teams, self.events, self.shadow = browser, teams, events, shadow
        self.pages = {}
        self.bound = set()
        self.state = {}
        self.awaiting = set()
        self.inflight = set()
        self.opening = set()
        self.blocked = set()
        self.can_act = lambda: True
        self.scan_lock = asyncio.Lock()
        self.cdp = None

    async def info(self, page):
        session = await page.context.new_cdp_session(page)
        try:
            return (await session.send("Target.getTargetInfo"))["targetInfo"]
        finally:
            await session.detach()

    async def start(self):
        self.cdp = await self.browser.new_browser_cdp_session()
        for event in ("Target.targetCreated", "Target.targetInfoChanged", "Target.targetDestroyed"):
            self.cdp.on(event, lambda _: self.events.emit(("browser", "scan"), {"scan": True}))
        for context in self.browser.contexts:
            context.on("page", lambda _: self.events.emit(("browser", "scan"), {"scan": True}))
        await self.cdp.send("Target.setDiscoverTargets", {"discover": True})
        await self.scan()

    async def scan(self):
        # Clear the edge marker before scanning so a concurrent target change queues another scan.
        self.events.last.pop(("browser", "scan"), None)
        async with self.scan_lock:
            candidates = {name: [] for name in self.teams}
            wrong = set()
            for context in self.browser.contexts:
                for page in context.pages:
                    if not chat_url(page.url):
                        continue
                    matching = [t for t in self.teams.values() if t.url == page.url]
                    if not matching:
                        continue
                    team = matching[0]
                    try:
                        info = await self.info(page)
                        authorize(team, page.url, info.get("browserContextId"))
                    except PermissionError:
                        wrong.add(team.name)
                        continue
                    except Exception:
                        self.events.emit(("team", team.name), "unavailable")
                        continue
                    candidates[team.name].append(page)
            for name, pages in candidates.items():
                if len(pages) != 1 or name in wrong:
                    self.pages.pop(name, None)
                    self.state.pop(name, None)
                    if name in wrong or len(pages) > 1:
                        self.blocked.add(name)
                        self.events.emit(("team", name), "wrong_account" if name in wrong else "duplicate")
                    elif name not in self.blocked:
                        self.events.emit(("team", name), "tab_missing")
                    continue
                self.blocked.discard(name)
                self.opening.discard(name)
                page = pages[0]
                if self.pages.get(name) is not page:
                    self.state.pop(name, None)
                    self.pages[name] = page
                    try:
                        await self.attach(name, page)
                    except Exception:
                        self.pages.pop(name, None)
                        self.blocked.add(name)
                        self.events.emit(("team", name), "unavailable")

    async def attach(self, name, page):
        team = self.teams[name]
        authorize(team, page.url, (await self.info(page)).get("browserContextId"))
        if page not in self.bound:
            async def report(source, state):
                if (source["frame"] != page.main_frame or page.url != team.url
                        or self.pages.get(name) is not page or not isinstance(state, dict)):
                    return
                previous = self.state.get(name)
                value = classify(state, previous)
                self.state[name] = "ready" if value == "reply_finished" else value
                if value in ("wrong_account", "login", "thread_not_found", "error"):
                    self.blocked.add(name)
                elif value in ("ready", "reply_finished"):
                    self.blocked.discard(name)
                if value == "busy":
                    self.inflight.add(name)
                if value == "reply_finished" and name in self.inflight:
                    self.awaiting.discard(name)
                    self.inflight.discard(name)
                self.events.emit(("team", name), value)
            await page.expose_binding("__kimiReport", report)
            page.on("close", lambda: self.lost(name, page, "tab_closed"))
            def nav(frame):
                if frame == page.main_frame:
                    if page.url != team.url:
                        self.blocked.add(name)
                        self.lost(name, page, "login" if "/auth/" in page.url or "auth.openai.com" in page.url else "navigated")
                    else:
                        self.lost(name, page, "navigated")
                    self.events.last.pop(("browser", "scan"), None)
                    self.events.emit(("browser", "scan"), {"scan": True})
            page.on("framenavigated", nav)
            await page.add_init_script(script=f"({OBSERVER})({json.dumps(team.url)})")
            self.bound.add(page)
        await page.evaluate(OBSERVER, team.url)

    def lost(self, name, page, reason):
        if self.pages.get(name) is page:
            self.pages.pop(name, None)
            self.state.pop(name, None)
            self.events.emit(("team", name), reason)

    async def guarded(self, name):
        team = self.teams[name]
        page = self.pages.get(name)
        if not page or page.is_closed():
            raise PermissionError("No unique authorized tab")
        authorize(team, page.url, (await self.info(page)).get("browserContextId"))
        return page, team

    async def latest(self, name):
        page, team = await self.guarded(name)
        result = await page.evaluate("""url => {
          if (location.href !== url) return '';
          const nodes = document.querySelectorAll('[data-message-author-role="assistant"]');
          return nodes.length ? nodes[nodes.length-1].innerText.slice(-8000) : '';
        }""", team.url)
        return redact(result)

    async def send(self, name, text):
        approved = directive(text)
        page, team = await self.guarded(name)
        if self.state.get(name) != "ready" or name in self.awaiting or name in self.blocked or not self.can_act():
            raise PermissionError("Tab not idle or prior send unconfirmed")
        if self.shadow:
            return "shadow: would send " + text
        # Set the gate before interacting; ambiguous outcomes stay blocked until owner intervention.
        self.awaiting.add(name)
        result = await page.evaluate("""({url, text}) => {
          if (location.href !== url) return 'wrong_url';
          const p = document.querySelector('#prompt-textarea');
          if (!p || !p.isContentEditable || !p.getClientRects().length ||
              p.innerText.trim() || document.querySelector('button[data-testid="stop-button"],button[aria-label="Stop generating"],button[aria-label="Stop streaming"]'))
            return 'not_ready';
          // No focus(), coordinate clicks, or activation of a window. Let the editor
          // process the input event; only click the exact semantic submit button.
          p.textContent = text;
          p.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText', data:text}));
          const send = document.querySelector('button[data-testid="send-button"]');
          if (!send || send.disabled || location.href !== url || p.innerText.trim() !== text)
            return 'draft_unconfirmed';
          send.click();
          return 'submitted';
        }""", {"url": team.url, "text": approved})
        return result + "; awaiting observed reply transition"

    async def open(self, name):
        team = self.teams[name]
        if name in self.pages or name in self.awaiting or name in self.opening or name in self.blocked or not self.can_act():
            raise PermissionError("Existing tab or unconfirmed action")
        # Only open into an independently observed context, never a guessed default profile.
        contexts = set()
        for other in self.pages:
            _, t = await self.guarded(other)
            contexts.add(t.context)
        if team.context not in contexts:
            raise PermissionError("No verified existing tab in that profile")
        if self.shadow:
            return "shadow: would open configured background tab"
        if not self.can_act():
            raise PermissionError("Paused")
        self.opening.add(name)
        await self.cdp.send("Target.createTarget", {
            "url": team.url, "browserContextId": team.context,
            "background": True, "newWindow": False,
        })
        return "background target requested; verify observed tab"
