"""One-time placement of an idle Paseo ACP conversation in a registered local project."""
import json
import hashlib
import os
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path
from urllib.parse import unquote, urlsplit
from uuid import UUID

import agy_reader

DEFAULT = "default-cli-project"


def resolve(home, cwd):
    matches = []
    for file in (home / ".gemini/config/projects").glob("*.json"):
        doc = json.loads(file.read_text("utf-8-sig"))
        if doc.get("sidecar") or doc.get("id") != file.stem or file.stem == DEFAULT:
            continue
        for resource in doc.get("projectResources", {}).get("resources", []):
            uri = urlsplit(resource.get("gitFolder", resource).get("folderUri", ""))
            if uri.scheme == "file" and not uri.netloc and Path(unquote(uri.path).lstrip("/")) == cwd:
                matches.append((file.stem, doc["name"]))
                break
    if len(matches) == 1 and str(UUID(matches[0][0])) == matches[0][0]:
        return matches[0]


def _varint(value):
    result = bytearray()
    while value >= 128:
        result.append((value & 127) | 128)
        value >>= 7
    result.append(value)
    return bytes(result)


def substitute(buf, path, old, new):
    """Preserve field ordering, repeated fields and unknown fields byte for byte."""
    number = path[0]
    (value, start, end), = [(v, a, b) for n, wire, v, a, b in agy_reader._parts(buf)
                            if n == number and wire == 2]
    if len(path) > 1:
        replacement = substitute(value, path[1:], old, new)
    elif value == old:
        replacement = new
    else:
        raise ValueError("unexpected native project")
    return buf[:start] + _varint(number * 8 + 2) + _varint(len(replacement)) + replacement + buf[end:]


def cache_update(data, sid, project):
    # The map includes child jobs whose parent id also occurs in their metadata.
    # Match the map key only. No global replacement of the project string.
    matches = [(entry, start, end) for n, wire, entry, start, end in agy_reader._parts(data)
               if n == 1 and wire == 2 and agy_reader._fields(entry).get(1) == sid.encode()]
    if not matches:
        return data
    (entry, start, end), = matches
    summary = agy_reader._fields(entry)[2]
    if agy_reader._fields(agy_reader._fields(summary)[17])[18] == project.encode():
        return data
    new = substitute(entry, [2, 17, 18], DEFAULT.encode(), project.encode())
    return data[:start] + b"\x0a" + _varint(len(new)) + new + data[end:]


def update_caches(base, sid, project, backup):
    edits = []
    for name in ("jetbox_summaries_proto.pb", "agyhub_summaries_proto.pb"):
        file = base / name
        if not file.is_file():
            continue
        old = file.read_bytes()
        new = cache_update(old, sid, project)
        if old != new:
            edits.append((file, old, new))
    for file, old, new in edits:
        snapshot = backup / (hashlib.sha256(old).hexdigest()[:16] + "-" + file.name)
        if not snapshot.exists():
            with snapshot.open("xb") as out:
                out.write(old)
        if snapshot.read_bytes() != old:
            raise ValueError("cache backup mismatch")
        with tempfile.NamedTemporaryFile(dir=base, delete=False) as out:
            out.write(new)
        temp = Path(out.name)
        try:
            if file.read_bytes() != old:
                raise ValueError("cache changed")
            os.replace(temp, file)
        finally:
            temp.unlink(missing_ok=True)


def place(home, row, backup):
    sid, project = row["id"], row["agy_target"]
    cwd = Path(row["cwd"])
    if not row["ready"] or resolve(home, cwd) != (project, row["project"]):
        return "changed"
    base = home / ".gemini/antigravity"
    summary = base / "conversation_summaries.db"
    trajectory = base / "conversations" / (sid + ".db")
    with closing(sqlite3.connect(summary.as_uri()+"?mode=rw", uri=True, timeout=2)) as db, db:
        db.execute("ATTACH DATABASE ? AS native", (trajectory.as_uri()+"?mode=rw",))
        db.execute("BEGIN IMMEDIATE")
        entry = db.execute("""
            SELECT raw_summary, step_count FROM conversation_summaries
            WHERE conversation_id=? AND project_id=? AND last_modified_time=?
              AND status='CASCADE_RUN_STATUS_IDLE' AND not_fully_idle=0 AND killed=0
              AND parent_conversation_id='' AND nesting_depth=0 AND agent_name='' AND battle_id=''
              AND NOT EXISTS (SELECT 1 FROM conversation_parents WHERE conversation_id=?)
              AND NOT EXISTS (SELECT 1 FROM conversations_fts WHERE conversation_id=? AND archived=1)
        """, (sid, DEFAULT, row["agy_modified"], sid, sid)).fetchone()
        if not entry or not db.execute("""
            SELECT 1 FROM native.trajectory_meta WHERE cascade_id=? AND source=17 AND trajectory_type=4
              AND NOT EXISTS (SELECT 1 FROM native.parent_references)
        """, (sid,)).fetchone():
            return "changed"
        if db.execute("SELECT max(idx)+1 FROM native.steps").fetchone()[0] != entry[1]:
            return "changed"
        (key, meta), = db.execute("SELECT id,data FROM native.trajectory_metadata_blob").fetchall()
        raw = entry[0]
        new_raw = substitute(raw, [17, 18], DEFAULT.encode(), project.encode())
        new_meta = meta
        if agy_reader._fields(meta).get(18) != project.encode():
            new_meta = substitute(meta, [18], DEFAULT.encode(), project.encode())
        # Store only the original metadata. Message bodies and tool results stay in place.
        backup.mkdir(parents=True, exist_ok=True)
        for name, data in (("summary.pb", raw), ("trajectory.pb", meta)):
            file = backup / name
            if file.exists() and file.read_bytes() != data:
                file = backup / (hashlib.sha256(data).hexdigest()[:16] + "-" + name)
            if not file.exists():
                with file.open("xb") as out:
                    out.write(data)
            if file.read_bytes() != data:
                raise ValueError("backup mismatch")
        update_caches(base, sid, project, backup)
        if new_meta != meta:
            db.execute("UPDATE native.trajectory_metadata_blob SET data=? WHERE id=?", (new_meta, key))
        db.execute("UPDATE conversation_summaries SET project_id=?,raw_summary=? WHERE conversation_id=?",
                   (project, new_raw, sid))
        db.execute("UPDATE conversations_fts SET project=? WHERE conversation_id=? AND chunk_index=-1",
                   (row["project"], sid))
        return "placed"
