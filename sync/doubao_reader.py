"""Opt-in Doubao Work history. Cloud numbers and ACP UUIDs occupy different namespaces."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import threading
import time
from doubao_projects import desktop_for

LOCAL = Path(os.environ["LOCALAPPDATA"])
ROOT = LOCAL/"doubao_cli"
EXE = ROOT/"app/current/doubao.exe"
MISSING = "〔豆包未提供提问文本〕"
SESSIONS = LOCAL/"DoubaoWork/User Data/Default/.doubaowork/agent_mode/workspace/.sessions"
_cache = {}


def command(*args):
    p = subprocess.run([EXE, *args], stdin=subprocess.DEVNULL, capture_output=True, timeout=100,
                       creationflags=subprocess.CREATE_NO_WINDOW, check=True)
    return p.stdout.decode("utf8")


def account():
    match = re.search(r"(?m)^用户 ID[：:]\s*([0-9]+)\s*$", command("auth","status"))
    if not match:
        raise ValueError("Doubao login required")
    uid = match[1]
    return uid, hashlib.sha256(("doubao:"+uid).encode()).hexdigest()[:16]


def bindings(values):
    pairs = {}
    for key, raw in values.items():
        if key.startswith("acp:session:"):
            record = json.loads(json.loads(raw))
            sid, cloud = key.removeprefix("acp:session:"), record.get("conversationId")
            if not cloud:
                continue
            if (record["id"] != sid or not re.fullmatch("[0-9]+", cloud)
                    or json.loads(values["acp:conversation:"+cloud]) != sid):
                raise ValueError("Inconsistent Doubao binding")
            pairs[sid] = cloud
    return pairs


def index_for(uid):
    index = ROOT/"doubao-cli-pc-login"/uid/"db_storage.json"
    return bindings(json.loads(index.read_bytes())["values"])


def history(rows):
    turns = []
    complete = True
    for row in rows:
        question, answer = row["query"], row["response"]
        if not question.strip() and not answer.strip():
            continue
        if not question.strip() or not answer.strip():
            complete = False
        turns.append({"query":question if question.strip() else MISSING, "response":answer})
    return turns, complete


def export(row, tag, refresh):
    key = tag, row["session_id"]
    cached = _cache.get(key)
    # --resume can append turns without changing the listing timestamp.
    if not refresh and cached and cached[0] == row["updated_at"] and time.monotonic() < cached[1]:
        return cached[2]
    _cache.pop(key,None)
    try:
        data = history(json.loads(command("--export",key[1])))
    except (ValueError, KeyError, subprocess.SubprocessError):
        return None
    _cache[key] = row["updated_at"], time.monotonic()+150, data
    return data


def task_prompts(cloud, turns, tasks):
    """Match a task invocation by its exact prompt, neighbouring questions and final reply."""
    if not tasks:
        return {}
    gaps = [i for i in range(1,len(turns)-1) if turns[i]["query"]==MISSING]
    if not gaps:
        return {}
    found = {}
    for path in (SESSIONS/cloud/"agents").glob("*/system/trajectory.jsonl"):
        questions, replies = [], []
        with path.open(encoding="utf8") as stream:
            for line in stream:
                row = json.loads(line)
                if row["role"]=="user":
                    questions.append(row["content"])
                    replies.append([])
                elif (row["role"]=="assistant" and replies and not row.get("tool_calls")
                      and isinstance(row.get("content"),str) and row["content"].strip()):
                    replies[-1].append(row["content"].strip())
        for n in range(1,len(questions)-1):
            if questions[n] not in tasks or len(replies[n])!=1:
                continue
            hits = [i for i in gaps if turns[i-1]["query"]==questions[n-1]
                    and turns[i+1]["query"]==questions[n+1]
                    and turns[i]["response"].strip().endswith(replies[n][0])]
            if len(hits)==1:
                found.setdefault(hits[0],set()).add(questions[n])
    return {i:next(iter(values)) for i,values in found.items() if len(values)==1}


def recover(cloud, turns, tasks):
    prompts = task_prompts(cloud, turns, tasks)
    return [dict(t,query=prompts[i],recovered=True) if i in prompts else t for i,t in enumerate(turns)]


def compare(stored, turns):
    if len(stored)>len(turns):
        return "review"
    repair = False
    for i, (query, answer) in enumerate(stored):
        turn = turns[i]
        if query.strip()!=turn["query"].strip():
            if query!=MISSING or not turn.get("recovered") or answer!=turn["response"]:
                return "review"
            repair = True
        expected = turn["response"].strip()
        if answer is None and expected and i==len(stored)-1:
            return "pending"
        if (answer or "").strip()!=expected and (answer or "").removeprefix("\n\n---\n\n").strip()!=expected:
            if i==len(stored)-1 and (answer or "").strip() and turn["response"].startswith(answer):
                return "pending"
            return "review"
    return "pending" if repair or len(stored)<len(turns) else "matched"


def check(home, aid, turns):
    with closing(sqlite3.connect((home/"paseo.db").as_uri()+"?mode=ro",uri=True,timeout=3)) as db:
        db.execute("BEGIN")
        if db.execute("SELECT 1 FROM agent_message_queue_items WHERE recipient_id=?", (aid,)).fetchone():
            return "busy"
        rows = db.execute("""SELECT r.row,r.scope_id,r.seq_start FROM timeline_rows r
            JOIN timeline_scopes s ON s.id=r.scope_id
            WHERE s.agent_id=? AND s.subagent_id IS NULL AND r.retired_by IS NULL
              AND r.item_type IN ('user_message','assistant_message','tool_call','provider_switch')
            ORDER BY r.seq_start""",(aid,))
        stored = []
        for raw,scope,seq in rows:
            entry = json.loads(raw)
            item = entry["item"]
            if entry.get("rejected") or item["type"]=="provider_switch":
                return "review"
            if item["type"]=="tool_call" and item.get("name")!="agent_message":
                continue
            text = entry.get("providerPromptText") or item.get("text") or ""
            if item["type"]=="assistant_message":
                if not stored:
                    return "review"
                chunks = db.execute("SELECT text_json FROM timeline_text WHERE scope_id=? AND seq_start=? ORDER BY seq",
                                    (scope,seq))
                stored[-1][1] = text+"".join(json.loads(t[0]) for t in chunks)
            else:
                stored.append([text,None])
        return compare(stored, turns)


def with_message_ids(agent, turns):
    """Keep the IDs that the ACP client will replay after a reconnect."""
    sid = agent["persistence"]["sessionId"]
    if sid.startswith("dbw-"):
        return turns
    with subprocess.Popen([EXE,"acp","serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW) as process:
        timer = threading.Timer(60,process.kill)
        timer.start()
        messages = []
        try:
            for n,(method,params) in enumerate([
                ("initialize",dict(protocolVersion=1,clientInfo=dict(name="paseo",version="0.22.1"),clientCapabilities={})),
                ("session/load",dict(sessionId=sid,cwd=agent["cwd"],mcpServers=[]))]):
                process.stdin.write((json.dumps(dict(jsonrpc="2.0",id=n,method=method,params=params))+"\n").encode())
                process.stdin.flush()
                for line in process.stdout:
                    msg = json.loads(line)
                    if msg.get("id")==n and "result" in msg:
                        break
                    if msg.get("method")!="session/update":
                        return None
                    u = msg["params"]["update"]
                    kind = u["sessionUpdate"]
                    if kind in ("user_message_chunk","agent_message_chunk"):
                        if msg["params"]["sessionId"]!=sid or not u.get("messageId"):
                            return None
                        messages.append((kind,u["messageId"],u["content"].get("text","").strip()))
                else:
                    return None
        finally:
            process.stdin.close()
            process.wait()
            timer.cancel()
    if len(messages)!=2*len(turns):
        return None
    result=[]
    for i,t in enumerate(turns):
        user, reply = messages[2*i:2*i+2]
        if (user[0]!="user_message_chunk" or user[2]!=t["query"].strip()
                or reply[0]!="agent_message_chunk" or reply[2]!=t["response"].strip()):
            return None
        result.append(dict(t,userId=user[1],answerId=reply[1]))
    return result


def append(home, agent, turns):
    data = with_message_ids(agent, turns)
    if not data:
        return "review"
    app = LOCAL/"Programs/Paseo"
    server = app/"resources/app.asar/node_modules/@getpaseo/server"
    file, = (home/"agents").rglob(agent["id"]+".json")
    p = subprocess.run([app/"Paseo.exe","--no-warnings",Path(__file__).with_name("doubao-history.cjs"),
                        server,file,agent["id"],agent["persistence"]["sessionId"],home,agent["updatedAt"]],
                       input=json.dumps(data,ensure_ascii=False).encode(), capture_output=True,
                       creationflags=subprocess.CREATE_NO_WINDOW, env=dict(os.environ,ELECTRON_RUN_AS_NODE="1"),
                       timeout=60,check=True)
    state = json.loads(p.stdout)["state"]
    if state=="changed":
        return "busy"
    if state in ("unchanged","appended") and check(home,agent["id"],turns)=="matched":
        return "refreshed"
    return "review"


def plan(tag, rows, pairs, known, blocked):
    # The same cloud conversation must not be imported again under a second handle.
    reverse = {cloud:sid for sid,cloud in pairs.items()}
    for cloud,row in rows.items():
        key = f"dbw-{tag}-{cloud}"
        native = reverse.get(cloud)
        handles = {key,native} if native else {key}
        existing = handles.intersection(known)
        if len(existing)>1 or handles.intersection(blocked):
            yield row,key,None,"excluded"
        else:
            sid = next(iter(existing), native or key)
            yield row,key,sid,None


def project_label(agent, cloud, projects, managed):
    if cloud not in projects:
        return None
    name = projects[cloud]
    if name and re.search(r"[\r\n,]",name):
        return None
    if agent:
        previous = managed.get(agent["id"],"历史会话")
        current = (agent.get("labels") or {}).get("nativeProject")
        if current and current!=previous:
            return None
        if not name and agent["id"] not in managed:
            return None
    return name or "历史会话"


def cycle(api, config, current, report, apply, manual, immediate):
    settings = api.HERE/"doubao.json"
    opts = json.loads(settings.read_bytes())
    uid, tag = account()
    if opts["account"]!=tag:
        raise ValueError("Doubao account changed")
    listing = json.loads(command("--list","--all","--json"))["result"]
    rows = {row["session_id"]:row for row in listing["sessions"]}
    if listing.get("has_more") or len(rows)!=len(listing["sessions"]) or any(
            not re.fullmatch("[0-9]+",k) for k in rows):
        raise ValueError("Incomplete Doubao listing")
    pairs = index_for(uid)
    known, excluded = api.inventory()
    known = known["doubao"]
    blocked = {sid for provider,sid in excluded if provider=="doubao"}
    blocked.update(k for k,v in known.items() if v["id"] in manual or v.get("previousSessions"))
    bound = set(config["bound"])
    checks = report["codexChecks"]
    counts = Counter()
    report["counts"]["doubao"] = counts
    try:
        desktop = desktop_for(uid)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        desktop = {}
        report["errors"]["doubao:projects"] = type(exc).__name__
        counts["retry"]+=1
    projects = desktop.get("projects",{})
    for agent in known.values():
        checks[agent["id"]] = "review"
    jobs = []
    for row,key,sid,skip in plan(tag,rows,pairs,known,blocked):
        agent = known.get(sid)
        origin = "doubao:"+key
        if not agent and row["session_id"] in desktop.get("notices",()) and row["title"]=="服务通知":
            counts["notification"]+=1
            report["items"][origin]="notification"
            continue
        if agent or skip:
            bound.add(origin)
        if not skip and not agent and (origin in bound or "doubao:"+sid in bound):
            skip = "previously-bound"
        if agent and not api.available(current.get(agent["id"])):
            skip = "busy"
        if not skip and not immediate and datetime.fromisoformat(row["updated_at"]).timestamp()>time.time()-api.STABLE:
            skip = "settling"
        if skip:
            counts[skip]+=1
            if agent and skip in ("busy","settling"):
                checks[agent["id"]]=skip
            continue
        jobs.append((row,origin,sid,agent))
    def read(job):
        row,_,sid,agent=job
        return export(row,tag,immediate or not agent or sid in pairs)
    with ThreadPoolExecutor(max_workers=3) as pool:
        exports = list(pool.map(read,jobs))
    if account()[1]!=tag:
        raise ValueError("Doubao account changed")
    managed = config.get("doubaoProjects",{})
    for (row,origin,sid,agent),data in zip(jobs,exports):
        if data is None or not data[0]:
            counts["unreadable" if data is None else "empty"]+=1
            if agent:
                checks[agent["id"]]="retry"
            continue
        turns,complete = data
        project = project_label(agent,row["session_id"],projects,managed)
        try:
            tasks = desktop.get("tasks",{}).get(row["session_id"],[])
            if not complete and sid.startswith("dbw-") and tasks:
                turns = recover(row["session_id"],turns,tasks)
                complete = all(t["query"]!=MISSING and t["response"].strip() for t in turns)
            if agent:
                state = check(api.HOME,agent["id"],turns)
                if state=="pending" and apply:
                    if not api.available(api.live().get(agent["id"])):
                        state="busy"
                    else:
                        state=append(api.HOME,agent,turns)
            elif not apply:
                state="discover"
            else:
                fresh, hidden = api.inventory()
                if (sid in fresh["doubao"] or ("doubao",sid) in hidden or
                        (sid==origin.removeprefix("doubao:") and row["session_id"] in index_for(uid).values())):
                    counts["changed"]+=1
                    continue
                target = Path(opts["directory"])
                api.cli("agent","import",sid,"--provider","doubao","--cwd",str(target),
                        "--label","nativeProject="+(project or "历史会话"))
                agent = api.inventory()[0]["doubao"][sid]
                bound.add(origin)
                state = check(api.HOME,agent["id"],turns)
                if state=="matched":
                    state="imported"
            if agent:
                args = []
                if state=="imported" and row["title"] and agent.get("title")!=row["title"][:180]:
                    args.extend(["--name",row["title"][:180]])
                if apply and project and state!="busy" and (agent.get("labels") or {}).get("nativeProject")!=project:
                    args.extend(["--label","nativeProject="+project])
                if args:
                    api.cli("agent","update",agent["id"],*args)
                if apply and project and state!="busy":
                    managed[agent["id"]] = project
                badge="matched" if state in ("refreshed","imported") else state
                if badge=="matched" and not complete:
                    badge="review"
                    state="partial"
                    report.setdefault("doubaoPartial",[]).append(agent["id"])
                    report.setdefault("doubaoGaps",{})[agent["id"]]=dict(
                        noQuestion=sum(t["query"]==MISSING for t in turns),
                        noReply=sum(not t["response"].strip() for t in turns),scheduled=bool(tasks))
                checks[agent["id"]]=badge
        except (OSError, KeyError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
            state="retry"
            report["errors"][origin]=type(exc).__name__
            if agent:
                checks[agent["id"]]="retry"
        counts[state]+=1
        report["items"][origin]=state
    if apply:
        config["bound"]=sorted(bound)
        if managed:
            config["doubaoProjects"]=managed


if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser()
    mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--enable",type=Path,metavar="SYNC_STATE")
    mode.add_argument("--task-prompts",action="store_true")
    args=parser.parse_args()
    if args.task_prompts:
        import sys
        request=json.load(sys.stdin.buffer)
        cloud=request["cloud"]
        if not re.fullmatch("[0-9]+",cloud):
            raise ValueError("Invalid conversation")
        tasks=desktop_for(request["uid"]).get("tasks",{}).get(cloud,[])
        print(json.dumps(task_prompts(cloud,history(request["rows"])[0],tasks)))
        sys.exit()
    uid,tag=account()
    index_for(uid)
    directory=Path.home()/"DoubaoWork"/"Paseo"
    directory.mkdir(parents=True,exist_ok=True)
    with (args.enable/"doubao.json").open("x",encoding="utf8") as f:
        json.dump({"directory":str(directory),"account":tag},f)
