import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from kimi_agent.agent import Agent
from kimi_agent.core import Journal, Team, Burst
from kimi_agent.services import RemoteError
from kimi_agent import __main__ as cli


class RecoveryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "state"
        self.team = Team("T1", "11111111-1111-4111-8111-111111111111",
                         "CONTEXT01", "Profile 2", (7,))
        self.current = {"state": "reply_finished", "fingerprint": "old"}
        self.facts = {7: {"state": "open"}}

    def instance(self, shadow=False, healthy=True):
        browser = SimpleNamespace(teams={"T1": self.team}, shadow=shadow,
                                  paused=False, snapshot=AsyncMock(side_effect=lambda _: dict(self.current)),
                                  send=AsyncMock(return_value="sent_verified"))
        gh = SimpleNamespace(facts=self.facts, mapped={}, healthy=healthy)
        telegram = SimpleNamespace(notify=AsyncMock(), recovered=lambda _: None)
        brain = SimpleNamespace(complete=AsyncMock(return_value=("fixture", {"content": "no action"})))
        return Agent(browser, gh, telegram, brain, Journal(self.root), Burst(), "", {})

    async def test_first_launch_and_unchanged_restart_use_no_model(self):
        a = self.instance()
        await a.handle("T1", ["startup"])
        a.brain.complete.assert_not_awaited()
        b = self.instance()
        await b.handle("T1", ["startup", "github_ready"])
        b.brain.complete.assert_not_awaited()

    async def test_offline_reply_and_pr_changes_are_processed_once(self):
        await self.instance().handle("T1", ["startup"])
        self.current["fingerprint"] = "new"
        b = self.instance()
        await b.handle("T1", ["startup"])
        b.brain.complete.assert_awaited_once()
        c = self.instance()
        await c.handle("T1", ["startup"])
        c.brain.complete.assert_not_awaited()
        self.facts[7]["state"] = "closed"
        d = self.instance()
        await d.handle("T1", ["startup"])
        d.brain.complete.assert_awaited_once()

    async def test_unhealthy_github_does_not_consume_checkpoint(self):
        await self.instance().handle("T1", ["startup"])
        self.current["fingerprint"] = "new"
        b = self.instance(healthy=False)
        await b.handle("T1", ["startup"])
        b.brain.complete.assert_not_awaited()
        b.github.healthy = True
        await b.handle("T1", ["github_ready"])
        b.brain.complete.assert_awaited_once()

    async def test_model_failure_retried_only_on_restart_or_recovery_event(self):
        await self.instance().handle("T1", ["startup"])
        self.current["fingerprint"] = "new"
        b = self.instance()
        b.brain.complete.side_effect = RemoteError()
        await b.handle("T1", ["dom"])
        await b.handle("T1", ["dom"])
        b.brain.complete.assert_awaited_once()
        c = self.instance()
        await c.handle("T1", ["startup"])
        c.brain.complete.assert_awaited_once()

    async def test_generating_before_restart_catches_completion(self):
        self.current = {"state": "generating"}
        await self.instance().handle("T1", ["startup"])
        self.current = {"state": "reply_finished", "fingerprint": "new"}
        b = self.instance()
        await b.handle("T1", ["startup"])
        b.brain.complete.assert_awaited_once()

    async def test_uncertain_send_never_replayed_after_restart(self):
        await self.instance().handle("T1", ["startup"])
        self.current["fingerprint"] = "new"
        Journal(self.root).add("T1", "send_intent", fingerprint="new")
        b = self.instance()
        await b.handle("T1", ["startup"])
        b.brain.complete.assert_not_awaited()
        b.browser.send.assert_not_awaited()

    async def test_shadow_checkpoint_does_not_consume_live_event(self):
        await self.instance().handle("T1", ["startup"])
        await self.instance(shadow=True).handle("T1", ["startup"])
        self.current["fingerprint"] = "new"
        shadow = self.instance(shadow=True)
        await shadow.handle("T1", ["dom"])
        shadow.brain.complete.assert_awaited_once()
        restarted = self.instance(shadow=True)
        await restarted.handle("T1", ["startup"])
        restarted.brain.complete.assert_not_awaited()
        live = self.instance()
        await live.handle("T1", ["startup"])
        live.brain.complete.assert_awaited_once()

    async def test_provider_power_mode_explicitly_allows_listener(self):
        with patch.dict("os.environ", {"KIMI_HOST_POWER_MODE": "provider-managed"}), \
                patch.object(cli, "run", new_callable=AsyncMock) as run:
            await cli.run_on_grokbot(shadow=True, config="fixture.json")
            run.assert_awaited_once_with(shadow=True, config="fixture.json")
