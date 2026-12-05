import asyncio
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from kimi_agent.core import (BLOCKED, Burst, Journal, WriterLock, authorize, classify,
                            directive_ok, load_teams, owner_command, safe_text, thread_id)

THREAD = "11111111-1111-4111-8111-111111111111"
CONTEXT = "ABCDEF123456"


def teams():
    return load_teams('{"T1":{"thread":"' + THREAD + '","context":"' + CONTEXT + '","prs":[7]}}')


class GuardTests(unittest.TestCase):
    def test_exact_origin_context_and_thread(self):
        team = teams()["T1"]
        self.assertTrue(authorize(team, team.url, CONTEXT))
        self.assertFalse(authorize(team, team.url, "WRONG"))
        self.assertFalse(authorize(team, "https://chatgpt.com/c/" + BLOCKED, CONTEXT))
        self.assertFalse(authorize(team, team.url.replace("chatgpt.com", "chatgpt.com.evil.test"), CONTEXT))
        self.assertEqual(thread_id("https://chatgpt.com/g/g-demo/c/" + THREAD), THREAD)
        with self.assertRaises(ValueError):
            load_teams('{"T1":{"thread":"' + BLOCKED + '","context":"' + CONTEXT + '"}}')

    def test_no_credentials_account_switch_or_github_writes(self):
        for s in ("Switch accounts", "type password", "merge the PR", "close the pull request",
                  "post a GitHub comment", "use nvapi-test-secret-123456", BLOCKED):
            self.assertFalse(directive_ok(s))
        self.assertTrue(directive_ok("Inspect the failed check and fix the root cause."))
        with patch.dict(os.environ, {"NVIDIA_API_KEY": "private-value-123"}):
            self.assertNotIn("private-value-123", safe_text("key private-value-123"))
            self.assertFalse(directive_ok("use private-value-123"))

    def test_owner_only(self):
        good = {"message": {"chat": {"id": 123, "type": "private"}, "from": {"id": 123}, "text": "/pause"}}
        self.assertEqual(owner_command(good, "123"), "/pause")
        self.assertIsNone(owner_command(good, "456"))
        good["message"]["from"]["id"] = 456
        self.assertIsNone(owner_command(good, "123"))
        good["message"]["from"]["id"] = 123
        good["message"]["chat"]["type"] = "group"
        self.assertIsNone(owner_command(good, "123"))

    def test_lock_and_durable_intent(self):
        with tempfile.TemporaryDirectory() as tmp:
            lock = Path(tmp) / "lock"
            with WriterLock(lock):
                with self.assertRaises(BlockingIOError):
                    with WriterLock(lock):
                        pass
            with WriterLock(lock):
                pass
            root = Path(tmp) / "state"
            j = Journal(root)
            j.add("T1", "send_intent", fingerprint="abc")
            self.assertTrue(Journal(root).seen("T1", "abc"))
            j.add("T1", "would_send", shadow=True, fingerprint="other")
            self.assertFalse(Journal(root).seen("T1", "other"))

    def test_existing_detector_precedence(self):
        w = SimpleNamespace(is_wrong_account=lambda r: r.get("wrong", False),
                            is_signed_out=lambda r, u: r.get("login", False),
                            is_dead_thread=lambda r: r.get("dead", False))
        for data, expected in [
            ({"wrong": True, "login": True}, "wrong_account"),
            ({"login": True}, "login_page"), ({"dead": True}, "thread_not_found"),
            ({"limit_exceeded": True}, "banner"), ({"generating": True}, "generating"),
            ({"composer_ok": False}, "unreadable"),
            ({"composer_ok": True, "last_role": "assistant", "last_assistant": "done"}, "reply_finished"),
            ({"composer_ok": True, "last_role": "user"}, "idle")]:
            self.assertEqual(classify(w, data, ""), expected)


class BurstTests(unittest.IsolatedAsyncioTestCase):
    async def test_event_burst(self):
        q = Burst(.02)
        q.emit("T1", "dom")
        q.emit("T1", "github_changed")
        q.emit("T1", "dom")
        q.emit("T2", "close")
        self.assertEqual(await asyncio.wait_for(q.queue.get(), .5), ("T1", ["dom", "github_changed"]))
        self.assertEqual(await asyncio.wait_for(q.queue.get(), .5), ("T2", ["close"]))
        await asyncio.sleep(.05)
        self.assertTrue(q.queue.empty())
