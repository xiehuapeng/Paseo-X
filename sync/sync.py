"""Per-host history sync and one-time placement of Paseo-created threads."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import math
import msvcrt
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time
from collections import Counter
from contextlib import closing
from pathlib import Path

import agy_reader
import agy_placement
import codex_placement
import codex_reader
import handoff
import dsh_reader

CODE = Path(__file__).resolve().parent
HERE = Path(os.environ.get("PASEO_X_SYNC_STATE", CODE))
HOME = Path(os.environ.get("PASEO_HOME", Path.home() / ".paseo"))
LOCAL = Path(os.environ["LOCALAPPDATA"])
READERS = {"codex": codex_reader, "agydesktop": agy_reader, "dsh": dsh_reader}
STABLE = 65
INTERVAL = 60
FLAGS = re.I
PROBE = re.compile(
    r"探针|探测|连通性(?:测试|验证)|冒烟|回放验证|适配器验证|验收专用|回归验证|占位会话|临时(?:测试)?会话|测试专用|子线程|"
    r"(?<![a-z])(?:probe\d*|ping|pong|smoke(?:test)?|sandbox|e2e|"
    r"health[-_ ]?check|dry[-_ ]?run|dummy|hello world|subagent|mock|fixture|benchmark|"
    r"temp(?:orary)?[-_ ]?(?:thread|chat|session)|validation[-_ ]?only)(?![a-z])|"
    r"(?:仅|只|请只|请仅)(?:需|要)?(?:回复|输出|回答)|(?:respond|reply|return|say)\s+(?:with\s+)?only\b", FLAGS)
# A request to test a feature is ordinary project work. Match generic test names as a whole.
TEST_LABEL = re.compile(
    r"(?:临时测试|测试(?:一下|会话|线程)?|(?:(?:temp|tmp)[-_ ])?test(?:ing|s|er)?(?:[-_ ](?:thread|chat|session))?)"
    r"[-_ ]?\d*[.!?。！？]*", FLAGS)
THIN = re.compile(r"(?:ok|hi|hello|hey|你好|您好|在吗|你是谁|你是什么模型|[0-9\s.?!！？，。]+)[?！。，! .]*", FLAGS)


def reject_new(row, since):
    if row["created"] < since:
        return "history"
    users = row["users"]
    if not users or not row["title"].strip() or not row["project"].strip():
        return "incomplete"
    fields = (row["title"], row["project"], Path(row["cwd"]).name, *users[:2])
    if any(PROBE.search(text) or TEST_LABEL.fullmatch(text.strip()) for text in fields):
        return "test"
    if len(users) == 1 and (THIN.fullmatch(users[0].strip()) or len(users[0].strip()) < 4):
        return "incomplete"
    return None


class ActiveWriter(RuntimeError):
    pass


def cli(*args):
    # Never send a native title or path through cmd.exe / shell expansion.
    programs = LOCAL / "Programs"
    env = os.environ.copy()
    bundle = programs / "Paseo" / "resources"
    if (programs/"Paseo-Desktop-0.22.1/Paseo.exe").exists():
        bundle = programs/"Paseo-Desktop-0.22.1/resources"
    if (bundle / "app.asar").is_file():
        cmd = [bundle.parent / "Paseo.exe", "--disable-warning=DEP0040",
               bundle / "app.asar.unpacked/dist/daemon/node-entrypoint-runner.js", "node-script",
               bundle / "app.asar/node_modules/@getpaseo/cli/dist/index.js"]
        env.update(ELECTRON_RUN_AS_NODE="1", PASEO_NODE_ENV="production",
                   PASEO_CLI=str(bundle / "bin/paseo.cmd"))
    else:
        cmd = [shutil.which("node"), "--disable-warning=DEP0040",
               programs / "Paseo-CLI/node_modules/@getpaseo/cli/bin/paseo"]
    result = subprocess.run([*cmd, *args, "--json"], capture_output=True, env=env, timeout=180,
                            creationflags=subprocess.CREATE_NO_WINDOW)
    data = None if result.returncode else json.loads(result.stdout)
    if result.returncode or (isinstance(data, dict) and data.get("error")):
        if args[:2] == ("agent", "import") and b"already has an active writer" in result.stderr + result.stdout:
            raise ActiveWriter()
        raise RuntimeError("cli")
    return data


def inventory():
    by_provider = {k: {} for k in READERS}
    by_provider["doubao"] = {}
    excluded = set()
    for path in (HOME / "agents").glob("**/*.json"):
        agent = json.loads(path.read_text("utf-8-sig"))
        for previous in agent.get("previousSessions") or []:
            if previous["provider"]=="doubao" and previous.get("sessionId"):
                excluded.add(("doubao",previous["sessionId"]))
        provider = agent["provider"]
        if provider not in by_provider:
            continue
        sid = handoff.native_id(provider,(agent.get("persistence") or {}).get("sessionId"))
        if not sid:
            continue
        if any(agent.get(k) for k in ("archivedAt", "parentAgentId", "internal", "background")):
            excluded.add((provider, sid))
        elif sid in by_provider[provider]:
            excluded.add((provider, sid))
        else:
            by_provider[provider][sid] = agent
    return by_provider, excluded


def conversation(agent_id, row=None, current=True, *, answers=None, cursor=None):
    prompts = row.get("codex_prompts") if row else None
    with closing(sqlite3.connect((HOME / "paseo.db").as_uri()+"?mode=ro",uri=True,timeout=3)) as db:
        db.execute("BEGIN")
        switches = handoff.markers(db,agent_id) if row else []
        spans = handoff.segments(switches,row.get("provider"),row.get("id"),current) if row else [(0,2**63-1,None)]
        users = []
        for start, end, switch in spans:
            positions = {}
            records = db.execute("""
                SELECT r.row,r.scope_id,r.seq_start FROM timeline_rows r
                JOIN timeline_scopes s ON s.id=r.scope_id WHERE s.agent_id=?
                AND s.subagent_id IS NULL AND r.retired_by IS NULL AND r.item_type='user_message'
                AND r.seq_start>=? AND r.seq_start<? ORDER BY r.seq_start
            """,(agent_id,start,end))
            first = True
            for raw,scope,seq in records:
                entry = json.loads(raw)
                if entry.get("rejected") and (switches or prompts is not None):
                    continue
                text = entry["item"].get("text") or ""
                prompt = entry.get("providerPromptText")
                i = len(users)
                if first and switch and switch["context"]["charCount"]:
                    if prompts is not None:
                        if i >= len(prompts):
                            return None, False
                        mid, parts, images = prompts[i]
                        if not mid or mid != entry.get("providerMessageId") or len(parts)<2:
                            return None, False
                        actual = parts[0]
                        tail = "\n".join(parts[1:])
                        if images or len(parts)>2:
                            stripped = dict(entry, providerPromptText=tail)
                            if not codex_reader.attachment_matches((mid,parts[1:],images),stripped,HOME):
                                return None, False
                        elif tail != text:
                            return None, False
                        if not prompt or not prompt.endswith("\n"+tail):
                            return None, False
                        prefix = prompt[:-len(tail)-1]
                        text = "\n".join(parts)
                    else:
                        if i >= len(row["users"]):
                            return None, False
                        native = row["users"][i]
                        actual, marker, tail = native.rpartition(handoff.END)
                        if not marker or tail.strip()!=text.strip():
                            return None, False
                        actual += marker
                        prefix = (prompt or "").rpartition(handoff.END)[0]+marker
                        text = native
                    if not handoff.verify_prefix(HOME,agent_id,start,switch,prefix,actual):
                        return None, False
                elif prompts is not None and prompt is not None and prompt != text:
                    if i >= len(prompts) or not codex_reader.attachment_matches(prompts[i],entry,HOME):
                        return None, False
                    text = prompt
                if text.strip():
                    users.append(text.strip())
                    positions[len(users)] = (scope,seq)
                    first = False
            if answers is not None:
                if row.get("agy_final") and len(row["users"]) in positions:
                    # ACP assigns its own message IDs. Only compare the reply after the last prompt.
                    scope,seq = positions[len(row["users"])]
                    latest = db.execute("""
                        SELECT seq_start,row FROM timeline_rows
                        WHERE scope_id=? AND seq_start>? AND seq_start<? AND retired_by IS NULL
                          AND item_type='assistant_message' ORDER BY seq_start DESC LIMIT 1
                    """,(scope,seq,end)).fetchone()
                    if latest:
                        text = json.loads(latest[1])["item"].get("text") or ""
                        chunks = db.execute("SELECT text_json FROM timeline_text WHERE scope_id=? AND seq_start=? ORDER BY seq",
                                            (scope,latest[0]))
                        answers["agy"] = text + "".join(json.loads(c[0]) for c in chunks)
                # Progress from the next turn can precede its first user message.
                for index,mid,_ in row.get("finals", []):
                    if index not in positions:
                        continue
                    scope,seq = positions[index]
                    until = positions[index+1][1] if index+1 in positions else end
                    parts = db.execute("""
                        SELECT seq_start,row FROM timeline_rows
                        WHERE scope_id=? AND seq_start>? AND seq_start<? AND retired_by IS NULL
                          AND item_type='assistant_message' AND json_extract(row,'$.item.messageId')=?
                        ORDER BY seq_start
                    """, (scope,seq,until,mid)).fetchall()
                    if not parts:
                        continue
                    if len(parts)>1:
                        # Sequence numbers can have gaps. Only adjacent live rows form one reply.
                        count = db.execute("""
                            SELECT count(*) FROM timeline_rows WHERE scope_id=? AND retired_by IS NULL
                              AND seq_start BETWEEN ? AND ?
                        """, (scope,parts[0][0],parts[-1][0])).fetchone()[0]
                        if count!=len(parts):
                            return None, False
                    text = []
                    previous = None
                    for part_seq,raw in parts:
                        entry = json.loads(raw)
                        source = (entry.get("turnId"),entry.get("provider"))
                        if previous is not None and source!=previous:
                            return None, False
                        previous = source
                        text.append(entry["item"].get("text") or "")
                        chunks = db.execute("""
                            SELECT text_json FROM timeline_text
                            WHERE scope_id=? AND seq_start=? ORDER BY seq
                        """, (scope,part_seq))
                        text.extend(json.loads(c[0]) for c in chunks)
                    answers[index,mid] = "".join(text)
        pending = db.execute("SELECT 1 FROM agent_message_queue_items WHERE recipient_id=? LIMIT 1",
                             (agent_id,)).fetchone()
        if cursor is not None:
            # Match the daemon's timeline head in the same snapshot as the verified messages.
            head = db.execute("""SELECT epoch,next_seq-1 FROM timeline_scopes
                                 WHERE agent_id=? AND subagent_id IS NULL""", (agent_id,)).fetchone()
            if head:
                cursor.update(epoch=head[0], seq=head[1])
    return users, bool(pending)


def compare(row, stored):
    native = [x.strip() for x in row["users"] if x.strip()]
    if native == stored:
        return "matched"
    if stored and len(native)>len(stored) and native[:len(stored)] == stored:
        return "pending"
    return "review"


def check_history(agent_id, row, cursor=None):
    finals = row.get("finals", [])
    answers = {}
    past, queued = conversation(agent_id, row, answers=answers if finals or row.get("agy_final") else None, cursor=cursor)
    state = compare(row, past)
    if state=="matched" and "agy_final" in row:
        actual = answers.get("agy", "").removeprefix("\n\n---\n\n").strip()
        if not row["agy_final"] or actual!=row["agy_final"]:
            return "review", queued, past
    if state == "review" or finals is None:
        return "review", queued, past
    for n, mid, expected in finals:
        if n > len(past):
            continue
        actual = answers.get((n,mid))
        # Older Paseo imports kept the separator before the final answer.
        if actual is not None:
            if actual not in (expected, "\n\n---\n\n"+expected):
                return "review", queued, past
        elif n == len(past):
            state = "pending"
        else:
            return "review", queued, past
    return state, queued, past


def stable(row, now, immediate=False):
    if not row["ready"]:
        return False
    if row["updated"] <= now-STABLE:
        return True
    # A fresh native answer can skip the delay only after the projection caught up.
    return bool(immediate and row["provider"] == "codex" and row["completed"] and row["finals"]
                and row["finals"][-1][0] == len(row["users"])
                and not (codex_reader.HOME/"thread-writer-locks"/(row["id"]+".lock")).exists())


def available(agent):
    return bool(agent and agent["status"] in {"closed","idle"} and not agent.get("waitingOn")
                and not agent.get("background") and not agent.get("archivedAt"))


def live():
    return {a["id"]:a for a in cli("ls","--global")}


def label(agent,row,state,new=False):
    project = row["project"]
    if not project or re.search(r"[\r\n,]",project):
        return False
    args=[]
    labels=agent.get("labels") or {}
    for key,val in (("nativeProject",project),("nativeSync",state)):
        if labels.get(key)!=val:
            args.extend(["--label",key+"="+val])
    if new and row["title"] and agent.get("title")!=row["title"]:
        args.extend(["--name",row["title"][:180]])
    if args:
        cli("agent","update",agent["id"],*args)
    return True


def write_json(name, data):
    tmp = HERE / (name+".tmp")
    with tmp.open("w", encoding="utf8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2, allow_nan=False)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(HERE/name)


class InvalidState(ValueError):
    pass


def read_json(name):
    try:
        return json.loads((HERE/name).read_text("utf-8-sig"))
    except (FileNotFoundError, ValueError):
        return None


def valid_state(state):
    return (isinstance(state, dict)
            and type(state.get("since")) in (int, float) and math.isfinite(state["since"])
            and isinstance(state.get("bound"), list) and all(isinstance(s, str) for s in state["bound"])
            and isinstance(state.get("writerWait", []), list)
            and isinstance(state.get("retry"), dict)
            and all(type(v) in (int, float) for v in state["retry"].values())
            and all(isinstance(state.get(k, {}), dict) for k in ("placements", "agyPlacements", "codexArchives", "agyArchives"))
            and all(type(state.get(k, 0)) is int for k in ("cycles", "imported", "refreshed")))


def save_state(state):
    write_json("state.json", state)
    write_json("state.last-good.json", state)


def load_state(since, apply):
    state = read_json("state.json")
    backup = read_json("state.last-good.json")
    if valid_state(state):
        if apply and backup != state:
            write_json("state.last-good.json", state)
        return state, False
    if valid_state(backup):
        if apply:
            write_json("state.json", backup)
        return backup, True
    # Resetting the cutoff or losing past bindings can silently skip or re-import threads.
    if any((HERE / name).exists() for name in ("state.json", "state.last-good.json", "status.json")):
        raise InvalidState("Restore a valid sync state from this host before retrying")
    state = {"since":since if since is not None else time.time(), "bound":[], "retry":{}}
    if apply:
        save_state(state)
    return state, False


def align_acp(agent, row, stored):
    """Legacy ACP imports have no message IDs. Match a complete prefix before tagging."""
    sid = row["id"]
    dbfile = HOME / "paseo.db"
    with closing(sqlite3.connect(dbfile.as_uri()+"?mode=rw",uri=True,timeout=3)) as db:
        db.execute("BEGIN IMMEDIATE")
        records = db.execute("""
            SELECT r.scope_id,r.seq_start,r.row FROM timeline_rows r
            JOIN timeline_scopes s ON s.id=r.scope_id
            WHERE s.agent_id=? AND s.subagent_id IS NULL AND r.retired_by IS NULL
              AND s.rewind IS NULL AND s.provider_switch IS NULL AND s.active_segment_start_seq=0
              AND r.item_type='user_message' ORDER BY r.seq_start
        """,(agent["id"],)).fetchall()
        history=[json.loads(s[2]) for s in records]
        if (not stored or [x["item"]["text"].strip() for x in history]!=stored
                or compare(row,stored)!="pending"
                or any(x["provider"]!=row["provider"] for x in history)):
            return False
        ids, edits = [], []
        for i, (entry, (scope,seq,raw)) in enumerate(zip(history,records)):
            item = entry["item"]
            mid = entry.get("providerMessageId") or item.get("messageId") or f"native:{sid}:{i}"
            ids.append(mid)
            if not entry.get("providerMessageId") and (not item.get("messageId") or item.get("clientMessageId")):
                # A submitted but unacknowledged row must not be promoted by a guessed match.
                if item.get("clientMessageId"):
                    return False
                edits.append((mid,scope,seq,raw))
        maps=HOME/"native-sync-ids"
        maps.mkdir(exist_ok=True)
        dest=maps/(hashlib.sha256(sid.encode()).hexdigest()+".json")
        tmp=dest.with_suffix(".tmp")
        mapping = ids
        if row["provider"] == "agydesktop":
            # Distinguish adjacent user turns from chunks of a single prompt.
            mapping = {"ids": ids, "ends": [hashlib.sha256(t.encode()).hexdigest() for t in row["users"]]}
        tmp.write_text(json.dumps(mapping),encoding="utf8")
        tmp.replace(dest)
        if edits:
            backup=HERE.parent/"backups/sync-v1"/("metadata-"+agent["id"]+".json")
            backup.parent.mkdir(parents=True,exist_ok=True)
            if not backup.exists():
                with backup.open("x",encoding="utf8") as out:
                    json.dump([{"scope":scope,"seq":seq,"before":json.loads(raw)} for _,scope,seq,raw in edits],out)
            for mid,scope,seq,raw in edits:
                result=db.execute("""UPDATE timeline_rows SET row=json_set(row,'$.providerMessageId',?)
                    WHERE scope_id=? AND seq_start=? AND row=? AND json_type(row,'$.providerMessageId') IS NULL""",
                    (mid,scope,seq,raw))
                if result.rowcount!=1:
                    return False
            db.commit()
    return True


def verify(agent_id, row, cursor=None):
    for interval in (0,0.4,1,2):
        time.sleep(interval)
        if check_history(agent_id,row,cursor)[:2]==("matched",False):
            return True
    return False

def history_owner(agent, sid, live_agent):
    """Accept closed, explicitly parked, or still dormant since the daemon restarted."""
    status = agent.get("lastStatus")
    if status != live_agent["status"]:
        return None
    if status == "closed":
        return 0
    if status != "idle" or any(live_agent.get(k) for k in
                               ("activeTurn", "localWaitingOn", "nextTurnPending", "pendingPermissions")) or (
            live_agent.get("backgroundWork") or {}).get("count"):
        return None
    try:
        marker = json.loads((HOME/"paseo-x/idle"/(sid+".json")).read_text("utf-8-sig"))
    except FileNotFoundError:
        # Stored idle snapshots survive a daemon restart without a live provider.
        updated = agent.get("updatedAt")
        if (updated and not agent.get("resumeOnStartup")
                and not (codex_reader.HOME/"thread-writer-locks"/(sid+".lock")).exists()
                and datetime.fromisoformat(updated) < datetime.fromisoformat(cli("daemon","status")["startedAt"])):
            return "stored:"+updated
        return None
    except (OSError, ValueError):
        return None
    if (isinstance(marker, dict) and marker.get("parked") is True and marker.get("pid") == 0
            and marker.get("agentId") == agent["id"] and marker.get("threadId") == sid
            and type(marker.get("wrapperPid")) is int and marker["wrapperPid"] > 0):
        return marker["wrapperPid"]


def codex_increment(agent,row,home=None,wrapper_pid=0):
    home = home or HOME
    installed = LOCAL/"Programs"
    env=os.environ.copy()
    app=installed/"Paseo-Desktop-0.22.1"
    if not app.exists():app=installed/"Paseo"
    if (app/"resources/app.asar").is_file():
        program=app/"Paseo.exe"
        modules=app/"resources/app.asar/node_modules"
        env["ELECTRON_RUN_AS_NODE"]="1"
    else:
        program=shutil.which("node")
        modules=installed/"Paseo-CLI/node_modules"
    paths=list((home/"agents").glob("**/"+agent["id"]+".json"))
    if len(paths)!=1:
        return "changed"
    args=[program,"--no-warnings",CODE/"codex-history.cjs", modules/"@getpaseo/server",
          paths[0],agent["id"],row["id"],str(len(row["users"])),home,str(wrapper_pid),
          agent.get("updatedAt") or ""]
    p=subprocess.run(args,env=env,timeout=90,creationflags=subprocess.CREATE_NO_WINDOW,capture_output=True)
    if p.returncode:
        raise RuntimeError("codex-history")
    return json.loads(p.stdout)["state"]


def process(row,agent,cycle,config,apply,immediate=False,report=None):
    sid,provider=row["id"],row["provider"]
    origin = provider+":"+sid
    new=not agent
    wrapper_pid = None
    activity = row.get("codex_activity") or row.get("agy_activity")
    cursor = {} if activity else None
    now=time.time()
    if new:
        if origin in config["bound"]:
            return "previously-bound"
        skip=reject_new(row,config["since"])
        if skip:
            return skip
        state="discover"
    else:
        state,queued,past=check_history(agent["id"],row,cursor)
        if queued or not available(cycle.get(agent["id"])):
            return "busy"
        if state=="pending" and provider=="codex":
            wrapper_pid=history_owner(agent,sid,cycle[agent["id"]])
        if state=="pending" and agent.get("previousSessions"):
            # A resumed ID spanning several segments cannot be replayed as a single prefix.
            if wrapper_pid is None or any(p["provider"]==provider and p["sessionId"]==sid for p in agent["previousSessions"]):
                state="review"
        if state=="pending" and provider=="codex" and wrapper_pid is None:
            return "busy"
    if not stable(row,now,immediate):
        state="busy" if not row["ready"] else "settling"
    if not apply:
        return state
    if state in {"pending","discover"}:
        retry_key=origin+(":history" if wrapper_pid is not None else "")
        if config["retry"].get(retry_key,0)>now:
            return "retry"
        current=live()
        jobs,excluded=inventory()
        present=jobs[provider].get(sid)
        if (provider,sid) in excluded or (present or {}).get("id")!=(agent or {}).get("id"):
            return "changed"
        updated=next((r for r in READERS[provider].scan(jobs[provider],config["since"])
                      if r["id"]==sid),None)
        if not updated or updated!=row or not stable(updated,time.time(),immediate):
            return "changed"
        if new:
            if not Path(row["cwd"]).is_dir() or re.search(r"[\r\n,]",row["project"]):
                return "review"
            cli("agent","import",handoff.import_id(provider,sid),"--provider",provider,"--cwd",row["cwd"],
                "--label","nativeProject="+row["project"])
            for delay in (0.15,0.5,1,2):
                time.sleep(delay)
                agent=inventory()[0][provider].get(sid)
                if agent:
                    break
            if not agent:
                return "retry"
            config["bound"].append(origin)
        else:
            checked,queued,past=check_history(agent["id"],row)
            if queued or not available(current.get(agent["id"])) or checked!="pending":
                return "changed"
            if provider in {"dsh","agydesktop"} and not align_acp(agent,row,past):
                label(agent,row,"review")
                return "review"
            if provider=="codex":
                # Reload can interrupt a turn started since the last live snapshot.
                if history_owner(present,sid,current[agent["id"]])!=wrapper_pid:
                    return "changed"
                merged=codex_increment(agent,row,wrapper_pid=wrapper_pid)
                if merged=="changed":
                    return "changed"
                if merged not in {"appended","unchanged"}:
                    label(agent,row,"review")
                    config["retry"][retry_key]=now+1800
                    return "review"
            else:
                try:
                    cli("agent","reload",agent["id"])
                except (RuntimeError, subprocess.TimeoutExpired):
                    label(agent,row,"retry")
                    raise
        if verify(agent["id"],row,cursor):
            state="imported" if new else "refreshed"
            config["retry"].pop(origin,None)
            config["retry"].pop(retry_key,None)
        else:
            state="retry"
            config["retry"][retry_key]=now+1800
    if agent:
        badge="matched" if state in {"imported","refreshed"} else state
        if not label(agent,row,badge,new):
            return "review"
        if provider in {"codex","agydesktop"} and report is not None and badge=="matched":
            report["codexChecks"][agent["id"]]=badge
            if cursor:
                report["codexActivity"][agent["id"]]={**activity,**cursor}
    return state


def place_once(agent, row, config, apply):
    sid = row["id"]
    if sid in config.get("placements", {}):
        return "handled"
    kind, target = row["placement"]
    if not target:
        return "unmapped"
    shelf = HOME / "sidebar-state-v2.json"
    if shelf.exists() and any(item["kind"] == "agent" and item["id"] == agent["id"]
                              for item in json.loads(shelf.read_text("utf8"))):
        return "shelved"
    stored, queued = conversation(agent["id"], row)
    if queued or compare(row, stored) not in {"matched", "pending"}:
        return "waiting"
    if not apply:
        return "wouldPlace"
    outcome = codex_placement.place(sid, kind, target)
    # Even if the user later removes the assignment, do not move this thread again.
    config.setdefault("placements", {})[sid] = {kind: target, "result": outcome}
    save_state(config)
    return outcome


def place_agy_once(agent, row, config, apply):
    sid = row["id"]
    # Hub may rebuild the SQLite index from an older CLI summary on startup.
    # Only default-cli-project rows are candidates; keep any real project move.
    previous = config.get("agyPlacements", {}).get(sid)
    if previous and previous != row["agy_target"]:
        return "changed"
    if not apply:
        return "wouldPlace"
    current = live().get(agent["id"])
    stored, queued = conversation(agent["id"], row)
    if queued or not available(current) or compare(row, stored) != "matched":
        return "waiting"
    outcome = agy_placement.place(Path.home(), row, HERE / "backups" / "agy-placement" / sid)
    if outcome == "placed":
        config.setdefault("agyPlacements", {})[sid] = row["agy_target"]
        save_state(config)
    return outcome


def agy_archives(known, excluded, flags, previous):
    # An absent index is not evidence of a restore. Only keep the same agent/thread binding.
    archives = {}
    for sid, agent in known.items():
        if ("agydesktop",sid) in excluded or flags.get(sid) is False:
            continue
        aid = agent["id"]
        saved = previous.get(aid)
        if saved and saved["threadId"]==sid:
            archives[aid] = saved
        elif flags.get(sid):
            archives[aid] = {"threadId":sid,"name":agent.get("title") or "反重力",
                             "at":datetime.now(timezone.utc).isoformat()}
    return archives


def cycle(config, apply, immediate=False):
    jobs, excluded=inventory()
    current=live()
    writer_wait=[]
    result={"started":time.time(),"apply":apply,"counts":{},"items":{},"errors":{},
            "codexChecks":{},"codexActivity":{}}
    archives=config.get("codexArchives", {})
    if archives:
        bound_ids={a["id"]:sid for sid,a in jobs["codex"].items() if ("codex",sid) not in excluded}
        archives={aid:v for aid,v in archives.items() if bound_ids.get(aid)==v["threadId"]}
    shelf=HOME/"sidebar-state-v2.json"
    manual={x["id"] for x in json.loads(shelf.read_text("utf-8-sig"))
            if x["kind"]=="agent"} if shelf.exists() else set()
    if apply:
        # A new segment may not have received its native ID yet.
        for path in (HOME / "agents").rglob("*.json"):
            a=json.loads(path.read_text("utf-8-sig"))
            if (a.get("previousSessions") and not (a.get("labels") or {}).get("originAgent")
                    and available(current.get(a["id"]))):
                try:
                    cli("agent","update",a["id"],"--label","originAgent="+a["previousSessions"][0]["provider"])
                    # The CLI merges labels with current server-side state.
                except RuntimeError:
                    result["errors"]["origin:"+a["id"]]="update"
        bound=set(config["bound"])
        bound.update(p+":"+s for p in jobs for s in jobs[p])
        bound.update(p+":"+s for p,s in excluded)
        config["bound"]=sorted(bound)
    for provider,reader in READERS.items():
        counts=Counter()
        known=jobs[provider]
        try:
            if provider=="agydesktop":
                flags={}
                rows=reader.scan(known,config["since"],archive_flags=flags)
                mirrored=agy_archives(known,excluded,flags,config.get("agyArchives",{}))
                if apply and (mirrored or "agyArchives" in config):
                    config["agyArchives"]=mirrored
            else:
                rows=reader.scan(known,config["since"])
        except Exception as exc:
            result["errors"][provider]=type(exc).__name__
            continue
        missing=set(known)-{r["id"] for r in rows}
        if provider=="agydesktop":
            for sid in known:
                aid=known[sid]["id"]
                if aid in mirrored:
                    missing.discard(sid)
                    state="shelved" if aid in manual else "archived"
                    result["items"][provider+":"+sid]=state
                    counts[state]+=1
                elif sid in missing and (provider,sid) not in excluded and aid not in manual:
                    result["codexChecks"][aid]="review"
            rows=[r for r in rows if known.get(r["id"],{}).get("id") not in mirrored]
        counts["notIndexed"]=len(missing)
        for row in rows:
            sid=row["id"]
            key=provider+":"+sid
            agent=known.get(sid)
            if (provider,sid) in excluded:
                counts["excluded"]+=1
                continue
            if provider=="agydesktop" and agent and agent["id"] in manual:
                counts["shelved"]+=1
                continue
            if provider=="codex" and agent:
                if row.get("archived_at") is None:
                    archives.pop(agent["id"],None)
                elif agent["id"] in manual:
                    counts["shelved"]+=1
                    continue
            if row.get("placement"):
                try:
                    placement=place_once(agent,row,config,apply)
                except Exception as exc:
                    placement="error"
                    result["errors"]["placement:"+sid]=type(exc).__name__
                result.setdefault("placements",{})[sid]=placement
            try:
                state=process(row,agent,current,config,apply,immediate,result)
            except ActiveWriter:
                config["retry"][key]=time.time()+300
                writer_wait.append(key)
                state="busy"
            except Exception as exc:
                state="error"
                result["errors"][key]=type(exc).__name__
                if apply:
                    suffix=":history" if provider=="codex" and agent else ""
                    config["retry"][key+suffix]=time.time()+300
            if state=="retry" and key in config.get("writerWait", []):
                writer_wait.append(key)
                state="busy"
            result["items"][key]=state
            counts[state]+=1
            if provider in {"codex","agydesktop"} and agent:
                badge="matched" if state=="refreshed" else state
                result["codexChecks"][agent["id"]]=badge if badge in {
                    "matched","busy","settling","pending","retry"} else "review"
                if provider=="codex" and badge=="matched" and row.get("archived_at") is not None:
                    archives[agent["id"]]={"threadId":sid,"name":agent.get("title") or row["title"] or "Codex",
                        "at":datetime.fromtimestamp(row["archived_at"],timezone.utc).isoformat()}
            if row.get("agy_target") and state == "matched":
                try:
                    placement = place_agy_once(agent, row, config, apply)
                except Exception as exc:
                    placement = "error"
                    result["errors"]["placement:"+sid] = type(exc).__name__
                result.setdefault("placements", {})[sid] = placement
        result["counts"][provider]=dict(counts)
    if (HERE/"doubao.json").is_file():
        try:
            import doubao_reader
            doubao_reader.cycle(sys.modules[__name__],config,current,result,apply,manual,immediate)
        except Exception as exc:
            result["errors"]["doubao"]=type(exc).__name__
    result["finished"]=time.time()
    result["writerBusy"]=len(writer_wait)
    if apply:
        if archives or "codexArchives" in config:
            config["codexArchives"]=archives
        if writer_wait or "writerWait" in config:
            config["writerWait"]=writer_wait
        for k in ["imported","refreshed"]:
            config[k]=config.get(k,0)+sum(v.get(k,0) for v in result["counts"].values())
        config["cycles"]=config.get("cycles",0)+1
        save_state(config)
    return result


def record_status(result, watch, recovered, request_id=None):
    previous = read_json("status.json")
    if not isinstance(previous, dict):
        previous = {}
    failures = previous.get("consecutiveFailures")
    # Keys containing ':' refer to one thread and have their own retry/review path.
    errors = {key:value for key,value in result["errors"].items() if ":" not in key}
    last = previous.get("lastSuccess", previous.get("finished") if previous.get("errors") == {} else None)
    result["manualSync"] = ({"id":request_id, "ok":not result["errors"]} if request_id is not None
                            else previous.get("manualSync"))
    result.update(watch=watch, healthErrors=errors, recoveredAt=recovered or previous.get("recoveredAt"),
                  lastSuccess=last if errors else result["finished"],
                  consecutiveFailures=(failures+1 if type(failures) is int else 1) if errors else 0)
    write_json("status.json", result)


def sync_once(since, watch, request_id=None):
    recovered = None
    try:
        config, restored = load_state(since, True)
        if restored:
            recovered = time.time()
        result = cycle(config, True, immediate=request_id is not None)
    except Exception as exc:
        scope = "state" if isinstance(exc, InvalidState) else "storage" if isinstance(exc, OSError) else "host"
        result = {"finished": time.time(), "errors": {scope: type(exc).__name__}}
        record_status(result, watch, recovered, request_id)
        if not watch:
            raise
    else:
        record_status(result, watch, recovered, request_id)
    return result


def wait_for_sync(receipt, deadline):
    last = receipt["id"] if receipt else 0
    while True:
        try:
            signal = read_json("sync-now.json")
        except OSError:
            signal = None
        request_id = signal.get("id") if isinstance(signal,dict) else None
        if type(request_id) is int and request_id > last and 0 <= time.time()*1000-request_id <= 120000:
            return request_id
        remaining = deadline-time.monotonic()
        if remaining <= 0:
            return None
        time.sleep(min(remaining,0.5))


def watch_worker(since):
    request_id = None
    while True:
        try:
            report = sync_once(since, True, request_id)
        except OSError:
            # Retry without releasing the lock or spinning on an unwritable report.
            time.sleep(INTERVAL)
            request_id = None
            continue
        if request_id is None:
            deadline = time.monotonic()+INTERVAL
        # A click during this pass belongs to the next pass, even if the current one succeeded.
        request_id = wait_for_sync(report["manualSync"], deadline)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--apply",action="store_true")
    parser.add_argument("--watch",action="store_true")
    parser.add_argument("--since",type=float)
    args=parser.parse_args()
    if args.watch and not args.apply:
        parser.error("--watch requires --apply")
    if args.apply:
        handle=(HERE/"worker.lock").open("a+b")
        msvcrt.locking(handle.fileno(),msvcrt.LK_NBLCK,1)
    if args.watch:
        watch_worker(args.since)
    if args.apply:
        report=sync_once(args.since, False)
    else:
        config, _=load_state(args.since, False)
        report=cycle(config, False)
    print(json.dumps({"counts":report["counts"],"errors":report["errors"],
                      "placements":Counter(report.get("placements",{}).values()),
                      "seconds":round(report["finished"]-report["started"],2)}))


if __name__=="__main__":
    main()
