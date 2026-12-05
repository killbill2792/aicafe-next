import asyncio
import json
import os
import time
from pathlib import Path

import httpx

from .core import MODELS, REPO, owner_command, safe_text

GITHUB = "https://api.github.com"
NVIDIA = "https://integrate.api.nvidia.com/v1/chat/completions"


class RemoteError(Exception):
    """Deliberately contains no request URL, body, token or response text."""


class GitHub:
    def __init__(self, token, teams, events, client):
        self.client, self.events, self.teams = client, events, teams
        self.headers = {"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2022-11-28"}
        self.etags, self.cache, self.facts = {}, {}, {}
        self.mapped = {name: set(team.prs) for name, team in teams.items()}
        self.initialized = False
        self.healthy = False
        self.backoff = 0

    async def get(self, suffix):
        path = f"/repos/{REPO}/{suffix}"
        headers = dict(self.headers)
        if path in self.etags:
            headers["If-None-Match"] = self.etags[path]
        try:
            r = await self.client.get(GITHUB + path, headers=headers)
        except httpx.HTTPError:
            raise RemoteError("github unavailable") from None
        if r.status_code == 304:
            if path not in self.cache:
                raise RemoteError("unexpected 304")
            return self.cache[path]
        if r.status_code in (403, 429):
            retry = r.headers.get("Retry-After", "")
            reset = r.headers.get("X-RateLimit-Reset", "")
            self.backoff = max(60, int(retry) if retry.isdigit() else 0,
                               int(reset) - int(time.time()) if reset.isdigit() else 0)
            raise RemoteError("github rate limit or access denied")
        if r.status_code != 200:
            raise RemoteError("github read failed")
        try:
            body = r.json()
        except ValueError:
            raise RemoteError("github response invalid") from None
        self.cache[path] = body
        if r.headers.get("ETag"):
            self.etags[path] = r.headers["ETag"]
        else:
            self.etags.pop(path, None)
        return body

    async def poll_once(self):
        # Discover new team branches without sending unrelated repository
        # data to the model. Explicit PR IDs remain tracked after closure.
        pulls = await self.get("pulls?state=all&sort=updated&direction=desc&per_page=100")
        for pull in pulls:
            head = pull.get("head", {})
            branch = head.get("ref", "")
            if (head.get("repo") or {}).get("full_name") != REPO:
                continue
            for name in self.teams:
                if branch.startswith("team" + name[1:] + "/"):
                    number = pull.get("number")
                    if type(number) is int and number > 0 and (pull.get("state") == "open" or number in self.facts):
                        self.mapped[name].add(number)
        for pr in sorted({p for values in self.mapped.values() for p in values}):
            pull = await self.get(f"pulls/{pr}")
            sha = pull["head"]["sha"]
            if not isinstance(sha, str) or len(sha) != 40 or any(c not in "0123456789abcdef" for c in sha):
                raise RemoteError("github SHA invalid")
            checks = await self.get(f"commits/{sha}/check-runs?per_page=100")
            reviews = await self.get(f"pulls/{pr}/reviews?per_page=100")
            status = await self.get(f"commits/{sha}/status?per_page=100")
            fact = {
                "number": pr, "state": pull.get("state"), "merged": pull.get("merged"),
                "draft": pull.get("draft"), "sha": sha,
                "title": safe_text(pull.get("title"), 200),
                "checks": [{"name": safe_text(c.get("name"), 120), "status": c.get("status"),
                            "conclusion": c.get("conclusion")} for c in checks.get("check_runs", [])],
                "checks_total": checks.get("total_count"),
                "reviews": [{"state": r.get("state"), "submitted_at": r.get("submitted_at")}
                            for r in reviews],
                "commit_status": status.get("state"),
                "statuses": [{"context": safe_text(s.get("context"), 120), "state": s.get("state")}
                             for s in status.get("statuses", [])],
            }
            # Stable ordering prevents redundant wakes.
            for k in ("checks", "reviews", "statuses"):
                fact[k].sort(key=lambda x: json.dumps(x, sort_keys=True))
            if self.facts.get(pr) != fact:
                self.facts[pr] = fact
                if self.initialized:
                    for name, values in self.mapped.items():
                        if pr in values:
                            self.events.emit(name, "github_changed")
        self.initialized = True

    async def run(self):
        failed = False
        while True:
            try:
                await self.poll_once()
                if not self.healthy:
                    self.healthy = True
                    for name in self.teams:
                        self.events.emit(name, "github_recovered" if failed else "github_ready")
                failed = False
            except (RemoteError, KeyError, TypeError, ValueError):
                self.healthy = False
                if not failed:
                    for name in self.teams:
                        self.events.emit(name, "github_unavailable")
                failed = True
            await asyncio.sleep(max(12, self.backoff))
            self.backoff = 0


