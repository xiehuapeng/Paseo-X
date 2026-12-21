"""Switch only an idle x.3 host. Run from the staged kit outside both program trees."""
import json, os, time, shutil, subprocess, sys, sqlite3
from pathlib import Path
from contextlib import closing
import manage as m
import agy_provider as agy
from manage import D,P,ROOT,SRC,SIDE,TARGET,STATE,OLD,BASE,PROGRAMS,read,need,digest,put
import sync

KIT=ROOT/"kit"
PREV=ROOT/("kit-"+OLD)
B=ROOT/("pre-"+m.VERSION)
OLDAPP=PROGRAMS/"Paseo"
STANDALONE=(D/"open-paseo-desktop.pyw").is_file()
PLUGIN=TARGET.parent/agy.NAME
CLI=PROGRAMS/"Paseo-CLI"
OLDCLI=PROGRAMS/"Paseo-CLI-0214"
NEWCLI=PROGRAMS/"Paseo-CLI-0221"
APP22=PROGRAMS/"Paseo-Desktop-0.22.1"
APP21=PROGRAMS/"Paseo-Desktop-0.21.4"

def ps(script):
    subprocess.run(["powershell.exe","-NoProfile","-Command","$ErrorActionPreference='Stop';"+script],
                   check=True,creationflags=subprocess.CREATE_NO_WINDOW,timeout=65)

def task(verb,name):
    ps(verb+"-ScheduledTask -TaskName "+name)

def old_cli(*args):
    cmd=CLI/"node_modules/.bin/paseo.cmd" if STANDALONE else OLDAPP/"resources/bin/paseo.cmd"
    return json.loads(subprocess.check_output([cmd,*args,"--json"],timeout=40,creationflags=subprocess.CREATE_NO_WINDOW))

def stage():
    need(SRC==ROOT/"stage-0221" and not PREV.exists(),"Use the independent stage directory")
    st=old_cli("daemon","status")
    need(st["daemonVersion"]=="0.21.4" and st["desktopManaged"]!=STANDALONE,"Expected x.3")
    need(subprocess.check_output([APP22/"resources/bin/paseo.cmd","--version"],text=True).strip()==BASE,"Desktop version")
    if STANDALONE:
        need(read(NEWCLI/"node_modules/@getpaseo/cli/package.json")["version"]==BASE,"CLI version")
    cfg=read(P/"config.json")
    side=Path(cfg["plugins"][SIDE]["path"])
    need(side==ROOT/"releases"/OLD/SIDE,"Expected x.3 sidebar")
    for name,h in read(ROOT/("rollback-"+OLD+".json"))["deployed"].items():
        need(digest(side/name)==h,"Existing sidebar changed: "+name)
    profile=m.extract(side)
    TARGET.mkdir(exist_ok=True,parents=True)
    files={}
    for folder in ("client","server","shared","tests",""):
        for f in (SRC/SIDE/folder).glob("*"):
            if not f.is_file() or f.suffix not in (".json",".ts",".tsx",".mjs"):continue
            rel=f.relative_to(SRC/SIDE).as_posix()
            dest=TARGET/rel
            dest.parent.mkdir(parents=True,exist_ok=True)
            put(dest,m.render(rel,f.read_bytes(),profile))
            files[SIDE+"/"+rel]=digest(dest)
    need(m.extract(TARGET)==profile,"Host profile changed")
    need(read(TARGET/"node_modules/@getpaseo/client/package.json")["version"]==BASE,"Install matching SDK")
    agy.build(APP22/"resources",PLUGIN)
    for f in PLUGIN.rglob("*"):
        if f.is_file():files[f.relative_to(TARGET.parent).as_posix()]=digest(f)
    changed={}
    for src,dst in m.assets():
        rel=src.relative_to(SRC).as_posix()
        need(digest(KIT/rel)==digest(dst),"Runtime drift: "+rel)
        if digest(src)!=digest(dst):changed[rel]=str(dst)
    STATE.write_text(json.dumps(dict(previous=str(side),deployed=files,changed=changed),indent=2),"utf8")
    print("Staged",len(files),"plugin files and",len(changed),"runtime files")

