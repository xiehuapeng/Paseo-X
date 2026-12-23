"""Manage an isolated Paseo-X overlay. Never stop the daemon or replace its database."""
import argparse
import copy
import hashlib
import json
import msvcrt
import os
from pathlib import Path
import platform
import re
import sys
import shutil
import subprocess
import tempfile
import urllib.request
import uuid

import profiles
import agy_provider
import background

SRC = Path(__file__).resolve().parents[1]
BASE = "0.22.1"
VERSION = BASE + "-x.7"
SIDE = "paseo-agent-sidebar"
USAGE = "agy-desktop-usage"
PREVIEW = "paseo-x-preview"
PLUGINS = (SIDE, USAGE, PREVIEW)
EXE_HASH = "797dc5f1d09357c85f00ffe22b1aff6360fa7f3ac55fc0873f8e873045326bc2"


def read(path, default=None):
    return json.loads(path.read_text("utf-8-sig")) if path.exists() else default


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(uuid.uuid4().hex+".tmp")
    try:
        tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2), "utf8")
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def desktop(bootstrap=False):
    programs = Path(os.environ["LOCALAPPDATA"])/"Programs"
    for folder in ("Paseo-Desktop-"+BASE, "Paseo"):
        cli = programs/folder/"resources/bin/paseo.cmd"
        if cli.is_file():
            if subprocess.check_output([cli, "--version"], text=True, timeout=30).strip() != BASE:
                raise ValueError("Unsupported desktop version. Expected Paseo "+BASE)
            return cli
    if not bootstrap or platform.machine().lower() not in ("amd64","x86_64"):
        raise ValueError("Install the official Windows x64 Paseo "+BASE+" desktop first")
    with tempfile.TemporaryDirectory() as tmp:
        name = "Paseo-Setup-"+BASE+"-x64.exe"
        exe = Path(tmp)/name
        urllib.request.urlretrieve("https://github.com/getpaseo/paseo/releases/download/v"+BASE+"/"+name,exe)
        if hashlib.sha256(exe.read_bytes()).hexdigest() != EXE_HASH:
            raise ValueError("Unexpected installer checksum")
        subprocess.run([exe,"/S"],check=True)
    return desktop()


def offline(cli, home):
    raw = subprocess.check_output([cli,"daemon","status","--json"],env=dict(os.environ,PASEO_HOME=str(home)),timeout=40)
    status = json.loads(raw)
    if Path(status["home"]).resolve()!=home or status["localDaemon"]!="stopped" or status["pid"]:
        raise ValueError("Close Paseo and stop the selected daemon before changing plugins")


def patch(cfg, entries, enabled):
    for name, entry in entries.items():
        if entry is None:
            cfg.get("plugins",{}).pop(name,None)
        else:
            cfg.setdefault("plugins",{})[name] = entry
    if not cfg.get("plugins"):
        cfg.pop("plugins",None)
    if enabled is None:
        cfg.pop("pluginsEnabled",None)
    else:
        cfg["pluginsEnabled"] = enabled


