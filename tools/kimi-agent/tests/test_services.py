import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx

from kimi_agent.core import MODELS, Journal, Burst
from kimi_agent.services import Brain, GitHub, RemoteError, log_tail
from kimi_agent.agent import Agent


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_etag_304_cache_and_get_only(self):
        requests = []
        def handler(req):
            requests.append(req)
            if len(requests) == 1:
                return httpx.Response(200, headers={"ETag": '"v1"'}, json={"state": "open"})
            self.assertEqual(req.headers["If-None-Match"], '"v1"')
            return httpx.Response(304)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            gh = GitHub("fake", {}, Burst(), client)
            self.assertEqual(await gh.get("pulls/1"), {"state": "open"})
            self.assertEqual(await gh.get("pulls/1"), {"state": "open"})
        self.assertTrue(all(r.method == "GET" for r in requests))

    async def test_fallback_order(self):
        models = []
        def handler(req):
            import json
            model = json.loads(req.content)["model"]
            models.append(model)
            if model == MODELS[0]:
                return httpx.Response(503)
            return httpx.Response(200, json={"choices": [{"message": {"content": "no action"}}]})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            model, _ = await Brain("fake", client).complete([])
        self.assertEqual(models, list(MODELS[:2]))
        self.assertEqual(model, MODELS[1])

    async def test_auth_does_not_try_other_models(self):
        requests = []
        def handler(req):
            requests.append(req)
            return httpx.Response(401)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with self.assertRaises(RemoteError):
                await Brain("fake", client).complete([])
        self.assertEqual(len(requests), 1)

    async def test_tool_scope_and_one_mutation(self):
        with tempfile.TemporaryDirectory() as tmp:
            journal = Journal(Path(tmp) / "state")
            browser = SimpleNamespace(teams={"T1": SimpleNamespace(prs=(7,), profile="Profile 2")},
                shadow=True, send=AsyncMock(return_value="shadow"), open=AsyncMock(),
                snapshot=AsyncMock(return_value={"state":"reply_finished","fingerprint":"x"}))
            gh = SimpleNamespace(facts={7: {"state":"open"}}, mapped={})
            telegram = SimpleNamespace(notify=AsyncMock())
            a = Agent(browser, gh, telegram, None, journal, Burst(), "", {})
            snapshot = {"state":"reply_finished","fingerprint":"x"}
            self.assertEqual((await a.invoke("T1", snapshot, "type_directive", {"team":"T2","text":"test"}))[0],
                             "cross-team action denied")
            self.assertEqual((await a.invoke("T1", snapshot, "merge_pr", {"pr":7}))[0], "unknown or invalid tool")
            self.assertEqual((await a.invoke("T1", snapshot, "github_pr_facts", {"pr":8}))[0], "PR outside team scope")
            self.assertEqual(await a.invoke("T1", snapshot, "type_directive",
                {"team":"T1","text":"Fix the root cause."}), ("shadow", True))
            browser.send.assert_awaited_once()

    def test_log_allowlist(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "log"
            p.write_text("a normal line\npassword=abc123")
            self.assertEqual(log_tail({}, str(p)), "not allowlisted")
            self.assertNotIn("abc123", log_tail({"test": str(p)}, "test"))
