"""Paseo's persistent cloud mode. A single send can yield several messages and cards."""
from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import time
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

from .transport import AuthRequired, Cancelled, UpstreamError, _is_commentary

log = logging.getLogger("museai_acp.cloud")
WIDGET = re.compile(r"\[\[?hatch_widget:[^\]\s]+\]\]?")
SETTLE = 2.5
WAIT = 30 * 60


class CloudWait(UpstreamError):
    """The user can read the same turn again without resubmitting it."""


def _root(event):
    return (event["payload"].get("metadata") or {}).get("root_message_execution_id")


def find_turn(events, text, baseline=0):
    for e in reversed(events):
        if e["event_name"] != "message.user" or e["seq"] <= baseline:
            continue
        p = e["payload"]
        for value in (p.get("content"), p.get("display_text")):
            if value and (value.strip() == text.strip() or value.endswith("\nUser request:\n" + text)):
                return e
    return None


def replies(events, user):
    # Some cards have no execution ID. Bind them by their position within this user turn.
    root = _root(user)
    found = []
    related = True
    for e in events:
        if e["seq"] <= user["seq"]:
            continue
        if e["event_name"] == "message.user":
            break
        if e["event_name"] not in ("message.assistant", "delta.presentation"):
            continue
        p = e["payload"]
        target = e.get("reply_to_message_id") or p.get("reply_to_message_id")
        # Long-running jobs return reply_to_message_id equal to the request's
        # execution ID. Ignore foreign notifications and their untagged cards.
        if e["event_name"] == "message.assistant" or _root(e) or target:
            related = not (root and _root(e) and _root(e) != root)
            if target:
                related = related and target in (root, user["payload"].get("message_id"))
        if not related:
            continue
        found.append(e)
    return found


def _file_name(ref):
    resource = unquote(urlsplit(ref["path"]).path.rsplit("/", 1)[-1])
    raw = ref.get("label") or resource
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f\[\]()]', "_", raw).strip(". ") or "attachment"
    ext = Path(name).suffix.lower()
    if not ext:
        ext = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp",
               "image/gif": ".gif", "video/mp4": ".mp4", "application/pdf": ".pdf"}.get(
                   ref.get("mime"), Path(resource).suffix.lower() or ".bin")
        if not re.fullmatch(r"\.[a-z0-9]{1,10}", ext):
            ext = ".bin"
    if ext in {".exe",".bat",".cmd",".com",".msi",".ps1",".lnk",".scr",".js",".vbs",".url"}:
        ext += ".bin"
    return Path(name).stem[:90] + ext


def save_media(workspace, name, data):
    # Paseo opens Markdown media using the agent's workspace-scoped file RPC.
    root = Path(workspace).resolve()
    folder = root / "MuseFiles"
    folder.mkdir(exist_ok=True)
    if not folder.resolve().is_relative_to(root):
        raise ValueError("media folder is outside the workspace")
    path = folder / name
    if path.exists() and (path.is_symlink() or path.read_bytes() != data):
        path = path.with_name(f"{path.stem}-{hashlib.sha256(data).hexdigest()[:12]}{path.suffix}")
    if path.is_symlink():
        raise ValueError("media file is a link")
    if not path.exists():
        with path.open("xb") as f:
            f.write(data)
    elif path.read_bytes() != data:
        raise ValueError("media name in use")
    return "./" + quote(path.relative_to(root).as_posix(), safe="/")


async def _attachment(ref, download, workspace, inbox):
    # Only gateway resources are downloaded; never fetch a URL from free-form reply text.
    name = _file_name(ref)
    try:
        data = await download(ref)
        if not data or (ref.get("byte_len") and len(data) != ref["byte_len"]):
            raise ValueError("short download")
        link = save_media(workspace, name, data)
        file = f"[{name}]({link})"
        if Path(name).suffix.lower() in {".jpeg", ".jpg", ".png", ".webp", ".gif"}:
            return f"![{name}]({link})\n\n" + file
        return file
    except (AuthRequired, Cancelled):
        raise
    except (UpstreamError, OSError, ValueError) as exc:
        log.warning("attachment unavailable (%s)", type(exc).__name__)
        if inbox:
            return f"附件「{name}」暂未取回，可在 Muse 原会话查看。"
        return f"附件「{name}」暂未取回，可用 /receive 重读本轮。"


