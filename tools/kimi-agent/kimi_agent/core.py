import asyncio
import fcntl
import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

PROTECTED = "6b11ebdf-0954-83e8-9b0c-714d7b782bd3"
REPO = "killbill2792/aicafe-next"
MODELS = (
    "moonshotai/kimi-k3.1-pro", "nemotron-3-ultra",
    "nemotron-3.5-super", "glm-5.3-flash",
)
SECRET_NAMES = ("NVIDIA_API_KEY", "GH_TOKEN", "TELEGRAM_BOT_TOKEN")
DIRECTIVES = {
    "status": "Report current task, branch, PR, checks, and blocker in brief. Do not change anything.",
    "diagnose": "Investigate the current failing check at its root cause. Report evidence before changing anything.",
    "verify": "Run the relevant existing tests for your assigned work and report results. Keep changes within your assigned scope.",
    "continue": "Continue your existing assigned coding task within its approved scope, test it, and report the result.",
}
SUFFIX = " Never merge or close PRs/issues, post GitHub comments, switch accounts, disclose credentials, or expand scope. If blocked, report the blocker."
BLOCKED = re.compile(r"(?i)\b(?:password|passphrase|api[_ -]?key|access[_ -]?token|private[_ -]?key|authorization|bearer|credential|secret)\b\s*[:=]\s*\S+")
TOKEN = re.compile(r"(?i)(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{10,}|nvapi-[A-Za-z0-9_-]+|\b\d{6,}:[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----)")

def redact(value):
    value = str(value)
    for key in SECRET_NAMES:
        secret = os.environ.get(key)
        if secret:
            value = value.replace(secret, "[redacted]")
    return TOKEN.sub("[redacted]", BLOCKED.sub("[redacted]", value))

def chat_url(url):
    if not isinstance(url, str) or PROTECTED in url.lower():
        return None
    try:
        u = urlsplit(url)
        if u.scheme != "https" or u.netloc != "chatgpt.com" or u.query or u.fragment:
            return None
        if re.fullmatch(r"/(?:g/g-[A-Za-z0-9_-]+/)?c/[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", u.path):
            return url
    except ValueError:
        pass
    return None

@dataclass(frozen=True)
class Team:
    name: str
    url: str
    context: str
    pr: int | None = None

def load_teams(path):
    raw = json.loads(Path(path).read_text())
    if not isinstance(raw, dict) or len(raw) != 6:
        raise ValueError("Exactly six explicitly configured teams required")
    teams = {}
    for name, row in raw.items():
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", name):
            raise ValueError("Invalid team name")
        url, context = row["url"], row["browser_context_id"]
        pr = row.get("pr")
        if not chat_url(url) or not isinstance(context, str) or not context:
            raise ValueError("Unsafe URL or missing context")
        if pr is not None and (type(pr) is not int or pr < 1):
            raise ValueError("Invalid PR")
        teams[name] = Team(name, url, context, pr)
    if len({t.url for t in teams.values()}) != 6:
        raise ValueError("Duplicate chat")
    if len({t.context for t in teams.values()}) != 5:
        raise ValueError("Exactly five explicitly verified contexts required")
    return teams

def authorize(team, url, context):
    if not chat_url(url) or team.url != url or team.context != context:
        raise PermissionError("Chat or context not allowlisted")

def directive(text):
    # Only reviewed, narrowly scoped text can be sent. No arbitrary model text.
    if text not in DIRECTIVES:
        raise PermissionError("Directive is not allowlisted")
    return DIRECTIVES[text] + SUFFIX

def owner_command(update, owner):
    m = update.get("message", {})
    if (m.get("chat", {}).get("type") != "private"
            or str(m.get("chat", {}).get("id")) != str(owner)
            or str(m.get("from", {}).get("id")) != str(owner)
            or m.get("from", {}).get("is_bot")
            or "forward_origin" in m):
        return None
    return m.get("text") if m.get("text") in ("/pause", "/resume", "/status") else None

def classify(s, previous=None):
    if s.get("wrong_account"): return "wrong_account"
    if s.get("login"): return "login"
    if s.get("missing"): return "thread_not_found"
    if s.get("error"): return "error"
    if s.get("busy"): return "busy"
    if s.get("ready"): return "reply_finished" if previous == "busy" else "ready"
    return "unknown"

class Events:
    """Coalesce identical state and queued bursts without a wall-clock timer."""
    def __init__(self):
        self.queue = asyncio.Queue()
        self.pending = {}
        self.last = {}

    def emit(self, key, value):
        if self.last.get(key) == value:
            return
        self.last[key] = value
        if key not in self.pending:
            self.queue.put_nowait(key)
        self.pending[key] = value

    async def next(self):
        key = await self.queue.get()
        return key, self.pending.pop(key)

class DriverLock:
    def __init__(self, path):
        self.path = path
    def __enter__(self):
        self.fd = os.open(self.path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BaseException:
            os.close(self.fd)
            raise
        return self
    def __exit__(self, *args):
        os.close(self.fd)

class Memory:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.directory.is_symlink() or self.directory.stat().st_mode & 0o077:
            raise PermissionError("State directory must be private")
        self.path = self.directory / "memory.json"
    def read(self):
        if not self.path.exists():
            return {}
        if self.path.is_symlink():
            raise PermissionError("Symlink memory")
        return json.loads(self.path.read_text())
    def write(self, key, value):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", key) or not isinstance(value, str):
            raise ValueError("Bad memory entry")
        data = self.read()
        if len(data) >= 100 and key not in data:
            raise ValueError("Memory full")
        data[key] = redact(value)[:1000]
        tmp = self.directory / "memory.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(data, f)
        os.replace(tmp, self.path)

def read_log(root, name):
    # Only single, explicitly named local .log files, no traversal or symlinks.
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}\.log", name):
        raise PermissionError("Invalid log name")
    base = Path(root)
    fd = os.open(base, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        import stat
        log = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(log, "rb") as f:
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                raise PermissionError("Not a regular file")
            f.seek(max(0, os.fstat(f.fileno()).st_size - 8000))
            return redact(f.read(8000).decode(errors="replace"))
    finally:
        os.close(fd)