def deploy(home, action, cli=None, antigravity=False):
    root = home/"paseo-x"
    config = home/"config.json"
    state = root/"install.json"
    settings = root/"hosts.json"
    original = read(config, {"version":1})
    cfg = copy.deepcopy(original)
    history = read(state, [])
    plugins = cfg.setdefault("plugins",{})
    if history and any(plugins.get(k)!=v for k,v in history[-1]["after"].items()):
        raise ValueError("Plugin paths or settings changed externally. Review before replacing.")
    if history and history[-1].get("managedProvider"):
        if cfg.get("agents",{}).get("providers",{}).get("agydesktop") != history[-1]["managedProvider"]:
            raise ValueError("Antigravity command was edited externally")
        antigravity = True
    if history and action=="install" and not cfg.get("pluginsEnabled"):
        raise ValueError("Plugins were disabled after installation. Review settings first.")
    if action in ("rollback","uninstall"):
        if not history:
            raise ValueError("No active overlay")
        for _ in range(len(history) if action=="uninstall" else 1):
            last = history.pop()
            enabled = last["enabled"] if cfg.get("pluginsEnabled") is True else cfg.get("pluginsEnabled")
            if any(name not in last["before"] for name in cfg.get("plugins",{})):
                enabled=cfg.get("pluginsEnabled")
            patch(cfg,last["before"],enabled)
            if last.get("managedProvider"):
                providers=cfg["agents"]["providers"]
                if last["previousProvider"] is None:
                    providers.pop("agydesktop",None)
                else:
                    providers["agydesktop"]=last["previousProvider"]
    else:
        if not cfg.get("pluginsEnabled") and any(v.get("enabled",True) for k,v in plugins.items() if k not in PLUGINS):
            raise ValueError("Review disabled plugins in Paseo before enabling plugin support")
        old = plugins.get(SIDE,{}).get("path")
        data = profiles.load(home, Path(old) if old else None)
        dest = root/"releases"/(VERSION+"-"+uuid.uuid4().hex[:10])
        after = {}
        for name in PLUGINS:
            target = dest/name
            shutil.copytree(SRC/name,target,ignore=shutil.ignore_patterns(
                "tests","node_modules","*.log",".*","vendor","__pycache__","*.pyc","test_*.py","python-path.txt"))
            after[name] = dict(source="directory",path=str(target),enabled=True)
        (dest/PREVIEW/"worker/python-path.txt").write_text(sys.executable,"utf8")
        for f in ("package.json","package-lock.json"):
            shutil.copy2(SRC/"tools/runtime"/f,dest/f)
        subprocess.run(["npm.cmd","ci","--ignore-scripts","--no-audit","--no-fund","--prefer-offline"],
                       cwd=dest,check=True,timeout=240)
        links = dest/SIDE/"shared/project-links.ts"
        links.write_text("export const projectLinks = "+json.dumps(data["projects"])+";\n","utf8")
        (dest/"sync").mkdir()
        for file in (SRC/"sync").iterdir():
            if file.suffix in (".py",".cjs") and not file.name.startswith("test_"):
                shutil.copy2(file,dest/"sync"/file.name)
        (dest/"sync/python-path.txt").write_text(sys.executable,"utf8")
        extra = {}
        if antigravity:
            providers=cfg.setdefault("agents",{}).setdefault("providers",{})
            previous=providers.get("agydesktop")
            if (previous or agy_provider.NAME in plugins) and not (history and history[-1].get("managedProvider")):
                raise ValueError("Keep the existing Antigravity provider. Omit --antigravity.")
            exe=Path(os.environ["LOCALAPPDATA"])/"agy/bin/agy.exe"
            if not exe.is_file() or not shutil.which("node"):
                raise ValueError("Antigravity Desktop and Node are required")
            shutil.copytree(SRC/"acp",dest/"acp",ignore=shutil.ignore_patterns("*.json","*.yml"))
            target=dest/agy_provider.NAME
            agy_provider.build(cli.parents[1],target)
            providers["agydesktop"]={"label":"反重力","command":[shutil.which("node")],"env":{}}
            agy_provider.register(cfg,target,dest/"acp/bridge.cjs")
            after[agy_provider.NAME]=cfg["plugins"][agy_provider.NAME]
            extra=dict(managedProvider=providers["agydesktop"],previousProvider=previous)
        before = {k:original.get("plugins",{}).get(k) for k in after}
        history.append(dict(before=before,after=after,enabled=cfg.get("pluginsEnabled"),version=VERSION,**extra))
        patch(cfg,after,True)
    if cli:
        offline(cli,home)
    if read(config,{"version":1})!=original:
        raise ValueError("Config changed during install")
    if action=="install" and not settings.exists():
        save(settings,data)
    previous = read(state,[])
    save(root/"backups"/(uuid.uuid4().hex+".json"),dict(plugins=previous,entries={k:original.get("plugins",{}).get(k) for k in PLUGINS},enabled=original.get("pluginsEnabled")))
    save(state,history)
    try:
        save(config,cfg)
    except BaseException:
        save(state,previous)
        raise


