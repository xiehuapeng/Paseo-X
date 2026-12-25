"""Scheduled task entry for the current Windows user. No credentials or custom endpoints."""
import json
import hashlib
import msvcrt
import os
from pathlib import Path
import runpy
import subprocess
import sys


def read(path):
    return json.loads(path.read_text("utf-8-sig"))


def ensure_daemon(cli, home):
    def invoke(*args):
        return subprocess.run([cli, "daemon", *args, "--home", home, "--json"],
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              creationflags=subprocess.CREATE_NO_WINDOW, timeout=120, check=True)

    status = json.loads(invoke("status").stdout)
    if status["localDaemon"] == "stopped" and not status["pid"]:
        invoke("start", "--timeout", "90")


def sync_script(home):
    history = home/"paseo-x/install.json"
    if not history.exists() or not (steps := read(history)):
        raise ValueError("Install the overlay first")
    step = steps[-1]
    entry = step["after"]["paseo-agent-sidebar"]
    cfg = read(home/"config.json")
    if not cfg.get("pluginsEnabled") or cfg["plugins"].get("paseo-agent-sidebar") != entry:
        raise ValueError("Check the active overlay before syncing")
    return Path(entry["path"]).parent/"sync/sync.py"


def run_sync(home):
    script = sync_script(home)
    state = home/"paseo-x/native-sync"
    state.mkdir(exist_ok=True)
    os.environ.update(PASEO_HOME=str(home), PASEO_X_SYNC_STATE=str(state))
    sys.path.insert(0, str(script.parent))
    sys.argv = [str(script), "--apply", "--watch"]
    runpy.run_path(str(script), run_name="__main__")


def replace_worker_file(target, incoming):
    tmp = target.with_suffix(target.suffix + ".next")
    with tmp.open("wb") as f:
        f.write(incoming)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(target)


def upgrade_sync(directory, source):
    """Upgrade the known Windows worker in place, leaving its task and state untouched."""
    scripts = {
        "codex-history.cjs": {"a25cc192e2f578f56d52efd00507c28c6e18e96c31fdb7b2327030c35ae544c5",
                              "271ebc78d011e71d169a2f4601e33fbad8b6e1767174591c8470499cd6ef816c",
                              "242a2d3d005450d1bcf1d06332df1e392ff27760a6b4414b73743d026fe15447",
                              "41da71191a671d64551e9dead02e2a8c79a6e79fe101bb6a719ba5df902d9186"},
        "codex_reader.py": {"562674bdde8c1748a7e6be8068bb0277793da76472dffc8b932e3d7c9da24268",
                            "114c0087e8fb3c3390c30fb724da93f284aa6ad06134855661e2e778ec907223"},
        "doubao_projects.py": {"bda4abbf1a78c9ea8f65be4c83c52f8ed63b6a72161e40200b2286d9e9a23100"},
        "doubao_reader.py": {"28875f09075f48923cf361ff7002c1d70e8c964e803ad45198ababd4f6c37bf1",
                             "2edd04bca9272d8bf6974141cf1f694cd55f6e2a45da67f324ca28e627a12cdb"},
        "doubao-history.cjs": {"f2b2b46a4f9d918c27367b38b3543805b79eaf40dae2ca215bba62d3287d77f8",
                               "b684a5b7ae27d2446d178b645ac671bb45c6c5d6e2ca225a1c35b275a9a95d0b"},
        "sync.py": {"adb54496f91fe46fe2139f75fb330014d882ed3ca1e06c4b279528b4ab2bb13a",
                    "59d6eaf40c7a70e667fd1f6585dad98c36af0fc3e772517ce84d47672d8c728c",
                    "fff4123fbcc288d3977c1d4426018eb7ba2d1d52ec8dbae9c7e36a405f1d06cc",
                    "165c857918285966887f6cd9764d7bc1e07e61e5062257498ec06cad44c035a0",
                    "fd46602ed5420e884544652f751b0814ba28c1e7c14d2c1e1fa8ba641e0c2289",
                    "5a55e152cada93d5db7c38434a1a952c1f802a5d39e80c7d7fd82e987c493577",
                    "819ed3dda9093145a61ad2296ef4a7a4441e85f5939eeec54db7edac62120c69"},
    }
    with (directory/"worker.lock").open("a+b") as handle:
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        updates = []
        for name, supported in scripts.items():
            target = directory/name
            incoming = source.with_name(name).read_bytes()
            if name.startswith("doubao") and not target.exists():
                updates.append((target,incoming))
                continue
            original = target.read_bytes()
            normalized = original.replace(b"\r\n", b"\n")
            if normalized == incoming.replace(b"\r\n", b"\n"):
                continue
            digest = hashlib.sha256(normalized).hexdigest()
            if digest not in supported:
                raise ValueError("Unknown native sync script. Check local changes before upgrading.")
            backup = directory/"backups"/("before-"+digest[:12])/name
            backup.parent.mkdir(parents=True, exist_ok=True)
            if not backup.exists():
                backup.write_bytes(original)
            if backup.read_bytes()!=original:
                raise ValueError("Check the existing worker backup")
            updates.append((target,incoming))
        # Upgrade the segment-aware reader before enabling the new worker path.
        for target,incoming in updates:
            replace_worker_file(target,incoming)


if __name__ == "__main__":
    home = Path.home()/".paseo"
    if sys.argv[1] == "daemon":
        ensure_daemon(sys.argv[2], home)
    elif sys.argv[1] == "sync":
        run_sync(home)
