"""Opt-in Windows integration test. Temporary homes, local-only listeners and synthetic readings."""
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
from functools import cache
import socket
import subprocess
import sys
import tempfile
import time

from portable import desktop, save, read, SIDE, USAGE, SRC


cli=cache(desktop)


def run(env,*args):
    result = subprocess.run([cli(),*args,"--json"],capture_output=True,env=env,timeout=80,check=True)
    return json.loads(result.stdout) if result.stdout.startswith((b"[",b"{")) else {}


def wait(check):
    for _ in range(48):
        if check():
            return
        time.sleep(1)
    raise RuntimeError("Timed out waiting for "+check.__name__)


def launch(stack,index):
    base=Path(stack.enter_context(tempfile.TemporaryDirectory(ignore_cleanup_errors=True)))
    home=base/"test home"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        port=sock.getsockname()[1]
    env=dict(os.environ,PASEO_HOME=str(home),USERPROFILE=str(base),HOME=str(base),
             APPDATA=str(base/"roam"),CODEX_HOME=str(base/"codex"))
    address="127.0.0.1:"+str(port)
    save(home/"config.json",{"version":1,"daemon":{"listen":address,"relay":{"enabled":False}}})
    login="fixture@example.invalid" if index<2 else "other@example.invalid"
    save(base/"roam/Antigravity/app_storage.json",{"agy.onboarding.lastLoginUsername":login})
    save(base/"codex/auth.json",{"tokens":{"account_id":"test-account"}})
    now=int(time.time()*1000)
    rows=[dict(id=kind,pct=pct,at=now,reset=now+3600000,source=source,host=str(index))
          for kind,pct,source in [("gemini-weekly",20+index,"官方"),("weekly",45+index,"Codex")]]
    digest=lambda text:hashlib.sha256(text.encode()).hexdigest()
    save(home/"quota-local.json",dict(agy=digest("agy:"+login),codex=digest("codex:test-account"),rows=rows))
    subprocess.run([sys.executable,"-B",SRC/"tools/portable.py","install"],env=env,check=True)
    stack.callback(run,env,"daemon","stop")
    run(env,"daemon","start","--timeout","50")
    def ready():
        plugins=run(env,"plugin","ls")
        return {SIDE,USAGE} <= {v["id"] for v in plugins if v["status"]=="running"}
    wait(ready)
    print("Started isolated host",index,flush=True)
    return home,env,address,(home/"server-id").read_text().strip()


def main():
    with ExitStack() as stack:
        nodes=[launch(stack,i) for i in range(3)]
        first,env,*_=nodes[0]
        for j,(_,_,address,sid) in enumerate(nodes[1:],1):
            registration=run(env,"host","add",address,"--label","Peer"+str(j))
            def registered():
                return any(h["registrationId"]==registration["registrationId"] and h["serverId"]==sid
                           and h["status"]=="online" for h in run(env,"host","ls"))
            wait(registered)
            run(env,"host","update",registration["registrationId"],"--label","Renamed"+str(j))
            assert any(h["label"]=="Renamed"+str(j) for h in run(env,"host","ls"))
            run(env,"host","rm",registration["registrationId"])
        for i,(home,*_) in enumerate(nodes):
            peers=[dict(id=sid,ssh=address,label="pc"+str(j),share=True)
                   for j,(_,_,address,sid) in enumerate(nodes) if i!=j]
            save(home/"paseo-x/hosts.json",dict(label="pc"+str(i),peers=peers,projects=[]))
        def readings():
            return {r["id"]:r["pct"] for r in read(first/"quota-x2.json",{}).get("rows",[])}
        def merged():
            return readings()=={"gemini-weekly":21,"weekly":47}
        try:
            wait(merged)
        except RuntimeError:
            print("Fixture values",readings())
            raise
        routes=first/"paseo-x/hosts.json"
        active=read(routes)
        save(routes,dict(label="pc0",peers=[],projects=[]))
        def unshared():
            return readings()=={"gemini-weekly":20,"weekly":45}
        wait(unshared)
        save(routes,active)
        wait(merged)
        print("Registration, rename, removal, three-host merge, account isolation, revocation and reconnection OK")


if __name__=="__main__":
    main()