def idle():
    return all(a["status"] in ("idle","closed") and not a.get("waitingOn") for a in old_cli("ls","--global"))

def stop():
    if STANDALONE:
        old_cli("daemon","stop","--keep-terminals")
        for _ in range(30):
            if not subprocess.call(["powershell.exe","-NoProfile","-Command",
                    "if((Get-ScheduledTask Paseo-HomeDesktop).State -eq 'Running'){exit 1}"],
                    creationflags=subprocess.CREATE_NO_WINDOW):return
            time.sleep(1)
        raise RuntimeError("Service did not stop")
    else:
        daemon_pid=old_cli("daemon","status")["pid"]
        ps(r"""$w=Get-Process Paseo | Where-Object {$_.Path -eq "$env:LOCALAPPDATA\Programs\Paseo\Paseo.exe" -and $_.MainWindowHandle -ne 0}
if(@($w).Count -ne 1 -or !$w.CloseMainWindow()){throw 'No single desktop window'}
if(!$w.WaitForExit(45000)){throw 'Desktop still active'}""")
        time.sleep(2)
        if subprocess.call(["powershell.exe","-NoProfile","-Command",
                "if(Get-Process -Id "+str(daemon_pid)+" -ErrorAction SilentlyContinue){exit 1}"],
                creationflags=subprocess.CREATE_NO_WINDOW):
            old_cli("daemon","stop","--keep-terminals")
    time.sleep(2)

def start():
    if STANDALONE:task("Start","Paseo-HomeDesktop")
    else:
        env={k:v for k,v in os.environ.items() if not k.startswith("PASEO_") and k!="ELECTRON_RUN_AS_NODE"}
        subprocess.Popen([OLDAPP/"Paseo.exe"],cwd=OLDAPP,env=env,close_fds=True)

def wait_ready(version,server):
    for _ in range(35):
        time.sleep(2)
        try:
            st=old_cli("daemon","status")
            if st.get("daemonVersion")==version and st.get("serverId")==server:return
        except (subprocess.SubprocessError,ValueError):pass
    raise RuntimeError("Daemon not ready")

def rename(src,dest):
    for _ in range(15):
        try:
            src.rename(dest)
            return
        except PermissionError:time.sleep(1)
    src.rename(dest)

def save(path):
    target=B/path.relative_to(D)
    target.parent.mkdir(exist_ok=True,parents=True)
    shutil.copy2(path,target)
    need(digest(path)==digest(target),"Backup mismatch")

def config():
    cfg=read(P/"config.json")
    cfg["plugins"][SIDE]["path"]=str(TARGET)
    agy.register(cfg,PLUGIN,D/"acp/bridge.cjs")
    put(P/"config.json",json.dumps(cfg,ensure_ascii=False,indent=2).encode())
    moved=0
    for f in (P/"agents").rglob("*.json"):
        a=read(f)
        if not agy.upgrade_handle(a):continue
        to=B/"agents"/f.relative_to(P/"agents")
        to.parent.mkdir(exist_ok=True,parents=True)
        shutil.copy2(f,to)
        put(f,json.dumps(a,ensure_ascii=False,indent=2).encode())
        moved+=1
    print("Converted legacy handles",moved,flush=True)

def restore():
    # Only undo conversion metadata. Never roll back the timeline or erase new conversations.
    if PREV.exists():
        if KIT.exists():rename(KIT,ROOT/("inactive-"+m.VERSION))
        rename(PREV,KIT)
    for name,dest in read(STATE)["changed"].items():
        f=Path(dest)
        copy=B/f.relative_to(D)
        if copy.exists():put(f,copy.read_bytes())
    if (B/"open-paseo-desktop.pyw").exists():
        shutil.copy2(B/"open-paseo-desktop.pyw",D/"open-paseo-desktop.pyw")
    if (B/"config.json").exists():
        cfg=read(P/"config.json")
        prev=read(B/"config.json")
        cfg["plugins"].pop(agy.NAME,None)
        cfg["plugins"][SIDE]=prev["plugins"][SIDE]
        cfg["agents"]["providers"]["agydesktop"]=prev["agents"]["providers"]["agydesktop"]
        put(P/"config.json",json.dumps(cfg,ensure_ascii=False,indent=2).encode())
        for f in (P/"agents").rglob("*.json"):
            a=read(f)
            if a["provider"]!="agydesktop" or not a.get("persistence"):continue
            h=a["persistence"]
            h["sessionId"]=sync.handoff.native_id("agydesktop",h["sessionId"])
            (h.get("metadata") or {}).pop("pluginProviderPersistence",None)
            put(f,json.dumps(a,ensure_ascii=False,indent=2).encode())
    if STANDALONE and OLDCLI.exists():
        if CLI.exists():rename(CLI,NEWCLI)
        rename(OLDCLI,CLI)
    if not STANDALONE and APP21.exists():
        if OLDAPP.exists():rename(OLDAPP,APP22)
        rename(APP21,OLDAPP)

