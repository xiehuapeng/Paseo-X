"""Assign one persisted Codex thread through the owning host's app-server."""
import json
import os
import re
import subprocess
import shutil
import threading
from contextlib import contextmanager
from pathlib import Path


def _executable():
    entry = Path(os.environ["LOCALAPPDATA"]) / "PaseoSetup/codex/codex.cmd"
    if not entry.exists() and os.environ.get("PASEO_X_SYNC_STATE"):
        exe = shutil.which("codex.exe")
        if not exe:
            raise RuntimeError("Install codex.exe on PATH for native project placement")
        return Path(exe)
    match = re.search(r'"%~dp0launch\.cjs" "([^"]+\.exe)" %\*', entry.read_text("ascii"))
    if not match:
        raise RuntimeError("codexLauncher")
    exe = Path(match[1])
    if not exe.is_file() and r"\WindowsApps\OpenAI.Codex_" in str(exe):
        # Store updates rotate the install directory, as in Paseo's launch.cjs.
        folder = subprocess.check_output(
            ["powershell.exe", "-NoProfile", "-Command", "(Get-AppxPackage OpenAI.Codex).InstallLocation"],
            timeout=10, creationflags=subprocess.CREATE_NO_WINDOW,
        ).decode().strip()
        exe = Path(folder) / "app/resources/codex.exe"
    if not exe.is_absolute() or not exe.is_file():
        raise RuntimeError("codexExecutable")
    return exe


@contextmanager
def _client(exe, env):
    proc = subprocess.Popen(
        [exe, "app-server"], env=env, cwd=env["CODEX_HOME"], creationflags=subprocess.CREATE_NO_WINDOW,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    )
    deadline = threading.Timer(25, proc.kill)
    seq = 0

    def rpc(method, **params):
        nonlocal seq
        packet = {"method": method, "params": params}
        if method != "initialized":
            seq += 1
            packet["id"] = seq
        proc.stdin.write(json.dumps(packet).encode() + b"\n")
        proc.stdin.flush()
        if method == "initialized":
            return
        for line in proc.stdout:
            reply = json.loads(line)
            if "method" in reply or reply.get("id") != seq:
                continue
            if "error" in reply:
                raise RuntimeError(method)
            return reply["result"]
        if not deadline.is_alive():
            raise TimeoutError("codexPlacement")
        raise RuntimeError("codexExited")

    deadline.start()
    try:
        with proc:
            rpc("initialize", clientInfo={"name": "paseo_sync", "version": "1.0"},
                capabilities={"experimentalApi": True})
            rpc("initialized")
            yield rpc
    finally:
        deadline.cancel()


def _membership(rpc, thread_id):
    result = rpc("thread/list", includedThreadIds=[thread_id], archived=False,
                 modelProviders=[], sourceKinds=[], useStateDbOnly=True)
    thread = next((t for t in result["data"] if t["id"] == thread_id), None)
    if thread is None:
        raise RuntimeError("codexThreadUnavailable")
    section = thread["section"]
    return {"section": section["id"] if section else None, "project": thread["projectId"]}


def place(thread_id, kind, target_id):
    """Return placed, already or occupied. Never move a previously assigned thread."""
    catalog = {"section": "threadSection/list", "project": "project/list"}[kind]
    home = str(Path.home() / ".codex")
    env = dict(os.environ, CODEX_HOME=home, CODEX_SQLITE_HOME=home)
    with _client(_executable(), env) as rpc:
        cursor = None
        while True:
            page = rpc(catalog, cursor=cursor, limit=100)
            if any(item["id"] == target_id for item in page["data"]):
                break
            cursor = page["nextCursor"]
            if not cursor:
                raise RuntimeError("codexTargetUnavailable")

        current = _membership(rpc, thread_id)
        if current[kind] == target_id:
            return "already"
        if any(current.values()):
            return "occupied"
        if kind == "section":
            rpc("thread/section/move", threadId=thread_id, sectionId=target_id)
        else:
            rpc("thread/metadata/update", threadId=thread_id, projectId=target_id)
        if _membership(rpc, thread_id)[kind] != target_id:
            raise RuntimeError("codexPlacementUnconfirmed")
        return "placed"
