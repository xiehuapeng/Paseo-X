"""Persistent cloud regression tests. No external connections or real threads."""
import asyncio
from types import SimpleNamespace

import pytest

from museai_acp import paseo_cloud as pc
from museai_acp.acp_server import MuseAIAgent
from museai_acp.transport import Cancelled, UpstreamError
from test_compaction import ask
from test_transport import transport  # noqa: F401


def event(n, kind="assistant", text="", root="a", **values):
    p = {"content": text, "metadata": {"root_message_execution_id": root}}
    if kind == "assistant":
        p["status"] = "completed"
    return {"seq": n, "payload": dict(p, **values),
            "event_name": "delta.presentation" if kind == "card" else "message."+kind}


CHOICE = {"kind": "option", "data": {"options": ["第一项", "第二项"]}}


@pytest.fixture
def clock(monkeypatch):
    now = [0]

    async def jump(cancel, delay):
        now[0] += delay
        if cancel.is_set():
            raise Cancelled()

    monkeypatch.setattr(pc, "_pause", jump)
    monkeypatch.setattr(pc, "time", SimpleNamespace(monotonic=lambda: now[0]))
    return now


def test_boundaries():
    orig = event(1, "user", "hello")
    target = event(3, "user", "prefix\nUser request:\nhello")
    other = event(4, text="wrong", root="b")
    valid = event(5, text="valid")
    noise = event(6, text="unrelated", root=None, reply_to_message_id="x")
    later = event(7, "user", "other")
    page = [orig, event(2), target, other, valid, noise, later, event(8)]
    assert pc.find_turn(page, "hello", 2) == target
    assert pc.find_turn(page, "hello", 3) is None
    assert pc.replies(page, target) == [valid]


def test_late_delivery_and_unrelated_cards():
    user = event(1, "user", "question")
    answer = event(2, text="delayed", reply_to_message_id="a")
    video = event(3, "card", root=None, kind_name="video")
    pushed = event(4, root="b", reply_to_message_id="b")
    other = event(5, "card", root=None)
    assert pc.replies([user, answer, video, pushed, other], user) == [answer, video]
    assert pc._file_name({"label": "演示", "mime": "video/mp4", "path": "sandbox://a"}) == "演示.mp4"


async def test_media_order_and_delivery(tmp_path):
    files = []

    async def fetch(ref):
        files.append(ref["path"])
        return b"xyz"

    file = {"path": "sandbox://workspace/a.jpg", "label": "../雪", "mime": "image/jpeg"}
    pdf = {"path": "sandbox://workspace/a.pdf", "byte_len": 4}
    page = [event(2, text="前文"), event(3, "card", resources=[file, pdf]),
            event(4, text="后文 [[hatch_widget:widget-abc]]", widgets=[CHOICE],
                  resources=[file])]
    body, choices = await pc.render(page, fetch, tmp_path)
    assert body.index("前文") < body.index("![") < body.index("后文") < body.index("1. 第一项")
    assert len(files) == 2 and choices == CHOICE["data"]["options"]
    assert "hatch_widget" not in body and "暂未取回" in body
    assert next(tmp_path.rglob("*.jpg")).read_bytes() == b"xyz"
    assert "(./MuseFiles/" in body and tmp_path.as_posix() not in body


def test_relative_media_keeps_existing_files(tmp_path):
    first = pc.save_media(tmp_path, "测试 图.jpg", b"one")
    assert first == "./MuseFiles/%E6%B5%8B%E8%AF%95%20%E5%9B%BE.jpg"
    assert pc.save_media(tmp_path, "测试 图.jpg", b"one") == first
    second = pc.save_media(tmp_path, "测试 图.jpg", b"two")
    assert first != second and pc.save_media(tmp_path, "测试 图.jpg", b"two") == second
    assert (tmp_path / "MuseFiles/测试 图.jpg").read_bytes() == b"one"


async def test_acp_single_dispatch_reconnect_choices_and_receive(transport, tmp_path, clock):
    cfg = transport._config
    cfg.keep_threads = True
    cfg.default_mode = "cloud_muse"
    captured, sent, all_events = [], [], []
    gw = transport._gateway

    def send(_method, body):
        text = body["items"][0]["text"]
        sent.append(text)
        all_events.append(event(len(all_events)+1, "user", text))
        if len(sent) == 1:
            raise UpstreamError("ack lost", retryable=True)
        all_events.append(event(len(all_events)+1, text="ok"))

    def read(method, body):
        assert method == "chat.history"
        if body["limit"] == 1:
            return {"chat_events": all_events[-1:]}
        if clock[0] == 0:
            raise UpstreamError("broken read", retryable=True)
        if len(all_events) == 1:
            all_events.append(event(2, text="开头"))
        if clock[0] >= 3 and len(all_events) == 2:
            all_events.append(event(3, text="结尾[[hatch_widget:xyz]]", widgets=[CHOICE]))
        return {"chat_events": list(reversed(all_events))}

    async def collect(**args):
        update = args["update"]
        if update.session_update == "agent_message_chunk":
            captured.append(update.content.text)

    gw._open, gw.call_json = send, read
    agent = MuseAIAgent(cfg, transport)
    agent.on_connect(SimpleNamespace(session_update=collect))
    try:
        sid = (await agent.new_session(str(tmp_path))).session_id
        s = agent._sessions[sid]
        s.thread_id = "offline"
        await ask(agent, s, "test")
        assert len(sent) == 1 and "开头\n\n结尾" in captured[-1]
        assert "hiccup" not in captured[-1] and "hatch_widget" not in captured[-1]
        assert agent._store.load(sid)["cloud_choices"] == ["第一项", "第二项"]
        await ask(agent, s, "/receive")
        assert captured[-1] == captured[-2] and len(sent) == 1
        await ask(agent, s, "/choose 8")
        assert len(sent) == 1
        await ask(agent, s, "/choose 2")
        assert len(sent) == 2 and sent[1] == "第二项" and captured[-1] == "ok"
    finally:
        await agent.aclose()


@pytest.mark.parametrize("mode", ["slow", "pending", "cancel", "unconfirmed"])
async def test_long_wait_and_read_only(transport, clock, mode, tmp_path):
    session = SimpleNamespace(thread_id="sample", latest_user_request="hello", cancel=asyncio.Event(), cwd=tmp_path)
    sent, notices = [], []
    gw = transport._gateway
    gw._open = lambda *a, **kw: sent.append("stream")

    def read(method, body):
        page = []
        if body["limit"] > 1 and mode != "unconfirmed":
            page.append(event(1, "user", "hello"))
            if mode == "cancel":
                session.cancel.set()
            if clock[0] >= 140 and mode == "slow":
                page.append(event(2, text="finished"))
        return {"chat_events": page}

    gw.call_json = read

    async def notify(text):
        notices.append(text)

    try:
        if mode == "slow":
            answer, _ = await pc.exchange(transport, session, "hello", notify)
            assert answer == "finished" and len(notices) == 1
        else:
            with pytest.raises(Cancelled if mode == "cancel" else pc.CloudWait):
                await pc.exchange(transport, session, "hello", notify)
            if mode != "cancel":
                with pytest.raises(pc.CloudWait):
                    await pc.receive(transport, session)
        assert len(sent) == 1
    finally:
        await transport.aclose()