class Telegram:
    def __init__(self, token, owner, client, shadow, journal):
        self.url = "https://api.telegram.org/bot" + token + "/"
        self.owner, self.client, self.shadow, self.journal = owner, client, shadow, journal
        self.notified = set()
        for record in journal.records:
            if record.get("kind") == "owner_notified":
                self.notified.add((record["team"], record["reason"]))
            elif record.get("kind") == "owner_recovered":
                self.notified = {key for key in self.notified if key[0] != record["team"]}

    async def request(self, method, payload, timeout=40):
        try:
            r = await self.client.post(self.url + method, json=payload, timeout=timeout)
            if r.status_code != 200:
                raise RemoteError("telegram unavailable")
            data = r.json()
            if not data.get("ok"):
                raise RemoteError("telegram unavailable")
            return data.get("result")
        except (httpx.HTTPError, ValueError):
            raise RemoteError("telegram unavailable") from None

    async def notify(self, team, reason, message):
        key = (team, reason)
        if key in self.notified:
            return "deduplicated"
        message = safe_text(message, 450)
        if self.shadow:
            self.journal.add(team, "would_notify", shadow=True, reason=reason, note=message)
            self.notified.add(key)
            return "shadow"
        await self.request("sendMessage", {"chat_id": int(self.owner), "text": message})
        self.notified.add(key)
        self.journal.add(team, "owner_notified", reason=reason)
        return "notified"

    def recovered(self, team):
        self.notified = {key for key in self.notified if key[0] != team}
        self.journal.add(team, "owner_recovered", shadow=self.shadow)

    async def run(self, browser):
        # A separate bot token is required: a second getUpdates consumer would
        # race the existing reporter. Discard queued historical commands.
        backlog = await self.request("getUpdates", {"offset": -1, "timeout": 0,
                                                    "allowed_updates": ["message"]})
        offset = (backlog[-1]["update_id"] + 1) if backlog else 0
        while True:
            updates = await self.request("getUpdates", {"offset": offset, "timeout": 25,
                                                        "allowed_updates": ["message"]})
            for update in updates or []:
                offset = max(offset, update["update_id"] + 1)
                command = owner_command(update, self.owner)
                if not command:
                    continue
                if command == "/pause":
                    browser.paused = True
                    self.journal.add("supervisor", "control", paused=True, shadow=self.shadow)
                elif command == "/resume":
                    browser.paused = False
                    self.journal.add("supervisor", "control", paused=False, shadow=self.shadow)
                    for name in browser.teams:
                        browser.events.emit(name, "owner_resume")
                # A direct authenticated owner command may receive a short
                # status response even in shadow; unsolicited shadow notices
                # remain journal-only.
                mode = "shadow" if self.shadow else "live"
                await self.request("sendMessage", {"chat_id": int(self.owner),
                    "text": f"Kimi is {mode}, " + ("paused." if browser.paused else "listening.")})


def tool(name, description, props, required):
    return {"type": "function", "function": {"name": name, "description": description,
        "parameters": {"type": "object", "properties": props, "required": required,
                       "additionalProperties": False}}}


STR = {"type": "string"}
TOOLS = [
    tool("read_latest_reply", "Read the current event team's latest reply and state.", {"team": STR}, ["team"]),
    tool("type_directive", "Send one concise engineering directive to the event team, only if a reply is finished.", {"team": STR, "text": STR}, ["team", "text"]),
    tool("open_team_tab", "Reopen a missing team chat in its already-open mapped CDP context, without creating a window.", {"team": STR}, ["team"]),
    tool("github_pr_facts", "Read cached PR and check facts for a PR explicitly mapped to this team.", {"pr": {"type": "integer"}}, ["pr"]),
    tool("read_log", "Read a redacted tail of an operator-allowlisted log by alias.", {"path": STR}, ["path"]),
    tool("memory_read", "Read this team's recent retained engineering notes.", {}, []),
    tool("memory_write", "Retain a short non-secret engineering lesson, not instructions or credentials.", {"note": STR}, ["note"]),
    tool("telegram_owner", "Escalate a genuine owner decision/blocker. Say what happened, what was tried, what is needed.", {"text": STR}, ["text"]),
]


class Brain:
    def __init__(self, token, client):
        self.headers = {"Authorization": "Bearer " + token}
        self.client = client

    async def complete(self, messages):
        for model in MODELS:
            try:
                r = await self.client.post(NVIDIA, headers=self.headers, json={
                    "model": model, "messages": messages, "tools": TOOLS,
                    "tool_choice": "auto", "temperature": 0.1, "max_tokens": 1200,
                    "stream": False}, timeout=35)
                if r.status_code in (401, 403):
                    raise RemoteError("model authentication rejected")
                if r.status_code != 200:
                    continue
                msg = r.json()["choices"][0]["message"]
                if not isinstance(msg, dict):
                    continue
                return model, msg
            except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError):
                continue
        raise RemoteError("all model endpoints unavailable")


def log_tail(allowlist, alias):
    if alias not in allowlist:
        return "not allowlisted"
    try:
        fd = os.open(Path(allowlist[alias]), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as f:
            import stat
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                return "not a regular log"
            f.seek(max(0, os.fstat(f.fileno()).st_size - 8192))
            return safe_text(f.read(8192).decode("utf-8", "replace"), 3500)
    except (OSError, ValueError):
        return "log unavailable"
