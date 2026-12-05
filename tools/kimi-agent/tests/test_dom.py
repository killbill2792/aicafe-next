import asyncio
import json
import os
from pathlib import Path
import unittest

from playwright.async_api import async_playwright
from kimi_agent.browser import OBSERVER
from kimi_agent.core import classify

@unittest.skipUnless(os.getenv("KIMI_TEST_BROWSER") == "1", "opt-in disposable Chromium fixture test")
class DOMTests(unittest.IsolatedAsyncioTestCase):
    async def test_saved_dom_classification_and_observer(self):
        fixtures = json.loads((Path(__file__).parent / "fixtures/states.json").read_text())
        async with async_playwright() as p:
            browser = await p.chromium.launch()
            try:
                for row in fixtures:
                    page = await browser.new_page()
                    await page.set_content(row["dom"] + "<style>#prompt-textarea{min-height:20px}</style>")
                    reports = asyncio.Queue()
                    await page.expose_binding("__kimiReport", lambda _, state: reports.put_nowait(state))
                    await page.evaluate(OBSERVER, page.url)
                    snapshot = await asyncio.wait_for(reports.get(), 5)
                    self.assertEqual(classify(snapshot, row["previous"]), row["expected"], row["name"])
                    await page.close()
            finally:
                await browser.close()
