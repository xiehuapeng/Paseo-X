"""Paseo-X Windows overlay for an existing configured host."""
import argparse, json, os, shutil, sqlite3, subprocess, sys, time
from contextlib import closing
from pathlib import Path
from snapshot import L,P,D,digest,verify,snapshot
from host_profile import extract,render

SRC=Path(__file__).resolve().parents[1]
BASE="0.21.4"
VERSION=BASE+"-x.3"
ROOT=D/"Paseo-X"
SIDE="paseo-agent-sidebar"
QUOTA="agy-desktop-usage"
TARGET=ROOT/"releases"/VERSION/SIDE
STATE=ROOT/("rollback-"+VERSION+".json")
PROGRAMS=L/"Programs"
APP=PROGRAMS/"Paseo/Paseo.exe"
if not APP.exists():APP=PROGRAMS/("Paseo-Desktop-"+BASE)/"Paseo.exe"
sys.path.insert(0,str(SRC/"sync"))
from sync import cli

def read(f):return json.loads(f.read_text("utf-8-sig"))
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def info():
    st=cli("daemon","status")
    plug={x["id"]:x for x in cli("plugin","ls")}
    print("Paseo",st["daemonVersion"],"managed" if st["desktopManaged"] else "standalone",
          [(k,plug[k]["status"]) for k in [SIDE,QUOTA]],flush=True)
    need(st["daemonVersion"]==BASE and APP.is_file(),"Unvalidated core, check release compatibility")
    need(read(P/"config.json")["pluginsEnabled"] and all(plug[k]["status"]=="running" for k in [SIDE,QUOTA]),"Plugin not running")
    return Path(plug[SIDE]["path"])
def assets():
    for key,dest in [("sync",D/"sync"),("acp",D/"acp"),("codex",D/"codex"),("sampler",L/"AntigravityQuota"),(QUOTA,D/QUOTA)]:
        for f in (SRC/key).iterdir():
            if f.is_file() and f.suffix in (".js",".ts",".py",".ps1",".cjs",".vbs",".json"):
                yield f,dest/f.name
    muse=L/"Codex/MuseRepair/20261215-1800/app"
    if "museai" in read(P/"config.json")["agents"]["providers"]:
        for f in (SRC/"muse").rglob("*.py"):yield f,muse/f.relative_to(SRC/"muse")
def compare():
    mismatches=[str(f.relative_to(SRC)) for f,d in assets() if not d.is_file() or digest(d)!=digest(f)]
    need(not mismatches,"Runtime differs, review before replacing: "+str(mismatches))
    need(Path((D/"sync/python-path.txt").read_text("utf-8-sig").strip()).is_file(),"Missing handoff interpreter")
    print("Verified",sum(1 for _ in assets()),"shared and optional files")
def check():
    old=info()
    if old==TARGET:
        compare()
    else:
        for name,dest in runtime_files():
            need(digest(dest)==read(STATE)["originals"][name],"Rollback runtime mismatch: "+name)
    status=read(D/"sync/status.json")
    age=int(time.time()-status["finished"])
    print("Sync age",age,"s, errors",len(status["errors"]), "Antigravity",status.get("counts",{}).get("agydesktop",{}))
    need(age<300 and not status["errors"],"Review sync status locally")
    with closing(sqlite3.connect((P/"paseo.db").as_uri()+"?mode=ro",uri=True)) as db:
        need({"row","scope_id","seq_start"} <= {r[1] for r in db.execute("PRAGMA table_info(timeline_rows)")},"Timeline schema changed")
    if (ROOT/"update.json").exists():
        report=read(ROOT/"update.json")
        print("Upstream",report["latest"],"as of",time.strftime("%Y-%m-%d",time.localtime(report["checked"])))
    if old==TARGET:
        for name,h in read(STATE)["deployed"].items():
            need(digest(TARGET/name)==h,"Modified sidebar: "+name)
        print("Paseo-X",VERSION,"active")
    else:
        need(old==ROOT/"releases"/(BASE+"-x.2")/SIDE,"Unknown sidebar")
        for name,h in read(ROOT/("rollback-"+BASE+"-x.2.json"))["deployed"].items():
            need(digest(old/name)==h,"Modified x.2 sidebar: "+name)
        print("Using previous x.2 sidebar")
def test():
    subprocess.run([sys.executable,"-B","-X","utf8","-m","unittest","discover"],cwd=SRC/"sync",check=True)
    env=os.environ.copy()
    exe=shutil.which("node")
    if (PROGRAMS/"Paseo/resources/app.asar").exists():
        exe=str(APP)
        env["ELECTRON_RUN_AS_NODE"]="1"
    for script in ("test_codex_replay.cjs","test_bound_replay.cjs"):
        r=subprocess.run([exe,"--no-warnings",str(SRC/"sync"/script)],env=env,capture_output=True,timeout=90)
        need(not r.returncode and b"replay OK" in r.stdout,"Replay failed: "+script+" "+r.stderr.decode("utf8","replace")[:300])
        print(r.stdout.decode().strip())
    side=SRC/SIDE
    if (side/"node_modules/typescript").exists():
        for cwd in [side,SRC/QUOTA]:
            subprocess.run(["node",side/"node_modules/typescript/bin/tsc","--noEmit"],cwd=cwd,check=True)
        subprocess.run(["node","--test","tests/*.test.mjs"],cwd=side,check=True)
    else:print("SDK tests need npm ci in sidebar source (release builder only)")
