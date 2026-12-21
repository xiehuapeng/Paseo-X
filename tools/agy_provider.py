"""Use the official observer, retaining the local provider identity and quota card."""
import json,shutil
from pathlib import Path

NAME="paseo-x-antigravity"

def build(resources, dest):
    src=resources/"builtin-plugins/antigravity-provider"
    shutil.copytree(src,dest,dirs_exist_ok=True)
    manifest=json.loads((src/"paseo-plugin.json").read_text("utf8"))
    manifest.update(id=NAME,requirements={"paseo":">=0.22.1"})
    (dest/"paseo-plugin.json").write_text(json.dumps(manifest),"utf8")
    # The existing x.3 usage plugin shares readings with the other host.
    (dest/"index.server.ts").write_text(
        'import {createAntigravityProvider} from "./server/provider.js";\n'
        'export default function contribute(server){server.registerProvider(createAntigravityProvider());return ()=>{};}\n',"utf8")
    f=dest/"server/provider.ts"
    code=f.read_text("utf8")
    if 'id: "antigravity"' not in code or 'createSessionObserver: createAntigravitySubagentObserver' not in code:
        raise ValueError("Unexpected official Antigravity plugin")
    code=code.replace('id: "antigravity"', 'id: "agydesktop"').replace('label: "Antigravity"', 'label: "反重力"')
    # Do not inherit the official plugin's automatic full-access default for existing users.
    code=code.replace('default: true,','default: false,')
    f.write_bytes(code.encode())

def register(cfg, path, bridge):
    cfg["plugins"][NAME]={"source":"directory","path":str(path),"enabled":True}
    p=cfg["agents"]["providers"]["agydesktop"]
    p.pop("extends",None)
    p["command"]=[p["command"][0],str(bridge),"agydesktop","acp","--app-data-dir","antigravity"]

def upgrade_handle(a):
    h=a.get("persistence")
    if a["provider"]!="agydesktop" or not h or not h.get("sessionId") or h["sessionId"].startswith("plugin:"):
        return False
    metadata=h.setdefault("metadata",{})
    if "pluginProviderPersistence" in metadata:return False
    metadata["pluginProviderPersistence"]={"version":1,"data":{"sessionId":h["sessionId"]}}
    return True
