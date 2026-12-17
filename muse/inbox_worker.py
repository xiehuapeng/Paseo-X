"""Read only bound Muse cloud sessions. The Paseo plugin owns timeline delivery."""
import argparse
import asyncio
import json
import logging
import os
import re
import sys
import time
from pathlib import Path

here = Path(__file__).resolve().parent
sys.path.insert(0, str((here / "adapter" if (here / "adapter").is_dir() else here) / "src"))

from museai_acp import cli, transport  # noqa: E402
from museai_acp.inbox_events import digest, identity, scan  # noqa: E402
from museai_acp.paseo_cloud import render, save_media  # noqa: E402


def read(path):
    return json.loads(path.read_text("utf-8-sig"))


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def bindings(home, sessions):
    shelf = home / "sidebar-state-v2.json"
    hidden = {row["id"] for row in read(shelf) if row["kind"] == "agent"} if shelf.exists() else set()
    for path in (home / "agents").rglob("*.json"):
        a = read(path)
        if a.get("provider") != "museai" or a["id"] in hidden or any(
                a.get(k) for k in ("archivedAt", "parentAgentId", "internal", "background")):
            continue
        sid = (a.get("persistence") or {}).get("sessionId")
        if not sid or not re.fullmatch(r"[a-zA-Z0-9_-]+", sid):
            continue
        file = sessions / (sid + ".json")
        if not file.exists():
            continue
        s = read(file)
        if (s.get("session_id") == sid and s.get("mode") == "cloud_muse"
                and s.get("paseo_thread_id") and Path(s["cwd"]) == Path(a["cwd"])):
            yield a, s


async def history(t, thread, cursor, since_ms):
    body = {"session_id": thread, "limit": 200}
    events = []
    while True:
        result = await t._rpc(lambda g, query=body: g.call_json("chat.history", body=query),
                              throttle=False)
        page = result.get("chat_events") or []
        if not page:
            break
        if any((e["payload"].get("session_id") or e.get("session_id")) != thread for e in page):
            raise ValueError("Foreign Muse thread")
        events.extend(page)
        first = min(page, key=lambda e: e["seq"])
        if not result.get("has_more") or first["seq"] <= cursor:
            break
        if not cursor and first["occurred_at_ms"] < since_ms:
            break
        if "before_seq" in body and first["seq"] >= body["before_seq"]:
            raise ValueError("Muse history did not advance")
        body = {**body, "before_seq": first["seq"]}
    return events


async def sync_thread(t, root, a, s, since_ms, preview=False):
    thread = s["paseo_thread_id"]
    scope = digest("\n".join((a["id"], s["session_id"], thread)))
    checkpoint = root / "state" / (scope + ".json")
    state = read(checkpoint) if checkpoint.exists() else {"cursor": 0, "seen": []}
    cursor = state["cursor"]
    events = await history(t, thread, cursor, since_ms)
    if not cursor:
        cursor = max((e["seq"] for e in events if e["occurred_at_ms"] < since_ms), default=0)
    seen = set(state["seen"])
    count = 0

    async def download(ref):
        return await t._rpc(lambda g: g.download_file(ref, timeout=15), throttle=False)

    groups, end, requests = scan(events, cursor, state.get("requests", ()))
    for group in groups:
        fresh = [e for e in group if digest(identity(e)) not in seen]
        if not fresh:
            continue
        keys = [digest(identity(e)) for e in fresh]
        seen.update(keys)
        key = digest(scope + keys[0])
        pending = root / "pending" / (key + ".json")
        if pending.exists() or (root / "received" / pending.name).exists():
            continue
        count += 1
        if preview:
            continue
        text, _ = await render(fresh, download, a["cwd"], inbox=True)
        if not text:
            text = "Muse 发来一张暂不支持展示的卡片，请在原会话查看。"
        if len(json.dumps({"id": key, "text": text}, ensure_ascii=False).encode()) > 60000:
            link = save_media(a["cwd"], f"Muse-{key[:16]}.md", text.encode())
            text = f"[查看 Muse 完整消息]({link})"
        write(pending, {"id": key, "agentId": a["id"], "sessionId": s["session_id"],
                        "threadId": thread, "seq": fresh[0]["seq"], "text": text})
    if not preview:
        updated = {"cursor": end, "seen": sorted(seen), "requests": sorted(requests)}
        if updated != state:
            write(checkpoint, updated)
    return count


async def run(args):
    home = Path(os.environ.get("PASEO_HOME", Path.home() / ".paseo"))
    root = home / "muse-inbox"
    sessions = Path(os.environ["LOCALAPPDATA"]) / "museai-acp" / "sessions"
    provider = read(home / "config.json")["agents"]["providers"]["museai"]
    os.environ.update(provider.get("env") or {})
    t = transport.MuseCliTransport(cli.load_config())
    last_ok = None
    try:
        while True:
            status = {"bound": 0, "new": 0, "errors": []}
            try:
                current = read(home / "config.json")["agents"]["providers"].get("museai")
                if current and current.get("enabled", True):
                    for a, s in bindings(home, sessions):
                        status["bound"] += 1
                        try:
                            status["new"] += await sync_thread(t, root, a, s, args.since_ms, args.preview)
                        except (transport.UpstreamError, ValueError, OSError) as exc:
                            status["errors"].append(type(exc).__name__)
            except (OSError, ValueError) as exc:
                status["errors"].append(type(exc).__name__)
            status["at"] = int(time.time() * 1000)
            if status["bound"] and not status["errors"]:
                last_ok = status["at"]
            status["lastOk"] = last_ok
            if not args.preview:
                write(root / "status.json", status)
            if not args.watch:
                print(json.dumps(status))
                return int(bool(status["errors"]))
            await asyncio.sleep(60)
    finally:
        await t.aclose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--since-ms", type=int, required=True)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--watch", action="store_true")
    modes.add_argument("--preview", action="store_true")
    logging.disable(logging.CRITICAL)
    raise SystemExit(asyncio.run(run(parser.parse_args())))
