import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

from kimi_agent.browser import Browser
from kimi_agent.core import BLOCKED, Burst, Journal, Team


class BrowserSafetyTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.journal = Journal(Path(self.tmp.name) / "state")
        self.team = Team("T1", "11111111-1111-4111-8111-111111111111", "CONTEXT01", "Profile 2")
        self.watcher = SimpleNamespace(
            page_cdp_context_id=AsyncMock(return_value=self.team.context),
            group_pages_by_cdp_context=AsyncMock(return_value={}),
            read_chat=AsyncMock())
        self.driver = Browser(self.watcher, {"T1":self.team}, Burst(.01), self.journal, True)

    async def test_protected_page_is_not_read_or_registered(self):
        protected = SimpleNamespace(url="https://chatgpt.com/c/" + BLOCKED)
        # Use a normal hashable dummy page; no DOM methods should be invoked.
        class Page:
            url = protected.url
        p = Page()
        self.driver.register(p)
        self.assertNotIn(p, self.driver.registered)
        self.driver.pages["T1"] = p
        self.driver.reconcile = AsyncMock()
        self.assertEqual(await self.driver.snapshot("T1"), {"state":"wrong_profile"})
        self.watcher.read_chat.assert_not_awaited()

    async def test_shadow_send_and_uncertain_intent(self):
        self.driver.snapshot = AsyncMock(return_value={"state":"reply_finished","fingerprint":"reply"})
        self.assertEqual(await self.driver.send("T1","Check the failing test.","reply"),"shadow")
        self.assertFalse(self.journal.seen("T1","reply"))
        self.journal.add("T1","send_intent",fingerprint="reply")
        self.assertEqual(await self.driver.send("T1","Check the failing test.","reply"),"already_attempted")

    async def test_missing_profile_shadow_does_not_pretend_to_open(self):
        self.driver.snapshot = AsyncMock(return_value={"state":"missing"})
        self.driver.browser = SimpleNamespace(contexts=[])
        self.driver.cdp = SimpleNamespace(send=AsyncMock())
        self.assertEqual(await self.driver.open("T1"), "profile_not_open")
        self.driver.cdp.send.assert_not_awaited()
