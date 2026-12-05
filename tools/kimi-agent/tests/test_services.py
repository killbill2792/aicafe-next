import asyncio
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

    async def test_github_poll_only_changed_facts_wake(self):
        conclusion = "success"
        def handler(req):
            path = req.url.path
            sha = "a" * 40
            if path.endswith("/pulls"):
                payload = []
            elif path.endswith("/pulls/7"):
                payload = {"head": {"sha": sha}, "state": "open", "merged": False, "draft": True}
            elif path.endswith("/check-runs"):
                payload = {"total_count": 1, "check_runs": [{"name":"unit", "status":"completed", "conclusion":conclusion}]}
            elif path.endswith("/reviews"):
                payload = []
            elif path.endswith("/status"):
                payload = {"state":"success","statuses":[]}
            else:
                self.fail("unexpected endpoint")
            etag = '"' + (conclusion if path.endswith("/check-runs") else "unchanged") + '"'
            if req.headers.get("If-None-Match") == etag:
                return httpx.Response(304)
            return httpx.Response(200, headers={"ETag":etag}, json=payload)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            events = Burst(.01)
            teams = {"T1": SimpleNamespace(prs=(7,))}
            gh = GitHub("fake", teams, events, client)
            await gh.poll_once()
            await gh.poll_once()
            await asyncio.sleep(.03)
            self.assertTrue(events.queue.empty())
            conclusion = "failure"
            await gh.poll_once()
            self.assertEqual(await asyncio.wait_for(events.queue.get(), .5), ("T1", ["github_changed"]))
            self.assertEqual(gh.facts[7]["checks"][0]["conclusion"], "failure")

    async def test_native_tool_request(self):
        def handler(req):
            import json
            payload = json.loads(req.content)
            names = {t["function"]["name"] for t in payload["tools"]}
            self.assertIn("type_directive", names)
            self.assertNotIn("merge_pr", names)
            return httpx.Response(200, json={"choices":[{"message":{"tool_calls":[
                {"id":"call_1","type":"function","function":{"name":"read_latest_reply","arguments":'{"team":"T1"}'}}
            ]}}]})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            model, result = await Brain("fake", client).complete([])
        self.assertEqual(model, MODELS[0])
        self.assertEqual(result["tool_calls"][0]["function"]["name"], "read_latest_reply")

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