def switch():
    need(SRC==ROOT/"stage-0221","Use the staged kit")
    st=old_cli("daemon","status")
    need(st["daemonVersion"]=="0.21.4" and not B.exists(),"Expected staged x.3")
    need(idle(),"Agent active")
    state=read(STATE)
    for name,dest in state["changed"].items():
        need(digest(KIT/name)==digest(Path(dest)),"Runtime drift: "+name)
    need(not (OLDCLI if STANDALONE else APP21).exists(),"Previous program directory already in use")
    need(not PREV.exists(),"Old kit already retained")
    task("Stop","Paseo-SessionSync")
    stopped=False
    started=False
    try:
        need(idle(),"Agent active")
        stop()
        stopped=True
        B.mkdir()
        ps("$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; icacls '"+str(B)+"' /inheritance:r /grant:r \"*$($sid):(OI)(CI)F\" '*S-1-5-18:(OI)(CI)F' | Out-Null; if($LASTEXITCODE){throw 'ACL'}")
        shutil.copy2(P/"config.json",B/"config.json")
        with closing(sqlite3.connect((P/"paseo.db").as_uri()+"?mode=ro",uri=True)) as src,closing(sqlite3.connect(B/"paseo.db")) as dst:
            src.backup(dst)
            need(dst.execute("pragma quick_check").fetchone()==("ok",),"Database copy failed")
        for rel,dest in state["changed"].items():
            f=Path(dest)
            save(f)
            put(f,(SRC/rel).read_bytes())
        config()
        if STANDALONE:
            launcher=D/"open-paseo-desktop.pyw"
            save(launcher)
            put(launcher,launcher.read_bytes().replace(b"Paseo-Desktop-0.21.4",b"Paseo-Desktop-0.22.1"))
            rename(CLI,OLDCLI)
            rename(NEWCLI,CLI)
        else:
            rename(OLDAPP,APP21)
            rename(APP22,OLDAPP)
            m.APP=OLDAPP/"Paseo.exe"
        rename(KIT,PREV)
        shutil.copytree(SRC,KIT,ignore=shutil.ignore_patterns("__pycache__",".git","node_modules"))
        start()
        started=True
        wait_ready(BASE,st["serverId"])
        time.sleep(4)
        m.info()
        m.compare()
        models=sync.cli("provider","models","agydesktop")
        need(models,"Antigravity catalog unavailable")
        print("Antigravity models",len(models),flush=True)
        print("New daemon and plugins verified",flush=True)
    except Exception:
        if stopped:
            if started:
                need(idle(),"New daemon in use, automatic rollback paused")
                stop()
            restore()
            start()
        raise
    finally:
        task("Start","Paseo-SessionSync")

def run(action):
    if action=="stage":return stage()
    if action=="rollback":
        need(B.exists() and PREV.exists() and idle(),"No rollback or busy")
        task("Stop","Paseo-SessionSync")
        try:
            stop()
            restore()
            start()
        finally:task("Start","Paseo-SessionSync")
        return
    if action=="when-idle":
        print("Waiting for all agents to become idle",flush=True)
        while True:
            if idle():
                time.sleep(20)
                if idle():break
            time.sleep(15)
        print("All agents idle. Beginning switch",flush=True)
    switch()
    time.sleep(12)
    subprocess.run([sys.executable,"-B","-X","utf8",KIT/"tools/manage.py","check"],check=True)
