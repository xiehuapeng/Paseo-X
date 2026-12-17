"""Local recovery point, never add its output to Git."""
from pathlib import Path
from contextlib import closing
import os, json, hashlib, sqlite3, shutil, subprocess, datetime, socket, sys
L=Path(os.environ["LOCALAPPDATA"])
P=Path.home()/".paseo"
D=L/"PaseoSetup"
def digest(f):
    with f.open("rb") as h: return hashlib.file_digest(h,"sha256").hexdigest()
def verify(b):
    m=json.loads((b/"inventory.json").read_text("utf8"))
    assert m["host"]==socket.gethostname()
    for name,h in m["files"].items():
        if digest(Path("\\\\?\\"+str(b/name)))!=h: raise ValueError(name)
    with closing(sqlite3.connect((b/"home/paseo.db").as_uri()+"?mode=ro",uri=True)) as db:
        if db.execute("PRAGMA integrity_check").fetchone()!=("ok",): raise ValueError("database")
        count=db.execute("SELECT count(*) FROM timeline_rows").fetchone()[0]
    print(m["host"],b.name,len(m["files"]),sum(Path("\\\\?\\"+str(b/f)).stat().st_size for f in m["files"])//1048576,"MiB",count,"rows OK")
    return m
def snapshot():
    b=L/"PaseoX-Recovery"/datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    b.mkdir(parents=True)
    sid=subprocess.check_output(["powershell.exe","-NoProfile","-Command","[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"],text=True).strip()
    subprocess.run(["icacls",b,"/inheritance:r","/grant:r","*"+sid+":(OI)(CI)F","*S-1-5-18:(OI)(CI)F"],stdout=subprocess.DEVNULL,check=True)
    cfg=json.loads((P/"config.json").read_text("utf-8-sig"))
    roots={"home":P,"sidebar":Path(cfg["plugins"]["paseo-agent-sidebar"]["path"]),"quota":L/"AntigravityQuota","muse":L/"Codex/MuseRepair/20261215-1800/app"}
    for name in ("acp","codex","sync","agy-desktop-usage","desktop-p0","open-paseo-desktop.pyw","Paseo-X"):
        roots["setup/"+name]=D/name
    for path in (L/"Programs").glob("Paseo*"):
        if path.is_dir(): roots["programs/"+path.name]=path
    desk=subprocess.check_output(["powershell.exe","-NoProfile","-Command","[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Environment]::GetFolderPath('Desktop')"],encoding="utf-8-sig").strip()
    for f in Path(desk).glob("Paseo*.lnk"):roots["links/"+f.name]=f
    roots={k:v for k,v in roots.items() if v.exists()}
    manifest={"host":socket.gethostname(),"sources":{k:str(v) for k,v in roots.items()},"files":{}}
    for key,src in roots.items():
        dest=b/key
        dest.parent.mkdir(parents=True,exist_ok=True)
        if src.is_file():shutil.copy2(src,dest);continue
        skip={"worker.lock","*.pid","__pycache__",".git",".npm-cache",".pytest_cache"}
        if key=="home":skip.update(("paseo.db*","*.pid","*.log*","cache","terminal-worker","runtime","models","*.bak*"))
        if key in ("quota","setup/sync"):skip.update(("backup*","v2-stage*"))
        shutil.copytree("\\\\?\\"+str(src),"\\\\?\\"+str(dest),ignore=shutil.ignore_patterns(*skip))
    with closing(sqlite3.connect((P/"paseo.db").as_uri()+"?mode=ro",uri=True)) as src, closing(sqlite3.connect(b/"home/paseo.db")) as dst:
        src.backup(dst,pages=512)
        dst.execute("PRAGMA journal_mode=delete")
    env=dict(os.environ,OUT_DIR=str(b))
    subprocess.run(["powershell.exe","-NoProfile","-Command",r"""$ErrorActionPreference='Stop'; Get-ScheduledTask | Where-Object {$_.TaskName -match '^(Paseo-|AntigravityQuotaSampler)'} | ForEach-Object {[IO.File]::WriteAllText((Join-Path $env:OUT_DIR ($_.TaskName+'.xml')),(Export-ScheduledTask -TaskName $_.TaskName -TaskPath $_.TaskPath),[Text.Encoding]::Unicode)}"""],env=env,check=True)
    long=Path("\\\\?\\"+str(b))
    for f in long.rglob("*"):
        if f.is_file(): manifest["files"][f.relative_to(long).as_posix()]=digest(f)
    (b/"inventory.json").write_text(json.dumps(manifest,indent=1),"utf8")
    verify(b)
    return b
if __name__=="__main__":
    if len(sys.argv)==2: verify(Path(sys.argv[1]))
    else: snapshot()