async def render(events, download, workspace, *, inbox=False):
    from muse_cli import bridge, cli

    pieces, options = [], []
    seen = set()
    for e in events:
        p = e["payload"]
        picks = bridge.choices(p)
        refs = cli.event_resources(e)
        if e["event_name"] == "message.assistant":
            text = p.get("display_text") or p.get("content") or ""
            text = WIDGET.sub("", text).strip()
            for ref in refs:
                text = text.replace(ref["path"], "")
            if text and text not in pieces:
                pieces.append(text)
        elif not refs:
            card = bridge.card(p)
            if card:
                pieces.extend(WIDGET.sub("", str(card[k])).strip()
                              for k in ("title", "subtitle", "url") if card.get(k))
            elif p.get("display_text"):
                pieces.append(WIDGET.sub("", p["display_text"]).strip())
        for ref in refs:
            if ref["path"] not in seen:
                seen.add(ref["path"])
                pieces.append(await _attachment(ref, download, workspace, inbox))
        for pick in picks:
            for option in pick["options"]:
                if option not in options:
                    options.append(option)
    if options:
        pieces.append("\n".join(f"{i}. {opt}" for i, opt in enumerate(options, 1)))
        pieces.append("直接回复选项文字即可。" if inbox else "用 `/choose 编号` 选择。")
    return "\n\n".join(x for x in pieces if x), options


def _complete(group):
    finals = [e["payload"] for e in group if e["event_name"] == "message.assistant"
              and not _is_commentary(e["payload"])]
    if not finals or not finals[-1].get("status"):
        return False
    if finals[-1]["status"] not in ("completed", "complete", "success", "done"):
        raise CloudWait("Muse 云端报告本轮未完成。没有自动重发，可用 /receive 再查。")
    return True


async def history(t, thread):
    result = await t._rpc(lambda g: g.call_json(
        "chat.history", body={"session_id": thread, "limit": 60}), throttle=False)
    return sorted(result.get("chat_events") or [], key=lambda e: e["seq"])


async def display(t, group, session):
    cancel = session.cancel
    async def download(ref):
        if cancel.is_set():
            raise Cancelled()
        return await t._rpc(lambda g: g.download_file(ref, timeout=15), throttle=False)

    body, options = await render(group, download, session.cwd)
    if cancel.is_set():
        raise Cancelled()
    if not body:
        raise CloudWait("云端本轮暂时没有可显示的内容。可用 /receive 再查。")
    return body, options


async def receive(t, session):
    if not session.thread_id or not session.latest_user_request or session.cloud_baseline < 0:
        raise CloudWait("当前会话还没有可查询的云端请求。")
    events = await history(t, session.thread_id)
    user = find_turn(events, session.latest_user_request, session.cloud_baseline)
    if not user:
        raise CloudWait("最近的云端记录中未找到上一条提问。没有重发。")
    group = replies(events, user)
    if not _complete(group):
        raise CloudWait("云端已收到上一条提问，暂未返回结果。稍后可再用 /receive 查看。")
    return await display(t, group, session)


async def _pause(cancel, seconds):
    try:
        await asyncio.wait_for(cancel.wait(), timeout=seconds)
    except TimeoutError:
        return
    raise Cancelled()


async def exchange(t, session, prompt, status):
    """Only history reads can be retried once chat.stream may have been accepted."""
    thread, cancel = session.thread_id, session.cancel
    session.cloud_baseline = -1
    session.cloud_baseline = await t._rpc(lambda g: t._baseline_blocking(g, thread))
    if cancel.is_set():
        raise Cancelled()
    try:
        await t._rpc(lambda g: t._dispatch_blocking(g, thread, prompt), allow_reconnect=False)
    except (AuthRequired, Cancelled):
        raise
    except UpstreamError as exc:
        if not exc.retryable:
            raise
        # A lost acknowledgement is ambiguous. Look for the user echo, never replay.
    started = time.monotonic()
    last_group, user = [], None
    seen = {}
    failures = 0
    notified = False
    while not cancel.is_set():
        elapsed = time.monotonic() - started
        if not user and elapsed >= 45:
            raise CloudWait("尚未确认云端收到本轮提问。没有重发，可用 /receive 核对。")
        if elapsed >= WAIT:
            raise CloudWait("云端已收到提问，等候 30 分钟仍未取得结果。可用 /receive 查看。")
        if elapsed >= 120 and not notified:
            await status("Muse 已收到提问，仍在等待云端完成。")
            notified = True
        try:
            page = await history(t, thread)
        except (AuthRequired, Cancelled):
            raise
        except UpstreamError as exc:
            if failures >= 3 or not exc.retryable:
                raise CloudWait("读取 Muse 回复时连接中断。没有重发提问，可用 /receive 继续查看。") from exc
            await _pause(cancel, (1, 3, 8)[failures])
            failures += 1
            continue
        failures = 0
        seen.update((e["seq"], e) for e in page if e["seq"] > session.cloud_baseline)
        events = [seen[n] for n in sorted(seen)]
        if not user:
            user = find_turn(events, prompt, session.cloud_baseline)
        if user:
            group = replies(events, user)
            if group != last_group:
                changed = time.monotonic()
                last_group = group
            if _complete(group) and time.monotonic() - changed >= SETTLE:
                return await display(t, group, session)
        await _pause(cancel, 1 if elapsed < 30 else 3 if elapsed < 120 else 5)
    raise Cancelled()