def routes(home, args):
    data = profiles.load(home)
    if args.action=="list":
        print(data["label"])
        for peer in data["peers"]:
            print(peer["id"],peer["label"],"shared" if peer["share"] else "management only")
        return
    if args.action=="discover":
        raw=subprocess.check_output([desktop(),"host","ls","--json"],env=dict(os.environ,PASEO_HOME=str(home)),timeout=45)
        existing={p["id"] for p in data["peers"]}
        for item in json.loads(raw):
            endpoint=item.get("targetDescription") or ""
            if item.get("status")!="online" or not item.get("serverId") or item["serverId"] in existing:
                continue
            if not re.fullmatch(r"ssh://[a-zA-Z0-9_][a-zA-Z0-9_.-]*",endpoint):
                continue
            data["peers"].append(dict(id=item["serverId"],label=item["label"] or endpoint[6:],
                                      ssh=endpoint[6:], share=False))
            existing.add(item["serverId"])
    elif args.action=="label":
        data["label"]=args.label
    elif args.action=="add":
        data["peers"].append(dict(id=args.id,label=args.label,ssh=args.ssh,share=args.share))
    else:
        peer=next((p for p in data["peers"] if p["id"]==args.id),None)
        if not peer:
            raise ValueError("Unknown host")
        if args.action=="remove":
            data["peers"].remove(peer)
        elif args.action=="rename":
            peer["label"]=args.label
        else:
            peer["share"]=args.mode=="on"
    profiles.validate(data,home)
    save(home/"paseo-x/hosts.json",data)


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--home",type=Path,default=os.environ.get("PASEO_HOME",Path.home()/".paseo"))
    actions=p.add_subparsers(dest="action",required=True)
    actions.add_parser("upgrade-sync")
    actions.add_parser("preview-runtime").add_argument("mode",choices=["check","install"])
    bg=actions.add_parser("background")
    bg.add_argument("mode",choices=["enable","disable","sync-on","sync-off","status"])
    sync=actions.add_parser("sync")
    sync.add_argument("--apply",action="store_true")
    sync.add_argument("--watch",action="store_true")
    install=actions.add_parser("install")
    install.add_argument("--bootstrap",action="store_true")
    install.add_argument("--antigravity",action="store_true")
    for k in ("check","rollback","uninstall","list","discover"):
        actions.add_parser(k)
    actions.add_parser("label").add_argument("label")
    for k in ("add","remove","rename","share"):
        cmd=actions.add_parser(k)
        cmd.add_argument("id")
        if k in ("add","rename"):
            cmd.add_argument("label")
        if k=="add":
            cmd.add_argument("ssh")
            cmd.add_argument("--share",action="store_true")
        if k=="share":
            cmd.add_argument("mode",choices=["on","off"])
    a=p.parse_args()
    home=a.home.resolve()
    if a.action=="preview-runtime":
        result=subprocess.run([sys.executable,"-B","-X","utf8",SRC/"tools/preview_runtime.py",a.mode])
        if result.returncode:
            raise SystemExit(result.returncode)
    elif a.action=="upgrade-sync":
        if home!=(Path.home()/".paseo").resolve():
            raise ValueError("Legacy sync uses the default Windows profile only")
        background.upgrade_sync(Path(os.environ["LOCALAPPDATA"])/"PaseoSetup/sync",SRC/"sync/sync.py")
        print("Worker updated. Start the existing Paseo-SessionSync task.")
    elif a.action=="background":
        if home!=(Path.home()/".paseo").resolve():
            raise ValueError("Background tasks use the default Windows profile only")
        pythonw=Path(sys.executable).with_name("pythonw.exe")
        args=[]
        if a.mode in ("enable","sync-on"):
            args.append(desktop())
            if not pythonw.is_file() or not read(home/"paseo-x/install.json",[]):
                raise ValueError("Install Python for Windows and the overlay first")
        subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass",
                        "-File",SRC/"tools/background.ps1",a.mode,pythonw,*args],check=True)
        if a.mode=="sync-off":
            directory=home/"paseo-x/native-sync"
            report=directory/"status.json"
            if report.exists():
                with (directory/"worker.lock").open("a+b") as handle:
                    msvcrt.locking(handle.fileno(),msvcrt.LK_LOCK,1)
                    save(report,dict(read(report),watch=False))
    elif a.action=="sync":
        desktop()
        legacy=Path(os.environ["LOCALAPPDATA"])/"PaseoSetup/sync"
        if home==(Path.home()/".paseo").resolve() and any((legacy/name).exists() for name in ("sync.py","state.json")):
            raise ValueError("Existing native sync detected. Keep the original worker.")
        script=background.sync_script(home)
        state=home/"paseo-x/native-sync"
        state.mkdir(parents=True,exist_ok=True)
        flags=(["--apply"] if a.apply else [])+(["--watch"] if a.watch else [])
        subprocess.run([sys.executable,"-B","-X","utf8",script,*flags],
                       env=dict(os.environ,PASEO_HOME=str(home),PASEO_X_SYNC_STATE=str(state)),check=True)
    elif a.action=="check":
        cli=desktop()
        cfg=read(home/"config.json",{})
        print("Paseo",BASE,"CLI",cli,"overlay",VERSION)
        history=read(home/"paseo-x/install.json",[])
        if not history:
            print("Not installed")
            return
        if not cfg.get("pluginsEnabled") or any(cfg.get("plugins",{}).get(k)!=entry or
                not (Path(entry["path"])/"paseo-plugin.json").exists() for k,entry in history[-1]["after"].items()):
            raise ValueError("Overlay registration differs from installation")
        print("Installed",history[-1]["version"],"routes",len(profiles.load(home)["peers"]))
    elif a.action in ("install","rollback","uninstall"):
        if a.action=="install" and not shutil.which("npm.cmd"):
            raise ValueError("Install Node.js with npm first")
        cli=desktop(getattr(a,"bootstrap",False))
        offline(cli,home)
        deploy(home,a.action,cli,getattr(a,"antigravity",False))
        print("Done. Start Paseo to load the selected plugins.")
    else:
        routes(home,a)


if __name__=="__main__":
    main()
