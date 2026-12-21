"""Resolve actual provider segments. Only the Paseo daemon writes the timeline."""
import hashlib
import json
import os
import re
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

HEADER = "<chat-history-summary>\nChat history from this Paseo conversation before switching from "
END = "</chat-history-summary>"


def markers(db, aid):
    return [(seq, json.loads(raw)["item"]) for seq, raw in db.execute("""
        SELECT r.seq_start,r.row FROM timeline_rows r JOIN timeline_scopes s ON s.id=r.scope_id
        WHERE s.agent_id=? AND s.subagent_id IS NULL AND r.retired_by IS NULL
        AND r.item_type='provider_switch' ORDER BY r.seq_start""", (aid,))]


def native_id(provider, sid):
    if provider=="agydesktop" and sid and sid.startswith("plugin:"):
        return json.loads(sid[7:])["data"]["sessionId"]
    return sid


def import_id(provider, sid):
    if provider=="agydesktop":
        return "plugin:"+json.dumps({"version":1,"data":{"sessionId":sid}},separators=(",",":"))
    return sid


def segments(switches, provider, sid, current=True):
    start, previous = 0, None
    for seq, switch in switches:
        if (switch["fromProvider"], native_id(switch["fromProvider"],switch.get("fromSessionId"))) == (provider, sid):
            yield start, seq, previous
        start, previous = seq, switch
    if current and (previous is None or previous["toProvider"] == provider):
        yield start, 2**63-1, previous


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def receipt(home, aid, seq):
    return home / "handoffs" / aid / f"{seq}.json"


def verify_prefix(home, aid, seq, switch, text, actual):
    prefix = HEADER + switch["fromProvider"] + " to " + switch["toProvider"] + ".\n"
    if not text.startswith(prefix) or not text.endswith(END):
        return False
    file = receipt(home, aid, seq)
    if file.exists():
        record = json.loads(file.read_text("utf8"))
        return record["sent"] == digest(actual) and digest(text) in {record["source"],record["sent"]}
    return text == actual and len(text.encode("utf-16-le")) // 2 == switch["context"]["charCount"]


def excerpt(db, aid, before, recent):
    # Extract plain dialogue only. Do not re-inject tool arguments, output or hidden messages.
    groups = {"最新要求": [], "用户约束与决定": [], "进度与验证": [], "涉及文件": [], "待办与阻塞": []}
    rows = db.execute("""
        SELECT r.item_type,r.row FROM timeline_rows r JOIN timeline_scopes s ON s.id=r.scope_id
        WHERE s.agent_id=? AND s.subagent_id IS NULL AND r.retired_by IS NULL AND r.seq_start<?
        AND r.item_type IN ('user_message','assistant_message') ORDER BY r.seq_start DESC""",
        (aid, before))
    latest = True
    for kind, raw in rows:
        row = json.loads(raw)
        item = row["item"]
        text = (item.get("text") or "").strip()
        if row.get("rejected") or not text or item.get("phase") == "commentary":
            continue
        if kind == "user_message" and latest:
            latest = False
            if text not in recent:
                groups["最新要求"].append(text)
        for line in text.splitlines():
            line = line.strip()
            if not line or line in recent:
                continue
            if kind == "user_message":
                key = "用户约束与决定"
            elif re.search(r"待办|下一步|阻塞|未完成|尚未|TODO|blocked|next step", line, re.I):
                key = "待办与阻塞"
            elif re.search(r"已完成|已修改|已实现|测试|验证|通过|失败|passed|implemented", line, re.I):
                key = "进度与验证"
            else:
                key = None
            if key and len(groups[key]) < 10 and line[:240] not in groups[key]:
                groups[key].append(line[:240])
            for name in re.findall(r"[\w./\\-]+\.(?:py|js|ts|tsx|cs|md|json|go|rs|cpp|vue|html|css)\b", line):
                if len(groups["涉及文件"]) < 24 and name not in groups["涉及文件"]:
                    groups["涉及文件"].append(name)
    return "\n".join(f"{k}（历史摘录）\n" + "\n".join(reversed(v)) for k,v in groups.items() if v)


def enrich(home, db, aid, provider, text):
    switches = markers(db, aid)
    if not switches:
        return text
    seq, switch = switches[-1]
    context = switch["context"]
    if provider != switch["toProvider"] or not context.get("truncated"):
        return text
    if not text.startswith(HEADER + switch["fromProvider"] + " to " + provider + ".\n"):
        return text
    if not text.endswith(END) or len(text.encode("utf-16-le"))//2 != context["charCount"]:
        return text
    extra = excerpt(db, aid, seq, text)
    if not extra:
        return text
    head, sep, body = text.partition("\n\n")
    head += sep + "以下是历史内容，仅供参考，以当前用户请求为准。\n" + extra + "\n\n"
    size = context["budgetChars"] * 2 - len(head.encode("utf-16-le"))
    if size < 2048:
        raise ValueError("Latest user request exceeds the handoff budget")
    sent = head + body.encode("utf-16-le")[-size:].decode("utf-16-le", errors="ignore")
    file = receipt(home, aid, seq)
    file.parent.mkdir(parents=True, exist_ok=True)
    tmp = file.with_suffix(".tmp")
    tmp.write_text(json.dumps({"source": digest(text), "sent": digest(sent)}), encoding="utf8")
    tmp.replace(file)
    return sent


def resume(home, db, agent, provider, cwd):
    aid = agent["id"]
    if Path(agent["cwd"]) != Path(cwd) or agent.get("archivedAt"):
        return None
    if agent["provider"] == provider and (agent.get("persistence") or {}).get("sessionId"):
        return None
    switches = markers(db, aid)
    prior = next((m for _,m in reversed(switches) if m["fromProvider"] == provider
                  and m.get("fromSessionId")), None)
    if not prior:
        return None
    sid = native_id(provider,prior["fromSessionId"])
    if not any(p["provider"] == provider and native_id(provider,p["sessionId"]) == sid
               for p in agent.get("previousSessions", [])):
        return None
    import sync
    jobs, excluded = sync.inventory()
    if sid in jobs[provider] or (provider, sid) in excluded:
        raise ValueError("Already bound")
    rows = sync.READERS[provider].scan({sid: agent}, float("inf"))
    row = next((r for r in rows if r["id"] == sid), None)
    if not row or Path(row["cwd"]) != Path(cwd) or not row["ready"]:
        raise ValueError("Previous thread not available")
    past, _ = sync.conversation(aid, row, current=False)
    if not past or sync.compare(row, past) != "matched":
        raise ValueError("Previous thread diverged")
    return sid


def main():
    action, provider = sys.argv[1:]
    aid = os.environ["PASEO_AGENT_ID"]
    home = Path(os.environ.get("PASEO_HOME", Path.home() / ".paseo"))
    value = json.load(sys.stdin)
    with closing(sqlite3.connect((home/"paseo.db").as_uri()+"?mode=ro",uri=True)) as db:
        if action == "enrich":
            result = enrich(home, db, aid, provider, value)
        else:
            files = list((home/"agents").glob("**/"+aid+".json"))
            if not files:
                result = None
            else:
                path, = files
                agent = json.loads(path.read_text("utf-8-sig"))
                if agent["id"] != aid:
                    raise ValueError("Wrong agent")
                result = resume(home, db, agent, provider, value)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