def select(path):
    cfg=read(P/"config.json")["plugins"].get(SIDE)
    need(not (P/"plugin-settings"/SIDE).exists(),"Preserve plugin settings before changing registration")
    need((path/"paseo-plugin.json").is_file(),"Missing overlay")
    if cfg:
        need(cfg.get("source")=="directory" and not cfg.get("required"),"Unexpected plugin source")
        cli("plugin","remove",SIDE)
    cli("plugin","install",str(path))
    need(info()==path and Path(read(P/"config.json")["plugins"][SIDE]["path"])==path,"Plugin selection mismatch")
def put(f,data):
    tmp=f.with_name(f.name+".x3-tmp")
    tmp.write_bytes(data)
    tmp.replace(f)

def runtime_files():
    return [(name,D/name) for name in ("acp/bridge.cjs","sync/sync.py","sync/test_handoff.py")]

def switch_runtime(src):
    changed=[(src/name,dest) for name,dest in runtime_files() if digest(src/name)!=digest(dest)]
    if not changed:return
    def task(action):
        subprocess.run(["powershell.exe","-NoProfile","-Command",
            "$ErrorActionPreference='Stop'; "+action+"-ScheduledTask -TaskName Paseo-SessionSync"],check=True)
    task("Stop")
    try:
        for f,dest in changed:put(dest,f.read_bytes())
    finally:
        task("Start")

def prior():
    m=read(STATE)
    old=Path(m["previous"])
    prev=ROOT/"previous-x2"
    need(old.is_dir(),"Prior sidebar unavailable")
    for name,h in m["originals"].items():
        need(digest(prev/name)==h,"Rollback file changed")
    switch_runtime(prev)
    if read(P/"config.json")["plugins"].get(SIDE,{}).get("path")!=str(old):
        select(old)
    print("x.2 sidebar and runtime restored; user data retained")

def install(backup):
    old=info()
    if old==TARGET:
        check()
        return
    need(old==ROOT/"releases"/(BASE+"-x.2")/SIDE,"Expected x.2")
    originals=read(ROOT/("rollback-"+BASE+"-x.2.json"))["deployed"]
    need(all(digest(old/f)==h for f,h in originals.items()),"Existing sidebar changed")
    need(not (P/"plugin-settings"/SIDE).exists(),"Retain plugin settings")
    profile=extract(old)
    prev=ROOT/"previous-x2"
    hashes={}
    baseline=ROOT/"kit-x2" if (ROOT/"kit-x2").is_dir() else ROOT/"kit"
    for f,dest in assets():
        if f.relative_to(SRC).as_posix() not in dict(runtime_files()):
            need(digest(f)==digest(dest),"Unexpected runtime change: "+f.name)
    for name,dest in runtime_files():
        copy=prev/name
        need(digest(dest)==digest(baseline/name),"x.2 runtime drift: "+name)
        copy.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(dest,copy)
        hashes[name]=digest(copy)
    TARGET.mkdir(parents=True,exist_ok=True)
    files={}
    src=SRC/SIDE
    for name in ("client","server","shared","tests",""):
        for f in (src/name).glob("*"):
            if not f.is_file() or f.suffix not in (".json",".ts",".tsx",".mjs"):continue
            rel=f.relative_to(src).as_posix()
            dest=TARGET/rel
            dest.parent.mkdir(parents=True,exist_ok=True)
            data=render(rel,f.read_bytes(),profile)
            put(dest,data)
            need(dest.read_bytes()==data,rel)
            files[rel]=digest(dest)
    need(extract(TARGET)==profile,"Host bindings changed")
    if not (TARGET/"node_modules").exists():
        shutil.copytree("\\\\?\\"+str(old/"node_modules"),"\\\\?\\"+str(TARGET/"node_modules"))
    STATE.write_text(json.dumps({"previous":str(old),"originals":hashes,"deployed":files},indent=2),"utf8")
    try:
        switch_runtime(SRC)
        select(TARGET)
        check()
    except Exception:
        prior()
        raise

def updates():
    import urllib.request
    with urllib.request.urlopen("https://api.github.com/repos/getpaseo/paseo/releases/latest",timeout=20) as r:
        tag=json.load(r)["tag_name"]
    ROOT.mkdir(parents=True,exist_ok=True)
    result={"pinned":BASE,"latest":tag,"checked":int(time.time()),"review":tag!="v"+BASE}
    (ROOT/"update.json").write_text(json.dumps(result,indent=2),"utf8")
    print("Pinned",BASE,"latest",tag,"current" if not result["review"] else "review required; no deployment")
if __name__=="__main__":
    commands={"backup":snapshot,"check":check,"test":test,"rollback":prior,"updates":updates}
    p=argparse.ArgumentParser()
    p.add_argument("action",choices=[*commands,"install","open","verify"])
    p.add_argument("--snapshot")
    a=p.parse_args()
    if a.action=="install":install(a.snapshot)
    elif a.action=="open":
        desktop=subprocess.check_output(["powershell.exe","-NoProfile","-Command","[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Environment]::GetFolderPath('Desktop')"],encoding="utf-8-sig").strip()
        os.startfile(str(Path(desktop)/"Paseo.lnk"))
    elif a.action=="verify":verify(L/"PaseoX-Recovery"/a.snapshot)
    else:commands[a.action]()