"""Inspect a local Codex writer and ask only its own Paseo launcher to park it."""
import argparse
import ctypes as ct
from ctypes import wintypes as wt
import json
import os
from pathlib import Path
import subprocess
import time
from uuid import UUID, uuid4


class UniqueProcess(ct.Structure):
    _fields_ = [("pid", wt.DWORD), ("start", wt.FILETIME)]


class ProcessInfo(ct.Structure):
    _fields_ = [("process", UniqueProcess), ("app", ct.c_wchar * 256),
                ("service", ct.c_wchar * 64), ("kind", ct.c_int),
                ("status", wt.ULONG), ("session", wt.DWORD), ("restartable", wt.BOOL)]


def holders(lock):
    # Codex leaves empty lock files behind. Query open handles without taking a lock.
    if os.name != "nt" or not lock.parent.is_dir():
        raise OSError("No local Codex lock directory")
    rm = ct.WinDLL("rstrtmgr")
    session = wt.DWORD()
    if rm.RmStartSession(ct.byref(session), 0, ct.create_unicode_buffer(33)):
        raise OSError("RmStartSession")
    try:
        files = (wt.LPCWSTR * 1)(str(lock))
        if rm.RmRegisterResources(session, 1, files, 0, None, 0, None):
            raise OSError("RmRegisterResources")
        items = (ProcessInfo * 16)()
        needed, count, reason = wt.UINT(), wt.UINT(len(items)), wt.DWORD()
        if rm.RmGetList(session, ct.byref(needed), ct.byref(count), items, ct.byref(reason)):
            raise OSError("RmGetList")
        return [item.process.pid for item in items[:count.value]]
    finally:
        rm.RmEndSession(session)


def process_owner(pid):
    # Only the classification leaves PowerShell, never command lines or account details.
    script = r"""
$ErrorActionPreference = 'Stop'
$proc = Get-CimInstance Win32_Process -Filter "ProcessId=$target"
if ($proc.Name -notmatch '^codex(?:-(?:x86_64|aarch64)-pc-windows-msvc)?\.exe$') { return }
$sid = (Invoke-CimMethod -InputObject $proc -MethodName GetOwnerSid).Sid
if ($sid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { return }
for ($i = 0; $i -lt 6; $i++) {
    $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.ParentProcessId)"
    if (!$parent -or $parent.CreationDate -gt $proc.CreationDate) { return }
    if ($parent.Name -eq 'Paseo.exe' -or ($parent.Name -eq 'node.exe' -and
        $parent.CommandLine -match '[\\/](?:codex[\\/]launch\.cjs(?:["\s]|$)|@getpaseo[\\/])')) {
        'paseo'; return
    }
    if ($parent.Name -in 'ChatGPT.exe','Codex.exe','Code.exe' -or
        ($parent.Name -eq 'node.exe' -and $parent.CommandLine -match '[\\/]@openai[\\/]codex[\\/]')) {
        'codex'; return
    }
    $proc = $parent
}
"""
    result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                             f"$target = {pid}\n" + script], capture_output=True, timeout=5,
                            check=True, creationflags=subprocess.CREATE_NO_WINDOW)
    return result.stdout.decode("ascii").strip()


def unavailable(reason, owner="unknown"):
    return dict(owner=owner, status="unavailable", reason=reason)


def read(path):
    return json.loads(path.read_text("utf-8-sig"))


def ask_launcher(directory, identity, lock, timeout=12):
    request = directory / f"{identity['threadId']}.{uuid4().hex}.request"
    response = request.with_suffix(".response")
    staging = request.with_suffix(".tmp")
    try:
        staging.write_text(json.dumps(identity), encoding="utf8")
        staging.replace(request)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if response.exists():
                reply = read(response)
                if reply.get("status") == "released" and reply.get("owner") == "none":
                    if holders(lock):
                        return unavailable("仍有进程占用，请刷新后查看")
                    return dict(owner="none", status="released")
                if reply.get("status") == "busy":
                    return dict(owner="paseo", status="busy", reason="仍有任务、审批、终端或排队消息")
                return unavailable("未能确认会话空闲")
            time.sleep(0.1)
        return unavailable("释放结果未确认，请刷新后查看")
    finally:
        request.unlink(missing_ok=True)
        response.unlink(missing_ok=True)
        staging.unlink(missing_ok=True)


def inspect(home, codex, agent_id, action):
    if str(UUID(agent_id)) != agent_id or action not in ("check", "release"):
        return unavailable("会话参数无效")
    paths = list((home / "agents").glob(f"*/{agent_id}.json"))
    if len(paths) != 1:
        return unavailable("无法唯一定位本机会话")
    agent = read(paths[0])
    saved = agent.get("persistence") or {}
    thread_id = saved.get("sessionId")
    if (agent.get("id") != agent_id or agent.get("provider") != "codex" or
            saved.get("provider", "codex") != "codex" or not thread_id or
            str(UUID(thread_id)) != thread_id or agent.get("archivedAt") or
            agent.get("internal") or agent.get("background") or agent.get("parentAgentId") or
            (agent.get("labels") or {}).get("paseo.parent-agent-id")):
        return unavailable("仅支持已绑定的 Codex 主会话")

    lock = codex / "thread-writer-locks" / f"{thread_id}.lock"
    pids = holders(lock)
    if not pids:
        return dict(owner="none", status="unavailable")
    if len(pids) != 1:
        return unavailable("多个进程正在访问会话")
    owner = process_owner(pids[0])
    if owner == "codex":
        return unavailable("请在原生 Codex 中结束占用", owner)
    if owner != "paseo":
        return unavailable("无法核实写锁所属进程")

    directory = home / "paseo-x" / "idle"
    try:
        marker = read(directory / f"{thread_id}.json")
    except FileNotFoundError:
        return unavailable("当前进程未启用安全释放", owner)
    identity = dict(pid=pids[0], agentId=agent_id, threadId=thread_id)
    if any(marker.get(key) != value for key, value in identity.items()):
        return unavailable("占用信息已变化，请刷新", owner)
    if (marker.get("busy") is not False or agent.get("lastStatus") != "idle" or
            agent.get("activeTurn") or agent.get("waitingOn") or agent.get("localWaitingOn") or
            agent.get("nextTurnPending") or agent.get("pendingPermissions") or
            (agent.get("backgroundWork") or {}).get("count")):
        return dict(owner=owner, status="busy", reason="仍有任务、审批或排队消息")
    if action == "check":
        return dict(owner=owner, status="ready")
    return ask_launcher(directory, identity, lock)


def run(home, codex, agent_id, action):
    try:
        return inspect(home, codex, agent_id, action)
    except (OSError, ValueError, TypeError, AttributeError, subprocess.SubprocessError):
        return unavailable("无法核实占用状态，请刷新后重试")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--agent", required=True)
    parser.add_argument("--action", required=True, choices=["check", "release"])
    args = parser.parse_args()
    home = Path(os.getenv("PASEO_HOME") or Path.home() / ".paseo")
    codex = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex")
    print(json.dumps(run(home, codex, args.agent, args.action)))
