"""Host-native Linux power inhibitor; never synthesizes desktop activity."""
import asyncio
import contextlib
import os

from dbus_next import BusType, Message, MessageType
from dbus_next.aio import MessageBus

LOGIN = "org.freedesktop.login1"
PATH = "/org/freedesktop/login1"
MANAGER = LOGIN + ".Manager"
WHO = "Grokbot Kimi"
WHY = "Keep the engineering supervisor host awake while the service runs"
WHAT = "idle:sleep"


class KeepAwakeError(RuntimeError):
    """Public error without D-Bus payloads, paths or credentials."""


def _request(member, signature="", body=None):
    return Message(destination=LOGIN, path=PATH, interface=MANAGER,
                   member=member, signature=signature, body=body or [])


async def _call(bus, member, signature="", body=None):
    response = await asyncio.wait_for(bus.call(_request(member, signature, body)), 10)
    if response is None or response.message_type != MessageType.METHOD_RETURN:
        raise KeepAwakeError("native power inhibitor request failed")
    return response


async def acquire():
    """Obtain and verify the real logind FD. Ownership transfers to caller."""
    bus = None
    fds = []
    retained = None
    try:
        bus = MessageBus(bus_type=BusType.SYSTEM, negotiate_unix_fd=True)
        await asyncio.wait_for(bus.connect(), 10)
        response = await _call(bus, "Inhibit", "ssss", [WHAT, WHO, WHY, "block"])
        fds.extend(response.unix_fds)
        if (response.signature != "h" or len(response.body) != 1 or
                type(response.body[0]) is not int or response.body[0] < 0 or
                response.body[0] >= len(fds)):
            raise KeepAwakeError("native power inhibitor did not return a lock")
        fd = fds[response.body[0]]
        os.fstat(fd)
        os.set_inheritable(fd, False)

        listing = await _call(bus, "ListInhibitors")
        # The service itself must hold both idle and sleep inhibition. Merely
        # seeing an unrelated existing lock (or a delay lock) is not proof.
        if (listing.signature != "a(ssssuu)" or len(listing.body) != 1 or
                not any(set(what.split(":")) >= {"idle", "sleep"} and
                        who == WHO and why == WHY and mode == "block" and
                        uid == os.getuid() and pid == os.getpid()
                        for what, who, why, mode, uid, pid in listing.body[0])):
            raise KeepAwakeError("native power inhibitor was not verified")
        retained = fd
        return fd
    except asyncio.CancelledError:
        raise
    except Exception:
        raise KeepAwakeError("Grokbot host sleep/idle inhibitor unavailable; check logind and service permissions") from None
    finally:
        # logind's lock lifetime is the FD, not the D-Bus connection. No
        # background heartbeat, process or desktop activity is required.
        for fd in set(fds):
            if fd != retained:
                with contextlib.suppress(OSError):
                    os.close(fd)
        if bus is not None:
            with contextlib.suppress(Exception):
                bus.disconnect()


@contextlib.asynccontextmanager
async def keep_awake():
    fd = await acquire()
    try:
        yield
    finally:
        os.close(fd)
