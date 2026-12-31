"""Read Codex Desktop's project registry and native user-message projection."""
from bisect import bisect_right
from datetime import datetime, timezone
import hashlib
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path


HOME = Path.home() / ".codex"


def _db(name):
    db = sqlite3.connect((HOME / name).as_uri() + "?mode=ro", uri=True, timeout=2)
    db.row_factory = sqlite3.Row
    return closing(db)


def _path(name):
    # Codex stores extended Windows paths; the same Paseo cwd lacks that prefix.
    if name.startswith("\\\\?\\UNC\\"):
        return Path("\\\\" + name[8:])
    return Path(name.removeprefix("\\\\?\\"))


def _project(settings, sid, cwd):
    projects = settings.get("local-projects", {})
    assignment = settings.get("thread-project-assignments", {}).get(sid)
    if assignment:
        if assignment["projectKind"] != "local":
            return None
        return projects.get(assignment["projectId"], {}).get("name")
    if sid in settings.get("projectless-thread-ids", []):
        return "随便聊"
    # Older chats may have only a working directory and no explicit assignment.
    matches = [(len(root.parts), p["name"]) for p in projects.values()
               for root in map(_path, p["rootPaths"]) if cwd.is_relative_to(root)]
    if matches:
        length = max(depth for depth, _ in matches)
        names = {name for depth, name in matches if depth == length}
        if len(names) == 1:
            return names.pop()


def _targets(db, settings):
    # A legacy and a migrated project may share both a name and a root.
    local = settings.get("local-projects", {})
    mapping = settings.get("app-server-project-id-by-legacy-project-id-by-host", {}).get("local:" + str(HOME), {})
    current = {mapping[k] for k in local if k in mapping}
    roots = {}
    for pid, name, path in db.execute("""
        SELECT p.id, p.name, r.path FROM projects p JOIN project_roots r ON r.project_id=p.id
    """):
        roots.setdefault(_path(path), {})[pid] = name
    projects = {}
    for root, choices in roots.items():
        ids = choices.keys() & current or choices.keys()
        if len(ids) == 1:
            pid = next(iter(ids))
            projects[root] = (pid, choices[pid])
    sections = [r[0] for r in db.execute("SELECT id FROM thread_sections WHERE name IN ('随便问','随便聊')")]
    return projects, sections[0] if len(sections) == 1 else None


def _paseo_route(agent, cwd, targets):
    if _path(agent["cwd"]) != cwd:
        return None
    projects, section = targets
    labels = agent.get("labels") or {}
    intent = labels.get("codexPlacement")
    label = labels.get("nativeProject")
    if agent.get("previousSessions") and not intent:
        intent = "casual" if cwd.match("Documents/Codex/*/new-chat-*") else "project"
    # The earlier casual button set only nativeProject.
    if intent == "casual" or (not intent and label == "随便聊" and cwd.match("Documents/Codex/*/new-chat-*")):
        return "随便聊", ("section", section)
    pid, name = projects.get(cwd, (None, None))
    return (name or label or cwd.name), (("project", pid) if intent == "project" else None)


def _messages(history, sid):
    # This partial index covers both plain and compressed rollouts, and omits
    # instruction/context envelopes that raw response_item records include.
    rows = history.execute("""
        SELECT item_json,rollout_ordinal,created_at_ms FROM thread_items
        WHERE thread_id=? AND item_type='userMessage' ORDER BY rollout_ordinal
    """, (sid,))
    texts, prompts, ordinals = [], [], []
    user_at = final_at = 0
    human = False
    for row in rows:
        item = json.loads(row[0])
        # Paseo 0.22.1 extractUserText joins text blocks with one newline, skipping images.
        parts = [p["text"] for p in item["content"] if p["type"] == "text"]
        text = "\n".join(parts).strip()
        if text:
            texts.append(text)
            ordinals.append(row[1])
            user_at = row[2]
            images = [p.get("path") for p in item["content"] if p["type"] in ("localImage", "image")]
            prompts.append((item.get("id"), parts, images))
            if item.get("clientId") and not text.startswith(("<codex_delegation", "<send_user_message_question_reply")):
                human = True
    # A turn may include more prompts and async questions before its actual final.
    finals = []
    for ordinal, raw, created in history.execute("""
        SELECT i.rollout_ordinal,i.item_json,i.created_at_ms FROM thread_turns t
        LEFT JOIN thread_items i ON i.thread_id=t.thread_id AND i.turn_id=t.turn_id
          AND i.item_id=t.final_agent_item_id AND i.item_type='agentMessage'
        WHERE t.thread_id=? AND t.status='completed' ORDER BY t.rollout_ordinal
    """, (sid,)):
        if not raw:
            return texts, human, prompts, None, None
        item = json.loads(raw)
        finals.append((bisect_right(ordinals, ordinal), item["id"], item["text"]))
        final_at = created
    # Metadata edits and copying an old rollout can both advance its file mtime.
    def iso(ms):
        return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    activity = {"lastUserMessageAt": iso(user_at), "lastActivityAt": iso(max(user_at, final_at))}
    return texts, human, prompts, finals, activity


UPLOAD = re.compile(r"(?:\n\n)?Uploaded file: ([^\r\n]+)\nPath: ([^\r\n]+)\nMIME: [^\r\n]+\nSize: (\d+) bytes")


def _local_file(path, root):
    if not path or not Path(path).is_relative_to(root):
        return None
    file = Path(path).resolve()
    return file if file.is_relative_to(root.resolve()) and file.is_file() else None


