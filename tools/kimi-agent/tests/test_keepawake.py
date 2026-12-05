import asyncio
import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from dbus_next import BusType, MessageType
from kimi_agent import keepawake as native
from kimi_agent import __main__ as cli


def reply(signature, body, fds=()):
    return SimpleNamespace(message_type=MessageType.METHOD_RETURN,
                           signature=signature, body=body, unix_fds=list(fds))


def active_lock():
    return [native.WHAT, native.WHO, native.WHY, "block", os.getuid(), os.getpid()]


class NativeInhibitorTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.reader, self.writer = os.pipe()
        os.set_blocking(self.reader, False)
        self.addCleanup(os.close, self.reader)
        self.addCleanup(self.close_writer)

    def close_writer(self):
        try:
            os.close(self.writer)
        except OSError:
            pass

    def fake_bus(self, responses):
        bus = SimpleNamespace(connect=AsyncMock(), call=AsyncMock(side_effect=responses),
                              disconnect=lambda: None)
        return bus

    async def test_native_call_and_lock_lifetime(self):
        bus = self.fake_bus([reply("h", [0], [self.writer]),
                             reply("a(ssssuu)", [[active_lock()]])])
        with patch.object(native, "MessageBus", return_value=bus) as factory:
            async with native.keep_awake():
                factory.assert_called_once_with(bus_type=BusType.SYSTEM, negotiate_unix_fd=True)
                inhibit, verify = [c.args[0] for c in bus.call.await_args_list]
                self.assertEqual(inhibit.destination, native.LOGIN)
                self.assertEqual(inhibit.member, "Inhibit")
                self.assertEqual(inhibit.signature, "ssss")
                self.assertEqual(inhibit.body, ["idle:sleep", native.WHO, native.WHY, "block"])
                self.assertEqual(verify.member, "ListInhibitors")
                self.assertFalse(os.get_inheritable(self.writer))
                with self.assertRaises(BlockingIOError):
                    os.read(self.reader, 1)
                await asyncio.sleep(0)
                with self.assertRaises(BlockingIOError):
                    os.read(self.reader, 1)
        self.assertEqual(os.read(self.reader, 1), b"")

    async def test_wrong_pid_and_delay_lock_rejected_and_released(self):
        row = active_lock()
        row[3] = "delay"
        row[5] += 1
        bus = self.fake_bus([reply("h", [0], [self.writer]),
                             reply("a(ssssuu)", [[row]])])
        with patch.object(native, "MessageBus", return_value=bus):
            with self.assertRaises(native.KeepAwakeError):
                async with native.keep_awake():
                    self.fail("unverified lock accepted")
        self.assertEqual(os.read(self.reader, 1), b"")

    async def test_malformed_fd_rejected_without_leak(self):
        bus = self.fake_bus([reply("h", [1], [self.writer])])
        with patch.object(native, "MessageBus", return_value=bus):
            with self.assertRaises(native.KeepAwakeError):
                await native.acquire()
        self.assertEqual(os.read(self.reader, 1), b"")

    async def test_service_pause_and_failure_do_not_drop_lock_early(self):
        entered = asyncio.Event()
        finish = asyncio.Event()
        bus = self.fake_bus([reply("h", [0], [self.writer]),
                             reply("a(ssssuu)", [[active_lock()]])])
        async def runtime(**kwargs):
            entered.set()
            await finish.wait()
            raise RuntimeError("simulated event-source failure")
        with patch.object(native, "MessageBus", return_value=bus), patch.object(cli, "run", runtime):
            task = asyncio.create_task(cli.run_on_grokbot(shadow=True, config="fixture.json"))
            await asyncio.wait_for(entered.wait(), 1)
            with self.assertRaises(BlockingIOError):
                os.read(self.reader, 1)
            finish.set()
            with self.assertRaises(RuntimeError):
                await task
        self.assertEqual(os.read(self.reader, 1), b"")

    async def test_permission_failure_never_starts_listener(self):
        bus = self.fake_bus([SimpleNamespace(message_type=MessageType.ERROR)])
        with patch.object(native, "MessageBus", return_value=bus), patch.object(cli, "run", new_callable=AsyncMock) as run:
            with self.assertRaises(native.KeepAwakeError):
                await cli.run_on_grokbot(shadow=False)
            run.assert_not_awaited()

    async def test_cancellation_releases_fd(self):
        entered = asyncio.Event()
        bus = self.fake_bus([reply("h", [0], [self.writer]),
                             reply("a(ssssuu)", [[active_lock()]])])
        async def service():
            async with native.keep_awake():
                entered.set()
                await asyncio.Future()
        with patch.object(native, "MessageBus", return_value=bus):
            task = asyncio.create_task(service())
            await asyncio.wait_for(entered.wait(), 1)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertEqual(os.read(self.reader, 1), b"")
