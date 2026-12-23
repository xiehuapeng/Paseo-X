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


def upgrade_sync(directory, source):
    """Upgrade the known Windows worker in place, leaving its task and state untouched."""
    script = directory/"sync.py"
    original = script.read_bytes()
    incoming = source.read_bytes()
    if original == incoming:
        return
    if hashlib.sha256(original.replace(b"\r\n", b"\n")).hexdigest() != (
        "fff4123fbcc288d3977c1d4426018eb7ba2d1d52ec8dbae9c7e36a405f1d06cc"
    ):
        raise ValueError("Unknown native sync script. Check local changes before upgrading.")
    with (directory/"worker.lock").open("a+b") as handle:
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        backup = directory/"backups"/"pre-x5-sync.py"
        backup.parent.mkdir(exist_ok=True)
        if not backup.exists():
            backup.write_bytes(original)
        if backup.read_bytes() != original:
            raise ValueError("Check the existing worker backup")
        tmp = script.with_suffix(".py.next")
        with tmp.open("wb") as f:
            f.write(incoming)
            f.flush()
            os.fsync(f.fileno())
        tmp.replace(script)


if __name__ == "__main__":
    home = Path.home()/".paseo"
    if sys.argv[1] == "daemon":
        ensure_daemon(sys.argv[2], home)
    elif sys.argv[1] == "sync":
        run_sync(home)
