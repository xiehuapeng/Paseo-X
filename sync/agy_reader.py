"""Read the Antigravity desktop index and verify its user steps against the trajectory."""

import json
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote, urlsplit
from uuid import UUID


def _read(path):
    return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)


def _parts(data):
    # raw_summary and steps.metadata are protobufs. Read the native creation
    # timestamp, not the creation time of a copied or restored database.
    pos = 0

    def varint():
        nonlocal pos
        value = 0
        for shift in range(0, 70, 7):
            byte = data[pos]
            pos += 1
            value |= (byte & 127) << shift
            if byte < 128:
                return value
        raise ValueError("invalid varint")

    while pos < len(data):
        start = pos
        number, wire = divmod(varint(), 8)
        if wire == 0:
            value = varint()
        elif wire in (1, 2, 5):
            size = varint() if wire == 2 else (8 if wire == 1 else 4)
            if pos + size > len(data):
                raise ValueError("incomplete field")
            value = data[pos:pos + size]
            pos += size
        else:
            raise ValueError("invalid wire type")
        yield number, wire, value, start, pos


def _fields(data):
    return {n: value for n, _, value, _, _ in _parts(data)}


def _project(row, home):
    uris = json.loads(row["workspace_uris"] or "[]")
    if row["project_id"] == "outside-of-project" and not uris:
        return "Conversations", home / "Documents" / "Paseo" / "Conversations"
    if len(uris) != 1:
        return None
    uri = urlsplit(uris[0])
    if uri.scheme != "file" or uri.netloc:
        return None
    cwd = Path(unquote(uri.path).lstrip("/"))
    if cwd.is_absolute() and cwd.is_dir():
        return row["project"] or cwd.name, cwd


def _user_texts(index, session):
    # Offsets are UTF-8 bytes. Older compacted steps have no prompt in
    # step_payload but their original text remains in the desktop search index.
    indexed = {}
    for text, offsets in index.execute("""
        SELECT user_body, user_step_byte_offsets FROM conversations_fts
        WHERE conversation_id=? AND chunk_index>=0 ORDER BY chunk_index
    """, (session,)):
        data = text.encode()
        spans = json.loads(offsets or "[]")
        spans.append([None, len(data)])
        for (step, start), (_, end) in zip(spans, spans[1:]):
            indexed[step] = data[start:end].decode().strip()
    return indexed


def _bound_user_texts(trajectory):
    # The desktop search index can lag behind the trajectory. Both copies of the
    # prompt must agree. Never match a substring from model context or tools.
    texts = {}
    for idx, payload in trajectory.execute(
        "SELECT idx, step_payload FROM steps WHERE step_type=14 ORDER BY idx"
    ):
        prompt = _fields(_fields(payload)[19])
        if prompt[2] != _fields(prompt[3])[1]:
            return {}
        texts[idx] = prompt[2].decode("utf-8").strip()
    return texts


def _final_text(payload):
    if not payload:
        return None
    reply = _fields(_fields(payload).get(20, b""))
    if reply.get(1) and reply[1] == reply.get(8):
        return reply[1].decode("utf-8").strip() or None


