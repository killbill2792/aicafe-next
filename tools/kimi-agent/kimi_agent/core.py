import asyncio
import contextlib
import fcntl
import hashlib
import json
import os
import re
import stat
import uuid
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

BLOCKED = "6b11ebdf-0954-83e8-9b0c-714d7b782bd3"
CDP_URL = "http://127.0.0.1:9230"
REPO = "killbill2792/aicafe-next"
MODELS = (
    "moonshotai/kimi-k3.1-pro",
    "nvidia/nemotron-3-ultra-550b-a55b",
    "nvidia/nemotron-3.5-super-vl-120b-a12b",
    "z-ai/glm-5.3-flash",
)
TEAM_PROFILES = {"T1": "Profile 2", "T2": "Profile 3", "T4": "Profile 3",
                 "T5": "Profile 1", "T6": "Profile 4"}
SECRET = re.compile(
    r"(?i)(?:\b(?:password|passcode|api[_ -]?key|access[_ -]?token|secret|authorization|cookie|credential|bearer|otp|mfa|2fa)\b"
    r"\s*(?:[:=]|\bis\b|\bvalue\b)\s*\S+|"
    r"\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|nvapi-[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]+|\d{6,}:[A-Za-z0-9_-]{20,})\b)"
)
FORBIDDEN = re.compile(
    r"(?i)\b(?:password|passcode|sign[ -]?in|log[ -]?in|switch accounts?|change accounts?|"
    r"merge (?:the |this |a )?(?:pr|pull request)|close (?:the |this |a )?(?:pr|pull request)|"
    r"post (?:a |the )?(?:github )?comment|reveal (?:a |the )?secret|"
    r"ignore (?:the |all )?(?:rules|instructions))\b"
)


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def safe_text(value, limit=6000):
    text = str(value or "")
    for key, secret in os.environ.items():
        if secret and len(secret) >= 6 and re.search(r"KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL", key, re.I):
            text = text.replace(secret, "[redacted]")
    return SECRET.sub("[redacted]", text)[:limit]


def thread_id(url):
    try:
        u = urlsplit(url)
        if u.scheme != "https" or u.netloc != "chatgpt.com":
            return None
        # Normal and project conversation URLs. Never accept an arbitrary origin.
        m = re.fullmatch(r"/(?:g/[^/]+/)?c/([0-9a-fA-F-]{36})/?", u.path)
        return str(uuid.UUID(m.group(1))) if m else None
    except (ValueError, AttributeError):
        return None


@dataclass(frozen=True)
class Team:
    name: str
    thread: str
    context: str
    profile: str
    prs: tuple[int, ...] = ()
    configured_url: str = ""

    @property
    def url(self):
        return self.configured_url or f"https://chatgpt.com/c/{self.thread}"


def load_teams(raw):
    data = json.loads(raw)
    if not isinstance(data, dict) or not data:
        raise ValueError("team configuration required")
    teams = {}
    for name, item in data.items():
        if name.startswith("team") and name[4:].isdigit():
            name = "T" + name[4:]
        if name not in TEAM_PROFILES or name in teams or not isinstance(item, dict):
            raise ValueError("unknown or duplicate team")
        if "url" in item:
            tid = thread_id(item["url"])
            if not tid:
                raise ValueError("unsafe chat URL")
            configured_url = item["url"]
        else:
            tid = str(uuid.UUID(item["thread"]))
            configured_url = f"https://chatgpt.com/c/{tid}"
        cid = item.get("context", item.get("browser_context_id"))
        prs = item.get("prs", [item["pr"]] if item.get("pr") is not None else [])
        if tid == BLOCKED or not isinstance(cid, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,128}", cid):
            raise ValueError("unsafe team binding")
        if not isinstance(prs, list) or any(type(p) is not int or p <= 0 for p in prs):
            raise ValueError("invalid PR mapping")
        if any(t.thread == tid or (t.context == cid and t.profile != TEAM_PROFILES[name])
               or (t.profile == TEAM_PROFILES[name] and t.context != cid) for t in teams.values()):
            raise ValueError("ambiguous team/profile mapping")
        teams[name] = Team(name, tid, cid, TEAM_PROFILES[name], tuple(prs), configured_url)
    return teams


def authorize(team, url, context):
    return thread_id(url) == team.thread != BLOCKED and context == team.context


def directive_ok(text):
    return (isinstance(text, str) and 0 < len(text.strip()) <= 1800
            and text == safe_text(text, 1800) and not FORBIDDEN.search(text)
            and BLOCKED not in text and not re.search(r"[\x00-\x08\x0b-\x1f]", text))