def attachment_matches(native, entry, home):
    """Check the acknowledged prompt, never discard a suffix from the displayed text."""
    mid, parts, images = native
    item = entry["item"]
    if not mid or mid != entry.get("providerMessageId") or len(parts) < 2:
        return False
    if parts[0] != item["text"] or "\n".join(parts) != entry["providerPromptText"]:
        return False
    uploads = home / "uploads"
    stored_images = item.get("images") or []
    if len(images) != len(stored_images):
        return False
    try:
        for part in parts[1:]:
            match = UPLOAD.fullmatch(part)
            if not match:
                return False
            name, path, size = match.groups()
            file = _local_file(path, uploads)
            if not file or file.name != name or file.stat().st_size != int(size):
                return False
        for source, stored in zip(images, stored_images):
            left = _local_file(source, home / "paseo-attachments")
            right = _local_file(stored.get("path"), uploads)
            if not left or not right:
                return False
            with left.open("rb") as a, right.open("rb") as b:
                if hashlib.file_digest(a, "sha256").digest() != hashlib.file_digest(b, "sha256").digest():
                    return False
    except OSError:
        return False
    return True


def _projected_status(history, sid, file):
    turn = history.execute("""
        SELECT t.status,t.rollout_end_ordinal,p.next_rollout_ordinal,p.next_rollout_byte_offset
        FROM thread_turns t JOIN thread_history_projection_state p ON t.thread_id=p.thread_id
        WHERE t.thread_id=? ORDER BY t.rollout_ordinal DESC LIMIT 1
    """, (sid,)).fetchone()
    if not turn or turn["status"] not in ("completed", "interrupted", "failed"):
        return None
    end = turn["rollout_end_ordinal"]
    if end is None or turn["next_rollout_ordinal"] <= end:
        return None
    if file.suffix == ".zst":
        complete = not file.with_suffix("").exists()
    else:
        complete = file.stat().st_size == turn["next_rollout_byte_offset"]
    return turn["status"] if complete else None


def scan(known, since):
    """Discover Desktop chats. CLI-originated threads require an existing Paseo binding."""
    with _db(".codex-global-state.sqlite") as db:
        settings = {k: json.loads(v) for k, v in db.execute("""
            SELECT key,value FROM settings WHERE key IN (
                'local-projects','thread-project-assignments','projectless-thread-ids',
                'client-thread-bindings-v1','thread-user-activity-times-v1',
                'app-server-project-id-by-legacy-project-id-by-host'
            )
        """)}
    desktop = set(settings.get("client-thread-bindings-v1", {}).values())
    desktop.update(tid for host, tid in map(json.loads, settings.get("thread-user-activity-times-v1", {}))
                   if host == "local")
    with _db("state_5.sqlite") as db:
        rows = db.execute("""
            SELECT id,originator,thread_source,rollout_path,cwd,name,title,archived_at,
                   COALESCE(created_at_ms/1000.0,created_at) AS created,
                   COALESCE(updated_at_ms/1000.0,updated_at) AS updated
            FROM threads t
            WHERE ((archived=0 AND archived_at IS NULL)
                OR (archived=1 AND archived_at IS NOT NULL AND id IN (SELECT value FROM json_each(?1))))
              AND source='vscode'
              AND ((originator='Codex Desktop' AND thread_source IN ('user','agent_created_thread'))
                OR (originator='codex_cli_rs' AND (thread_source IS NULL OR thread_source='user')
                    AND id IN (SELECT value FROM json_each(?1))))
              AND attached_thread_parent_id IS NULL AND agent_path IS NULL
              AND agent_role IS NULL AND agent_nickname IS NULL
              AND NOT EXISTS (SELECT 1 FROM thread_spawn_edges e WHERE e.child_thread_id=t.id)
        """, (json.dumps(list(known)),)).fetchall()
        targets = _targets(db, settings) if any(r["originator"] == "codex_cli_rs" for r in rows) else None
    with _db("queue_1.sqlite") as db:
        queued = {r[0] for r in db.execute("SELECT DISTINCT thread_id FROM queued_items")}
    result = []
    with _db("thread_history_1.sqlite") as history:
        history.execute("BEGIN")
        for r in rows:
            sid = r["id"]
            new = sid not in known
            if new and (r["created"] < since or r["thread_source"] != "user" or sid not in desktop):
                continue
            cwd = _path(r["cwd"])
            placement = None
            if r["archived_at"] is not None:
                agent = known[sid]
                if (agent.get("persistence") or {}).get("sessionId") != sid or _path(agent["cwd"]) != cwd:
                    continue
                project = (agent.get("labels") or {}).get("nativeProject") or cwd.name
            elif r["originator"] == "codex_cli_rs":
                route = _paseo_route(known[sid], cwd, targets)
                if not route:
                    continue
                project, placement = route
                if (sid in settings.get("thread-project-assignments", {}) or
                        any(s["provider"]=="codex" and s["sessionId"]==sid
                            for s in known[sid].get("previousSessions", []))):
                    placement = None
            else:
                project = _project(settings, sid, cwd)
            if not project or not cwd.is_absolute() or not cwd.is_dir():
                continue
            file = Path(r["rollout_path"])
            if not file.is_file():
                file = Path(str(file) + ".zst")
                if not file.is_file():
                    continue
            users, human, prompts, finals, activity = _messages(history, sid)
            if not users or (new and not human):
                continue
            status = _projected_status(history, sid, file)
            result.append({
                "id": sid, "provider": "codex", "project": project, "cwd": str(cwd),
                "title": (r["name"] or r["title"] or "").strip(),
                "created": float(r["created"]), "updated": max(r["updated"], file.stat().st_mtime),
                "ready": sid not in queued and status is not None, "users": users,
                "completed": status == "completed",
                "codex_prompts": prompts, "placement": placement, "finals": finals,
                "archived_at": r["archived_at"], "codex_activity": activity,
            })
    return result