def _utc(value):
    return datetime.fromisoformat(value).astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _conversation(row, index, home, known, since):
    session = row["conversation_id"]
    has_index = row["has_index"]
    if not has_index and session not in known:
        return None
    if str(UUID(session)) != session:
        return None
    ts = _fields(_fields(row["raw_summary"])[7])
    created = ts[1] + ts.get(2, 0) / 1e9
    if session not in known and (created < since or not row["title"].strip()):
        return None
    group = _project(row, home)
    if not group:
        return None
    project, cwd = group
    db = home / ".gemini" / "antigravity" / "conversations" / (session + ".db")
    if not db.is_file():
        return None
    with closing(_read(db)) as trajectory:
        trajectory.execute("BEGIN")
        origin = trajectory.execute("""
            SELECT source FROM trajectory_meta WHERE cascade_id=? AND trajectory_type=4
        """, (session,)).fetchone()
        if not origin or origin[0] not in (1, 17):
            return None
        if origin[0] == 17:
            if session not in known or trajectory.execute("SELECT 1 FROM parent_references LIMIT 1").fetchone():
                return None
        elif not has_index:
            return None
        last = trajectory.execute("SELECT idx, step_type, status, step_payload FROM steps ORDER BY idx DESC LIMIT 1").fetchone()
        user_steps = [i for i, meta in trajectory.execute(
            "SELECT idx, metadata FROM steps WHERE step_type=14 ORDER BY idx"
        ) if _fields(meta).get(3) == 4]
        texts = _user_texts(index, session) if has_index else _bound_user_texts(trajectory)
        # A Desktop-origin conversation stays source 1 when continued via Paseo.
        stale = has_index and session in known and 0 < row["indexed_steps"] < row["step_count"]
        if stale:
            full = _bound_user_texts(trajectory)
            prefix = {i: t for i, t in full.items() if i < row["indexed_steps"]}
            if not prefix or prefix != texts:
                return None
            texts = full
    if not user_steps or user_steps[0] != 0:
        return None
    if not texts.keys() == set(user_steps) or not all(texts.values()):
        return None
    users = [texts[i] for i in user_steps]
    ready = (row["status"] == "CASCADE_RUN_STATUS_IDLE" and not row["not_fully_idle"]
             and (not has_index or stale or row["indexed_steps"] == row["step_count"])
             and row["step_count"] == last[0] + 1
             and last[2] == 3 and last[1] in (15, 17) and last[0] > user_steps[-1])
    extra = {}
    extra["agy_final"] = _final_text(last[3]) if ready and last[1] == 15 else None
    if row["last_user_input_time"]:
        extra["agy_activity"] = {"lastUserMessageAt": _utc(row["last_user_input_time"]),
                                 "lastActivityAt": _utc(row["last_modified_time"])}
    if origin[0] == 17 and row["project_id"] == "default-cli-project" and isinstance(known, dict):
        bound = known[session]
        if Path(bound["cwd"]) == cwd:
            import agy_placement
            match = agy_placement.resolve(home, cwd)
            label = (bound.get("labels") or {}).get("nativeProject")
            if match:
                target, project = match
                extra.update(agy_target=target, agy_modified=row["last_modified_time"])
            elif label and label != "CLI Project":
                project = label
    return dict(id=session, provider="agydesktop", project=project, cwd=str(cwd), **extra,
                title=row["title"].strip() or users[0].splitlines()[0][:60], created=created,
                updated=datetime.fromisoformat(row["last_modified_time"]).timestamp(),
                ready=ready, users=users)


def scan(known, since, *, archive_flags=None):
    home = Path.home()
    path = home / ".gemini" / "antigravity" / "conversation_summaries.db"
    if not path.is_file():
        return []
    result = []
    with closing(_read(path)) as index:
        index.row_factory = sqlite3.Row
        index.execute("BEGIN")
        rows = index.execute("""
            SELECT s.*, f.project, f.archived, f.step_count AS indexed_steps, f.conversation_id IS NOT NULL AS has_index
            FROM conversation_summaries s LEFT JOIN conversations_fts f
              ON f.conversation_id=s.conversation_id AND f.chunk_index=-1
            WHERE (f.archived IN (0,1) OR (f.conversation_id IS NULL AND NOT EXISTS (
                     SELECT 1 FROM conversations_fts other WHERE other.conversation_id=s.conversation_id)))
              AND s.app_data_dir='antigravity'
              AND s.source='' AND s.parent_conversation_id='' AND s.nesting_depth=0
              AND s.agent_name='' AND s.battle_id='' AND s.killed=0 AND s.raw_summary IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM conversation_parents p
                              WHERE p.conversation_id=s.conversation_id)
        """)
        for row in rows:
            # Only the index header carries archive membership. Missing is not a restore.
            sid = row["conversation_id"]
            if archive_flags is not None and sid in known and row["has_index"]:
                archive_flags[sid] = bool(row["archived"])
            if row["archived"]:
                continue
            try:
                item = _conversation(row, index, home, known, since)
            except (sqlite3.OperationalError, ValueError, KeyError, IndexError, TypeError):
                # Never use a half-written or undecodable trajectory as an import candidate.
                continue
            if item:
                result.append(item)
    return result