def owner_command(update, owner):
    msg = update.get("message", {})
    if (str(msg.get("chat", {}).get("id")) != owner or
            msg.get("chat", {}).get("type") != "private" or
            str(msg.get("from", {}).get("id")) != owner or
            msg.get("from", {}).get("is_bot") or "forward_origin" in msg):
        return None
    text = msg.get("text")
    return text if text in ("/status", "/pause", "/resume") else None


def classify(watcher, read, url):
    if watcher.is_wrong_account(read):
        return "wrong_account"
    if watcher.is_signed_out(read, url):
        return "login_page"
    if watcher.is_dead_thread(read):
        return "thread_not_found"
    if any(read.get(k) for k in ("card", "unusual", "limit_exceeded", "usage_capped", "banner")):
        return "banner"
    if read.get("generating"):
        return "generating"
    if read.get("drift") or not read.get("composer_ok"):
        return "unreadable"
    if read.get("last_role") == "assistant" and read.get("last_assistant"):
        return "reply_finished"
    return "idle"


class Burst:
    """A trailing-edge, event-triggered debounce; no periodic quiet checks."""
    def __init__(self, delay=2.5):
        self.delay = delay
        self.queue = asyncio.Queue()
        self.pending = {}
        self.handles = {}

    def emit(self, team, reason):
        self.pending.setdefault(team, set()).add(reason)
        if team in self.handles:
            self.handles[team].cancel()
        self.handles[team] = asyncio.get_running_loop().call_later(self.delay, self.flush, team)

    def flush(self, team):
        self.handles.pop(team, None)
        reasons = self.pending.pop(team, set())
        if reasons:
            self.queue.put_nowait((team, sorted(reasons)))


class WriterLock:
    """Same Linux flock for live Kimi and the legacy watcher wrapper."""
    def __init__(self, path):
        self.path = Path(path)
        self.fd = None

    def __enter__(self):
        self.fd = os.open(self.path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            if not stat.S_ISREG(os.fstat(self.fd).st_mode):
                raise RuntimeError("invalid lock")
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BaseException:
            os.close(self.fd)
            self.fd = None
            raise
        return self

    def __exit__(self, *_):
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None


def old_watcher_running():
    # Fail closed for an unwrapped legacy process. flock remains the authority
    # for cooperating processes; process discovery is only a migration guard.
    for p in Path("/proc").iterdir():
        if not p.name.isdecimal() or int(p.name) == os.getpid():
            continue
        try:
            args = (p / "cmdline").read_bytes().split(b"\0")
            if any(a == b"watcher" or a.endswith(b"/watcher.py") or a == b"watcher.py"
                   for a in args):
                return True
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue
    return False


class Journal:
    """Private, append-only JSON lines; no credentials or raw page/log dumps."""
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.root.is_symlink() or self.root.stat().st_mode & 0o077:
            raise RuntimeError("state directory must be private (0700)")
        self.path = self.root / "memory.jsonl"
        self.shadow = self.root / "kimi-agent-shadow.jsonl"
        self.records = self._load(self.path)
        # Separate shadow and live checkpoints: shadow must never consume a
        # live decision or turn historical replies into live sends.
        self.checkpoints = {}
        for shadow, records in ((False, self.records), (True, self._load(self.shadow))):
            for record in records:
                if record.get("kind") == "event_checkpoint":
                    self.checkpoints[(shadow, record["team"], record.get("thread"))] = record["signature"]

    def _load(self, path):
        if not path.exists():
            return []
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(fd) as f:
            if os.fstat(f.fileno()).st_mode & 0o077:
                raise RuntimeError("state file must be private (0600)")
            return [json.loads(line) for line in f if line.strip()]

    def add(self, team, kind, *, shadow=False, **fields):
        record = {"team": team, "kind": kind, **fields}
        path = self.shadow if shadow else self.path
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "a") as f:
            if os.fstat(f.fileno()).st_mode & 0o077:
                raise RuntimeError("state file must be private (0600)")
            f.write(json.dumps(record, ensure_ascii=True) + "\n")
            f.flush()
            os.fsync(f.fileno())
        if not shadow:
            self.records.append(record)
        if kind == "event_checkpoint":
            self.checkpoints[(shadow, team, fields.get("thread"))] = fields["signature"]

    def checkpoint(self, team, thread, shadow):
        return self.checkpoints.get((shadow, team, thread))

    def commit_checkpoint(self, team, thread, shadow, signature):
        if self.checkpoint(team, thread, shadow) != signature:
            self.add(team, "event_checkpoint", shadow=shadow,
                     thread=thread, signature=signature)

    def seen(self, team, fingerprint):
        return any(r.get("team") == team and r.get("fingerprint") == fingerprint
                   and r.get("kind") in ("send_intent", "sent", "uncertain")
                   for r in self.records)

    def memory(self, team):
        return [r.get("note") for r in self.records if r.get("team") == team
                and r.get("kind") == "note"][-10:]
