import asyncio
import os
import unittest
from pathlib import Path
from playwright.async_api import async_playwright
from kimi_agent.browser import OBSERVER, COMPOSER
from kimi_agent.core import BLOCKED

THREAD = "11111111-1111-4111-8111-111111111111"
FIXTURE = (Path(__file__).parent / "fixtures" / "chat.html").read_text()


class DOMTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.pw = await async_playwright().start()
        self.browser = await self.pw.chromium.launch(
            executable_path=os.environ.get("KIMI_TEST_CHROMIUM_EXECUTABLE"))
        self.page = await self.browser.new_page()
        await self.page.route("https://chatgpt.com/**", lambda route: route.fulfill(body=FIXTURE, content_type="text/html"))
        await self.page.goto("https://chatgpt.com/c/" + THREAD)
        self.events = asyncio.Queue()
        await self.page.expose_binding("__kimiWake", lambda source: self.events.put_nowait(True))
        await self.page.evaluate(OBSERVER, {"thread": THREAD, "binding": "__kimiWake"})
        await asyncio.wait_for(self.events.get(), 2)

    async def asyncTearDown(self):
        await self.browser.close()
        await self.pw.stop()

    async def test_streaming_no_wake_then_stop_disappears(self):
        await self.page.locator("article").evaluate("(e) => e.textContent += ' streaming'")
        with self.assertRaises(asyncio.TimeoutError):
            await asyncio.wait_for(self.events.get(), .15)
        await self.page.locator("[data-testid=stop-button]").evaluate("(e) => e.remove()")
        await asyncio.wait_for(self.events.get(), 2)

    async def test_banners_and_login_and_dead_thread_wake(self):
        for text in ("Unusual activity", "Log in to ChatGPT", "Different account", "Thread not found"):
            await self.page.locator("#alerts").evaluate("(e,t) => {e.setAttribute('role','alert');e.textContent=t}", text)
            await asyncio.wait_for(self.events.get(), 2)

    async def test_no_password_or_owner_chat_and_human_draft(self):
        await self.page.locator("[data-testid=stop-button]").evaluate("(e) => e.remove()")
        args = {"thread":THREAD,"text":"Fix the test.","phase":"fill"}
        await self.page.locator("textarea").fill("human draft")
        self.assertEqual(await self.page.evaluate(COMPOSER,args), "human_draft")
        await self.page.locator("textarea").fill("")
        await self.page.evaluate("document.body.append(Object.assign(document.createElement('input'),{type:'password'}))")
        self.assertEqual(await self.page.evaluate(COMPOSER,args), "blocked_surface")
        await self.page.goto("https://chatgpt.com/c/" + BLOCKED)
        args["thread"] = BLOCKED
        self.assertEqual(await self.page.evaluate(COMPOSER,args), "route_changed")
        self.assertEqual(await self.page.locator("textarea").input_value(), "")

    async def test_fill_then_send_and_observe(self):
        await self.page.locator("[data-testid=stop-button]").evaluate("(e) => e.remove()")
        args = {"thread":THREAD,"text":"Fix the root cause.","phase":"fill"}
        self.assertEqual(await self.page.evaluate(COMPOSER,args), "filled")
        self.assertEqual(await self.page.locator("textarea").input_value(), args["text"])
        self.assertEqual(await self.page.locator("[data-message-author-role=user]").count(), 0)
        args["phase"] = "send"
        self.assertEqual(await self.page.evaluate(COMPOSER,args), "clicked")
        self.assertEqual(await self.page.locator("[data-message-author-role=user]").inner_text(), args["text"])

    async def test_shadow_to_live_replaces_old_binding(self):
        next_events = asyncio.Queue()
        await self.page.expose_binding("__kimiWakeNext", lambda source: next_events.put_nowait(True))
        await self.page.evaluate(OBSERVER, {"thread": THREAD, "binding": "__kimiWakeNext"})
        await asyncio.wait_for(next_events.get(), 2)
        await self.page.locator("[data-testid=stop-button]").evaluate("(e) => e.remove()")
        await asyncio.wait_for(next_events.get(), 2)
        with self.assertRaises(asyncio.TimeoutError):
            await asyncio.wait_for(self.events.get(), .15)

    async def test_observer_stops_on_owner_spa_navigation(self):
        await self.page.evaluate("(id) => {history.pushState({},'', '/c/'+id);document.querySelector('article').textContent='new';}", BLOCKED)
        with self.assertRaises(asyncio.TimeoutError):
            await asyncio.wait_for(self.events.get(), .15)
        self.assertTrue(await self.page.evaluate("!window.__kimiObserver"))
