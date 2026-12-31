"""Build the Windows overlay from tracked files, excluding local settings and caches."""
import hashlib
import stat
import subprocess
import zipfile
from pathlib import Path
from portable import PLUGINS,PREVIEW,SRC,VERSION


def build():
    out=SRC/"dist"
    out.mkdir(exist_ok=True)
    name=f"Paseo-X-{VERSION}-windows-x64"
    path=out/(name+".zip")
    subprocess.run(["git","archive","--format=zip","-o",path,"HEAD","--",
                    "setup.cmd","tools","sync","acp","codex",*PLUGINS,
                    "docs/portable.md","README.md","README.en.md",
                    "docs/media","docs/operations.zh-CN.md"],cwd=SRC,check=True)
    with zipfile.ZipFile(path) as z:
        required={"setup.cmd","tools/portable.py","tools/runtime/package-lock.json","docs/portable.md",
                  "tools/update_codex.py","codex/launch.cjs","codex/idle.cjs","sync/release.py",
                  "tools/desktop-history.cjs","tools/desktop-paste.cjs","tools/desktop-quota.cjs",
                  "paseo-agent-sidebar/client/model-error.tsx","paseo-agent-sidebar/server/quota.ts",
                  "agy-desktop-usage/index.server.ts","sync/agy_reader.py",
                  "paseo-agent-sidebar/client/release.tsx","paseo-agent-sidebar/server/release.ts",
                  "paseo-agent-sidebar/shared/release.ts","tools/preview_runtime.py",
                  "paseo-agent-sidebar/client/ordering.ts","paseo-agent-sidebar/client/sort.tsx",
                  "sync/sync.py","sync/codex_reader.py","sync/codex-history.cjs","tools/background.py",
                  "acp/bridge.cjs","acp/doubao.cjs","tools/test-doubao.cjs",
                  "sync/doubao_projects.py","sync/doubao_reader.py","sync/doubao-history.cjs"}
        required.update(f"{PREVIEW}/{part}" for part in (
            "paseo-plugin.json","index.client.tsx","index.server.ts","shared/preview.ts",
            "server/catalog.ts","server/preview.ts","server/video.ts","worker/office.py","worker/render.py",
            "client/files.tsx","client/viewer.tsx","client/video.tsx","client/video-page.ts",
            "client/controls.tsx","client/download.ts"))
        if z.testzip() or not required.issubset(z.namelist()):
            raise ValueError("Incomplete release")
        for item in z.infolist():
            p=Path(item.filename.lower())
            if (stat.S_ISLNK(item.external_attr >> 16) or
                {"node_modules","vendor","preview-runtime","__pycache__",".venv"}.intersection(p.parts) or
                p.name in {"config.json","hosts.json","state.json","state.last-good.json","status.json","server-id","python-path.txt",
                           "doubao.json","sync-now.json","sync-now.json.tmp"}
                or p.suffix in {".key",".pem",".log",".db",".sqlite",".jsonl",".exe",".dll",".pyd",".pyc",".msi"}):
                raise ValueError("Private or generated file in release: "+item.filename)
        if z.read("tools/portable.py").splitlines() != (SRC/"tools/portable.py").read_bytes().splitlines():
            raise ValueError("Build from the committed version")
    digest=hashlib.sha256(path.read_bytes()).hexdigest()
    (out/(name+".sha256")).write_text(digest+"  "+path.name+"\n","ascii")
    print(path.name,digest)


if __name__=="__main__":
    build()
