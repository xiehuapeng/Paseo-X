"""Paseo-X Windows overlay for an existing configured host."""
import argparse, json, os, shutil, sqlite3, subprocess, sys, time
from contextlib import closing
from pathlib import Path
from snapshot import L,P,D,digest,verify,snapshot
from host_profile import extract,render
import agy_provider as agy

SRC=Path(__file__).resolve().parents[1]
OLD="0.21.4-x.3"
BASE="0.22.1"
VERSION=BASE+"-x.1"
ROOT=D/"Paseo-X"
SIDE="paseo-agent-sidebar"
QUOTA="agy-desktop-usage"
TARGET=ROOT/"releases"/VERSION/SIDE
STATE=ROOT/("rollback-"+VERSION+".json")
PROGRAMS=L/"Programs"
APP=PROGRAMS/"Paseo/Paseo.exe"
CANDIDATE=PROGRAMS/("Paseo-Desktop-"+BASE)/"Paseo.exe"
if CANDIDATE.exists():APP=CANDIDATE
sys.path.insert(0,str(SRC/"sync"))
from sync import cli

def read(f):return json.loads(f.read_text("utf-8-sig"))
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def info():
    st=cli("daemon","status")
    plug={x["id"]:x for x in cli("plugin","ls")}
    print("Paseo",st["daemonVersion"],"managed" if st["desktopManaged"] else "standalone",
          [(k,plug[k]["status"]) for k in [SIDE,QUOTA,agy.NAME]],flush=True)
    need(st["daemonVersion"]==BASE and APP.is_file(),"Unvalidated core, check release compatibility")
    need(read(P/"config.json")["pluginsEnabled"] and all(plug[k]["status"]=="running" for k in [SIDE,QUOTA,agy.NAME]),"Plugin not running")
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
    need(old==TARGET,"Unexpected sidebar path")
    compare()
    status=read(D/"sync/status.json")
    age=int(time.time()-status["finished"])
    print("Sync age",age,"s, errors",len(status["errors"]), "Antigravity",status.get("counts",{}).get("agydesktop",{}))
    need(age<300 and not status["errors"],"Review sync status locally")
    with closing(sqlite3.connect((P/"paseo.db").as_uri()+"?mode=ro",uri=True)) as db:
        need({"row","scope_id","seq_start"} <= {r[1] for r in db.execute("PRAGMA table_info(timeline_rows)")},"Timeline schema changed")
    if (ROOT/"update.json").exists():
        report=read(ROOT/"update.json")
        print("Upstream",report["latest"],"as of",time.strftime("%Y-%m-%d",time.localtime(report["checked"])))
    for name,h in read(STATE)["deployed"].items():
        need(digest(TARGET.parent/name)==h,"Modified plugin: "+name)
    print("Paseo-X",VERSION,"active")

def test():
    subprocess.run(["node","--test","tools/test-desktop-history.cjs","tools/test-desktop-paste.cjs","tools/test-desktop-quota.cjs"],cwd=SRC,check=True)
    subprocess.run([sys.executable,"-B","-X","utf8","-m","unittest","discover"],cwd=SRC/"sync",check=True)
    env=os.environ.copy()
    exe=shutil.which("node")
    if (APP.parent/"resources/app.asar").exists():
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
def put(f,data):
    tmp=f.with_name(f.name+".x3-tmp")
    tmp.write_bytes(data)
    tmp.replace(f)

def updates():
    import urllib.request
    with urllib.request.urlopen("https://api.github.com/repos/getpaseo/paseo/releases/latest",timeout=20) as r:
        tag=json.load(r)["tag_name"]
    ROOT.mkdir(parents=True,exist_ok=True)
    result={"pinned":BASE,"latest":tag,"checked":int(time.time()),"review":tag!="v"+BASE}
    (ROOT/"update.json").write_text(json.dumps(result,indent=2),"utf8")
    print("Pinned",BASE,"latest",tag,"current" if not result["review"] else "review required; no deployment")
if __name__=="__main__":
    commands={"backup":snapshot,"check":check,"test":test,"updates":updates}
    p=argparse.ArgumentParser()
    p.add_argument("action",choices=[*commands,"install","open","verify","stage","rollback","when-idle"])
    p.add_argument("--snapshot")
    a=p.parse_args()
    if a.action in ("stage","install","rollback","when-idle"):
        if a.action in ("stage","install","when-idle"):
            p.error("Use setup.cmd for the portable overlay. For 0.21.4 use the pinned 0.22.1-x.1 upgrade kit first.")
        import switch
        switch.run(a.action)

    elif a.action=="open":
        desktop=subprocess.check_output(["powershell.exe","-NoProfile","-Command","[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Environment]::GetFolderPath('Desktop')"],encoding="utf-8-sig").strip()
        os.startfile(str(Path(desktop)/"Paseo.lnk"))
    elif a.action=="verify":verify(L/"PaseoX-Recovery"/a.snapshot)
    else:commands[a.action]()
