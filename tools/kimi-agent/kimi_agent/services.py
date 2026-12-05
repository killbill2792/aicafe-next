import asyncio
import json
import httpx
from .core import MODELS, REPO, redact, owner_command

class ServiceError(Exception):
    pass

class Brain:
    def __init__(self, client, key, models=MODELS):
        self.client, self.key, self.models = client, key, models

    async def decide(self, messages):
        for model in self.models:
            try:
                r = await self.client.post(
                    "https://integrate.api.nvidia.com/v1/chat/completions",
                    headers={"Authorization": "Bearer " + self.key},
                    json={"model": model, "messages": messages, "temperature": 0,
                          "max_tokens": 600}, timeout=45)
            except httpx.TimeoutException:
                continue
            except httpx.HTTPError:
                raise ServiceError("Model connection failed") from None
            if r.status_code == 503:
                continue
            if r.status_code != 200:
                raise ServiceError("Model HTTP " + str(r.status_code))
            try:
                message = r.json()["choices"][0]["message"]["content"]
                return json.loads(message)
            except (KeyError, ValueError, IndexError, TypeError):
                raise ServiceError("Invalid model action") from None
        raise ServiceError("All configured models unavailable")

class GitHub:
    def __init__(self, client, token):
        self.client, self.token = client, token
        self.cache = {}
    async def get(self, path):
        headers = {"Authorization": "Bearer " + self.token,
                   "Accept": "application/vnd.github+json",
                   "X-GitHub-Api-Version": "2022-11-28"}
        if path in self.cache and self.cache[path][0]:
            headers["If-None-Match"] = self.cache[path][0]
        response = await self.client.get("https://api.github.com/repos/" + REPO + path,
                                         headers=headers, timeout=15)
        if response.status_code == 304:
            if path not in self.cache:
                raise ServiceError("304 without cache")
            return self.cache[path][1]
        if response.status_code != 200:
            raise ServiceError("GitHub HTTP " + str(response.status_code))
        data = response.json()
        self.cache[path] = (response.headers.get("ETag"), data)
        return data
    async def facts(self, pr):
        if type(pr) is not int or pr < 1:
            raise ValueError("Invalid PR")
        data = await self.get(f"/pulls/{pr}")
        sha = data["head"]["sha"]
        import re
        if not re.fullmatch(r"[0-9a-f]{40}", sha):
            raise ServiceError("Invalid head SHA")
        checks = []
        page = 1
        while True:
            result = await self.get(f"/commits/{sha}/check-runs?per_page=100&page={page}")
            batch = result["check_runs"]
            checks.extend({k: c.get(k) for k in ("name", "status", "conclusion")} for c in batch)
            if len(batch) < 100:
                break
            page += 1
        statuses = await self.get(f"/commits/{sha}/status")
        return {"pr": pr, "sha": sha, "state": data["state"], "draft": data["draft"],
                "merged": data["merged"], "checks": checks,
                "combined_status": statuses.get("state")}
    async def poll(self, prs, events):
        while True:
            for pr in prs:
                try:
                    events.emit(("github", pr), await self.facts(pr))
                except (ServiceError, httpx.HTTPError, ValueError, KeyError):
                    events.emit(("github", pr), {"error": "GitHub facts unavailable"})
            await asyncio.sleep(12)

class Telegram:
    def __init__(self, client, token, owner):
        self.client, self.token, self.owner = client, token, owner
    async def call(self, method, data):
        try:
            r = await self.client.post(
                "https://api.telegram.org/bot" + self.token + "/" + method,
                json=data, timeout=40)
            if r.status_code != 200 or not r.json().get("ok"):
                raise ServiceError("Telegram request failed")
            return r.json()["result"]
        except (httpx.HTTPError, ValueError, KeyError):
            raise ServiceError("Telegram request failed") from None
    async def send(self, text):
        await self.call("sendMessage", {"chat_id": self.owner, "text": redact(text)[:500]})
    async def listen(self, events, memory):
        offset = int(memory.read().get("telegram_offset", "0"))
        while True:
            updates = await self.call("getUpdates", {"offset": offset, "timeout": 30,
                                      "allowed_updates": ["message"]})
            for update in updates:
                offset = max(offset, update["update_id"] + 1)
                memory.write("telegram_offset", str(offset))
                cmd = owner_command(update, self.owner)
                if cmd:
                    # Distinct command updates must not be coalesced.
                    events.emit(("owner", update["update_id"]), cmd)
