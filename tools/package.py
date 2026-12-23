"""Build the Windows overlay from tracked files, excluding local settings and caches."""
import hashlib
import subprocess
import zipfile
from pathlib import Path
from portable import SRC,VERSION


def build():
    out=SRC/"dist"
    out.mkdir(exist_ok=True)
    name=f"Paseo-X-{VERSION}-windows-x64"
    path=out/(name+".zip")
    subprocess.run(["git","archive","--format=zip","-o",path,"HEAD","--",
                    "setup.cmd","tools","sync","acp","codex","paseo-agent-sidebar",
                    "agy-desktop-usage","docs/portable.md","README.md","README.en.md",
                    "docs/media","docs/operations.zh-CN.md"],cwd=SRC,check=True)
    with zipfile.ZipFile(path) as z:
        required={"setup.cmd","tools/portable.py","tools/runtime/package-lock.json","docs/portable.md",
                  "tools/update_codex.py","codex/launch.cjs","codex/idle.cjs","sync/release.py",
                  "paseo-agent-sidebar/client/release.tsx","paseo-agent-sidebar/server/release.ts",
                  "paseo-agent-sidebar/shared/release.ts"}
        if z.testzip() or not required.issubset(z.namelist()):
            raise ValueError("Incomplete release")
        for f in z.namelist():
            p=Path(f)
            if ("node_modules" in p.parts or p.name in {"config.json","hosts.json","state.json","state.last-good.json","status.json","server-id"}
                or p.suffix in {".key",".pem",".log",".db",".sqlite",".jsonl"}):
                raise ValueError("Private or generated file in release: "+f)
        if z.read("tools/portable.py").splitlines() != (SRC/"tools/portable.py").read_bytes().splitlines():
            raise ValueError("Build from the committed version")
    digest=hashlib.sha256(path.read_bytes()).hexdigest()
    (out/(name+".sha256")).write_text(digest+"  "+path.name+"\n","ascii")
    print(path.name,digest)


if __name__=="__main__":
    build()
