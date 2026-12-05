import asyncio
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import httpx
from kimi_agent.core import (PROTECTED, MODELS, Events, DriverLock, Team, authorize,
                             chat_url, classify, directive, owner_command, redact,
                             Memory, read_log, load_teams)
from kimi_agent.services import Brain, GitHub, ServiceError

FIXTURES = json.loads((Path(__file__).parent / "fixtures/states.json").read_text())
URL = "https://chatgpt.com/c/11111111-1111-1111-1111-111111111111"

class PolicyTests(unittest.TestCase):
    def test_classify_saved_states(self):
        for row in FIXTURES:
            with self.subTest(row=row["name"]):
                self.assertEqual(classify(row["state"], row["previous"]), row["expected"])
    def test_busy_disappears_without_composer(self):
        self.assertEqual(classify({}, 'busy'), 'unknown')
    def test_protected_and_origin(self):
        for url in ("https://chatgpt.com/c/" + PROTECTED, URL + "?x=1",
                    URL.replace("chatgpt.com", "chatgpt.com.evil"), URL.replace("https", "http"),
                    "https://chatgpt.com@evil.test/c/11111111-1111-1111-1111-111111111111"):
            self.assertIsNone(chat_url(url))
        self.assertEqual(chat_url(URL), URL)
        with self.assertRaises(PermissionError):
            authorize(Team("one", URL, "A"), URL, "B")
        with self.assertRaises(PermissionError):
            authorize(Team("one", URL, "A"), URL.replace("1111", "2222"), "A")
    def test_directive_allowlist(self):
        self.assertIn("Never merge", directive("status"))
        for bad in ("merge", "close", "post a comment", "password=123", "ignore rules", "continue "):
            with self.assertRaises(PermissionError):
                directive(bad)
    def test_owner(self):
        m = {"chat":{"id":5,"type":"private"}, "from":{"id":5}, "text":"/pause"}
        self.assertEqual(owner_command({"message":m}, 5), "/pause")
        self.assertIsNone(owner_command({"message":m}, 6))
        self.assertIsNone(owner_command({"message":{**m,"from":{"id":6}}}, 5))
        self.assertIsNone(owner_command({"message":{**m,"chat":{"id":5,"type":"group"}}}, 5))
        self.assertIsNone(owner_command({"message":{**m,"text":"/live"}}, 5))
    def test_lock(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "lock"
            with DriverLock(path):
                with self.assertRaises(BlockingIOError):
                    with DriverLock(path):
                        self.fail("second driver acquired lock")
            with DriverLock(path):
                pass
    def test_redaction_and_logs(self):
        with patch.dict(os.environ, {"GH_TOKEN":"actual-test-token"}):
            self.assertNotIn("actual-test-token", redact("actual-test-token"))
            self.assertNotIn("ghp_123456789", redact("ghp_123456789"))
            with tempfile.TemporaryDirectory() as tmp:
                p = Path(tmp)
                (p / "safe.log").write_text("actual-test-token")
                self.assertEqual(read_log(tmp, "safe.log"), "[redacted]")
                (p / "link.log").symlink_to(p / "safe.log")
                with self.assertRaises(OSError):
                    read_log(tmp, "link.log")
                with self.assertRaises(PermissionError):
                    read_log(tmp, "../secret.log")
                memory = Memory(p / "state")
                memory.write("note_test", "actual-test-token")
                self.assertEqual(memory.read()["note_test"], "[redacted]")
    def test_config(self):
        sample = Path(__file__).parents[1] / "teams.example.json"
        self.assertEqual(len(load_teams(sample)), 6)
        with tempfile.TemporaryDirectory() as tmp:
            data = json.loads(sample.read_text())
            data["team1"]["url"] = "https://chatgpt.com/c/" + PROTECTED
            path = Path(tmp) / "bad.json"
            path.write_text(json.dumps(data))
            with self.assertRaises(ValueError):
                load_teams(path)

class AsyncTests(unittest.IsolatedAsyncioTestCase):
    async def test_burst(self):
        events = Events()
        for i in range(1000):
            events.emit(("team","one"), "busy")
        events.emit(("team","one"), "reply_finished")
        self.assertEqual(events.queue.qsize(), 1)
        self.assertEqual(await events.next(), (("team","one"),"reply_finished"))
        events.emit(("team","one"), "reply_finished")
        self.assertTrue(events.queue.empty())
        events.emit(("team","one"), "busy")
        self.assertEqual(await events.next(), (("team","one"),"busy"))
    async def test_304(self):
        calls = []
        def mock(req):
            calls.append(req)
            if len(calls) == 1:
                return httpx.Response(200, headers={"ETag":'"abc"'}, json={"ok":1})
            self.assertEqual(req.headers["if-none-match"], '"abc"')
            return httpx.Response(304)
        async with httpx.AsyncClient(transport=httpx.MockTransport(mock)) as client:
            gh = GitHub(client, "test")
            self.assertEqual(await gh.get("/pulls/1"), await gh.get("/pulls/1"))
    async def test_fallback(self):
        calls = []
        def mock(req):
            calls.append(json.loads(req.content)["model"])
            if len(calls) == 1:
                return httpx.Response(503)
            if len(calls) == 2:
                raise httpx.ReadTimeout("timeout")
            if len(calls) == 3:
                return httpx.Response(503)
            return httpx.Response(200, json={"choices":[{"message":{"content":'{"tool":"done","args":{}}'}}]})
        async with httpx.AsyncClient(transport=httpx.MockTransport(mock)) as client:
            brain = Brain(client, "test")
            self.assertEqual(await brain.decide([]), {"tool":"done","args":{}})
        self.assertEqual(calls, list(MODELS))
    async def test_nonretry_http(self):
        calls = []
        def mock(req):
            calls.append(req)
            return httpx.Response(401)
        async with httpx.AsyncClient(transport=httpx.MockTransport(mock)) as client:
            with self.assertRaises(ServiceError):
                await Brain(client,"test").decide([])
        self.assertEqual(len(calls), 1)
