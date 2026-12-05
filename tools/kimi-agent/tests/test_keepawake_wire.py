"""Exercise real UNIX FD transfer on a disposable, private D-Bus daemon.

No real login1 service, live browser, machine power settings or tokens are
used by this test. The host --host-check is a separate deployment gate.
"""
import asyncio
import contextlib
import os
import shutil
import unittest
from unittest.mock import patch

from dbus_next.aio import MessageBus
from dbus_next.service import ServiceInterface, method

from kimi_agent import keepawake as native


class FixtureLogind(ServiceInterface):
    def __init__(self, write_fd):
        super().__init__(native.MANAGER)
        self.write_fd = write_fd
        self.calls = []

    @method()
    def Inhibit(self, what: 's', who: 's', why: 's', mode: 's') -> 'h':
        self.calls.append((what, who, why, mode))
        return self.write_fd

    @method()
    def ListInhibitors(self) -> 'a(ssssuu)':
        return [[*args, os.getuid(), os.getpid()] for args in self.calls]


@unittest.skipUnless(shutil.which("dbus-daemon"), "disposable D-Bus daemon is not installed")
class NativeWireTests(unittest.IsolatedAsyncioTestCase):
    async def test_actual_fd_passed_and_kept_until_listener_exit(self):
        daemon = await asyncio.create_subprocess_exec(
            shutil.which("dbus-daemon"), "--session", "--nofork", "--print-address=1",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        server = None
        read_fd, write_fd = os.pipe()
        os.set_blocking(read_fd, False)
        try:
            address = (await asyncio.wait_for(daemon.stdout.readline(), 5)).decode().strip()
            self.assertTrue(address)
            server = await MessageBus(bus_address=address, negotiate_unix_fd=True).connect()
            fixture = FixtureLogind(write_fd)
            server.export(native.PATH, fixture)
            await server.request_name(native.LOGIN)
            with patch.dict(os.environ, {"DBUS_SYSTEM_BUS_ADDRESS": address}):
                async with native.keep_awake():
                    self.assertEqual(fixture.calls, [
                        (native.WHAT, native.WHO, native.WHY, "block")])
                    # The receiver owns another copy of the actual kernel FD.
                    # Release the fixture's original copy and test that the
                    # pipe is still held open by the supervisor.
                    os.close(write_fd)
                    write_fd = None
                    with self.assertRaises(BlockingIOError):
                        os.read(read_fd, 1)
                self.assertEqual(os.read(read_fd, 1), b"")
        finally:
            if server is not None:
                server.disconnect()
                with contextlib.suppress(Exception):
                    await server.wait_for_disconnect()
            if write_fd is not None:
                os.close(write_fd)
            os.close(read_fd)
            if daemon.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    daemon.terminate()
                await asyncio.wait_for(daemon.wait(), 5)
