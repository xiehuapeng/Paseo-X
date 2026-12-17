"""Read desktop DeepSeek Harness v4 sessions without opening a writable client."""
import ctypes
import hashlib
import json
from pathlib import Path
import re
import subprocess
from ctypes import wintypes


_root = re.compile(r"session-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
_cache = {}
_kernel = ctypes.WinDLL("kernel32", use_last_error=True)
_kernel.OpenSemaphoreW.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR]
_kernel.OpenSemaphoreW.restype = wintypes.HANDLE
_kernel.CloseHandle.argtypes = [wintypes.HANDLE]


def writer_held(file):
    # dsh-session-persistence-jsonl uses a logon-session-local named semaphore.
    # Only check existence. Never wait, acquire, or release the writer's lease.
    lease = str(file.parent / "session.lock").lower().encode("utf-8")
    name = "Local\\dsh-session-lock-" + hashlib.sha256(lease).hexdigest()
    handle = _kernel.OpenSemaphoreW(0x100000, False, name)
    if handle:
        _kernel.CloseHandle(handle)
        return True
    return ctypes.get_last_error() != 2  # Only ERROR_FILE_NOT_FOUND means free.


def _read(files):
    if not files:
        return []
    proc = subprocess.run(
        ["node", str(Path(__file__).with_name("dsh_read.cjs"))],
        input=json.dumps([str(f) for f in files]).encode(), capture_output=True,
        timeout=30, creationflags=subprocess.CREATE_NO_WINDOW, check=True,
    )
    return json.loads(proc.stdout)


def _scan(home, known, since):
    data = json.loads((home / "storages/workspace.json").read_text("utf-8-sig"))
    index = data["global"]
    archived = set(index["archivedSessionIds"])
    active = {}
    for key in index["workspaceIds"]:
        w = data["tables"]["workspaces"][key]
        cwd = Path(w["path"])
        if not cwd.is_absolute() or not cwd.is_dir():
            continue
        project = "默认工作区" if key == index["defaultWorkspaceId"] else w["title"] or cwd.name
        for sid in w["sessionIds"]:
            if sid not in archived and _root.fullmatch(sid):
                active[sid] = (w["path"], project)

    root = (home / "sessions").resolve()
    paths = {}
    for f in root.glob("*/*/session.v4.jsonl.zstd"):
        sid = f.parent.name
        if sid in active and f.resolve() == f:
            paths.setdefault(sid, []).append(f)
    stamps = {}
    for sid, matches in paths.items():
        if len(matches) != 1:
            continue
        f = matches[0]
        stat = f.stat()
        if sid in known or stat.st_mtime >= since:
            stamps[f] = (stat.st_mtime_ns, stat.st_size)

    for f in _cache.keys() - stamps.keys():
        del _cache[f]
    changed = [f for f in stamps if f not in _cache or _cache[f][0] != stamps[f]]
    for f, row in zip(changed, _read(changed), strict=True):
        _cache[f] = (stamps[f], row)
    rows = []
    for f, (mtime, _) in stamps.items():
        sid = f.parent.name
        cwd, project = active[sid]
        row = _cache[f][1]
        if not row or row["id"] != sid or row["cwd"] != cwd:
            continue
        if sid not in known and (not row["desktop"] or row["created"] < since):
            continue
        rows.append(dict(row, provider="dsh", project=project,
                         updated=mtime / 1e9, ready=row["ready"] and not writer_held(f)))
    return rows


def scan(known, since):
    cfg = json.loads((Path.home() / ".paseo/config.json").read_text("utf-8-sig"))
    home = Path(cfg["agents"]["providers"]["dsh"]["env"]["DSH_HOME"])
    return _scan(home, known, since)
