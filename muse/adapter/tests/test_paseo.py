"""Offline regression tests for the persistent Paseo integration."""
from types import SimpleNamespace

import pytest

from museai_acp.acp_server import MuseAIAgent
from museai_acp.config import load_config
from test_compaction import RecordingUpstream, ask
from test_transport import commentary, event, reply, transport  # noqa: F401


@pytest.mark.parametrize("prefix,body", [
    ("回复", "回复" + "中文" * 3500),
    ("Here", "Here is the answer.\n\nSecond paragraph."),
    ("字", "字"),
])
async def test_tail_after_commentary(transport, monkeypatch, prefix, body):  # noqa: F811
    history = iter([event(prefix), [commentary(2, "Working."), reply(3, body)]])
    monkeypatch.setattr(transport, "_history_blocking", lambda *args: next(history))
    chunks = []
    await transport._poll_reply(transport._gateway, "example", 0,
                                on_chunk=chunks.append, cancel=None)
    assert "".join(chunk.text for chunk in chunks) == body


async def test_prefix_and_tool_in_commentary(transport, monkeypatch):  # noqa: F811
    tag = '<muse_tool name="list_files">{}</muse_tool>'
    history = iter([event("Answer"), [commentary(2, tag), reply(3, "Answer done.")]])
    monkeypatch.setattr(transport, "_history_blocking", lambda *args: next(history))
    chunks = []
    result = await transport._poll_reply(transport._gateway, "example", 0,
                                         on_chunk=chunks.append, cancel=None)
    assert result.text.count(tag) == 1 and result.rewritten
    assert "".join(chunk.text for chunk in chunks) == "Answer done."


async def test_catalog_does_not_open_thread_or_persist_empty_session(tmp_path, monkeypatch):
    monkeypatch.delenv("PASEO_AGENT_ID", raising=False)
    config = load_config()
    config.keep_threads = True
    upstream = RecordingUpstream(config)
    agent = MuseAIAgent(config, upstream)
    response = await agent.new_session(str(tmp_path))
    await agent.close_session(response.session_id)
    await agent.aclose()
    assert upstream.created_count == 0
    assert agent._store.load(response.session_id) is None


async def test_resume_real_thread_and_preserve_long_answer(tmp_path):
    config = load_config()
    config.keep_threads = True
    config.default_mode = "cloud_muse"
    upstream = RecordingUpstream(config)
    upstream.replies = ["段落。" * 2400]
    chunks = []

    async def collect(**kwargs):
        update = kwargs["update"]
        if update.session_update == "agent_message_chunk":
            chunks.append(update.content.text)

    agent = MuseAIAgent(config, upstream)
    agent.on_connect(SimpleNamespace(session_update=collect))
    sid = (await agent.new_session(str(tmp_path))).session_id
    session = agent._sessions[sid]
    await ask(agent, session, "A")
    thread = session.thread_id
    assert thread
    await agent.close_session(sid)
    await agent.aclose()
    assert upstream.created_count == 1
    assert not upstream.deleted_count
    chunks.clear()
    resumed = MuseAIAgent(config, upstream)
    resumed.on_connect(SimpleNamespace(session_update=collect))
    await resumed.load_session(str(tmp_path), sid)
    assert "".join(chunks) == "段落。" * 2400
    assert resumed._sessions[sid].thread_id == thread
    await resumed.aclose()
    assert upstream.created_count == 1 and not upstream.deleted_count
