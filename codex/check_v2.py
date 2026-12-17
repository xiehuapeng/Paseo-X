"""Check Codex subagent mode inheritance against a loopback-only Responses fixture.

Default: manually reopen the same parent in a new app-server for each mode.
--hot: verify the stock CLI keeps the original child's stale mode.
--launcher PATH: send three turns through one Paseo launcher connection.
--saved with --launcher: reopen the parent using a simulated Paseo mode record.
--first up/down/implicit/retry: set or omit permissions before the very first turn.
"""

import argparse
import json
import os
import queue
import shutil
import subprocess
import tempfile
import threading
import time
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import uuid4


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.send_error(404)

    def do_POST(self):
        if self.path.split("?")[0] != "/v1/responses":
            self.send_error(404)
            return
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if self.headers.get("Content-Encoding", "") == "zstd":
            import zstandard

            body = zstandard.ZstdDecompressor().decompress(body)
        data = json.loads(body)
        server = self.server
        with server.lock:
            server.count += 1
            n = server.count
            command = server.command
            if command:
                server.command = None
        if command:
            name, args = command
            item = {
                "type": "function_call",
                "name": name,
                "arguments": json.dumps(args),
                "call_id": f"call{n}",
                "id": f"fc_{n}",
            }
            for group in data["tools"]:
                if group["type"] == "namespace" and any(t.get("name") == name for t in group["tools"]):
                    item["namespace"] = group["name"]
        else:
            item = {
                "type": "message",
                "id": f"msg_{n}",
                "role": "assistant",
                "content": [{"type": "output_text", "text": "OK", "annotations": []}],
            }
        rid = "resp_" + str(n)
        events = [
            {"type": "response.created", "response": {"id": rid, "status": "in_progress"}},
            {"type": "response.output_item.done", "output_index": 0, "item": item},
            {
                "type": "response.completed",
                "response": {
                    "id": rid,
                    "status": "completed",
                    "output": [item],
                    "usage": {"input_tokens": 25, "output_tokens": 5, "total_tokens": 30},
                },
            },
        ]
        raw = "".join(
            "event: " + e["type"] + "\ndata: " + json.dumps(e) + "\n\n" for e in events
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class App:
    def __init__(self, args, cwd, env):
        self.messages = queue.Queue()
        self.err = []
        self.seq = 0
        self.completed = set()
        self.proc = subprocess.Popen(
            args,
            cwd=cwd,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )

        def receive():
            for line in self.proc.stdout:
                self.messages.put(json.loads(line))
            self.messages.put(None)

        threading.Thread(target=receive, daemon=True).start()
        threading.Thread(target=lambda: self.err.extend(self.proc.stderr), daemon=True).start()

    def __enter__(self):
        return self

    def __exit__(self, typ, *_):
        self.proc.stdin.close()
        try:
            self.proc.wait(5)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
        if typ:
            print("Fixture stderr", "".join(self.err[-5:])[:1200])

    def wait(self, matches, timeout=12):
        deadline = time.monotonic() + timeout
        while True:
            packet = self.messages.get(timeout=max(0.01, deadline - time.monotonic()))
            if packet is None:
                raise RuntimeError("app-server exited")
            name = packet.get("method")
            params = packet.get("params", {})
            if name == "turn/completed":
                turn = params["turn"]
                if turn["status"] != "completed":
                    raise RuntimeError(str(turn.get("error"))[:450])
                self.completed.add(params["threadId"])
            if "id" in packet and name:
                raise RuntimeError("Unexpected server request: " + name)
            if matches(packet):
                return packet

    def rpc(self, name, **params):
        self.seq += 1
        msg = {"jsonrpc": "2.0", "method": name, "params": params}
        if name != "initialized":
            msg["id"] = self.seq
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()
        if name != "initialized":
            response = self.wait(lambda p: p.get("id") == self.seq)
            if "error" in response:
                raise RuntimeError(name + ": " + str(response["error"])[:460])
            return response["result"]

    def init(self):
        self.rpc(
            "initialize",
            clientInfo={"name": "offline_v2_fixture", "version": "1.0"},
            capabilities={"experimentalApi": True},
        )
        self.rpc("initialized")


def isolated(tmp, url):
    env = {
        k: v
        for k, v in os.environ.items()
        if k.upper()
        in (
            "SYSTEMROOT",
            "WINDIR",
            "PATH",
            "COMSPEC",
            "PATHEXT",
            "SYSTEMDRIVE",
            "NUMBER_OF_PROCESSORS",
            "PROCESSOR_ARCHITECTURE",
        )
    }
    for key in (
        "HOME",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "TEMP",
        "TMP",
        "CODEX_HOME",
        "CODEX_SQLITE_HOME",
        "PASEO_HOME",
    ):
        folder = tmp / ("home" if key in ("HOME", "USERPROFILE") else key)
        folder.mkdir(exist_ok=True)
        env[key] = str(folder)
    env.update(
        HTTP_PROXY="http://127.0.0.1:1",
        HTTPS_PROXY="http://127.0.0.1:1",
        ALL_PROXY="http://127.0.0.1:1",
        NO_PROXY="127.0.0.1,localhost",
        OPENAI_BASE_URL=url,
        OFFLINE_FIXTURE_KEY="fixture",
    )
    (tmp / "CODEX_HOME" / "config.toml").write_text(
        f'''
model = "gpt-5.4"
model_provider = "fixture"
check_for_update_on_startup = false
[model_providers.fixture]
name = "offline fixture"
base_url = "{url}"
wire_api = "responses"
env_key = "OFFLINE_FIXTURE_KEY"
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
[features]
multi_agent_v2 = true
remote_plugin = false
[analytics]
enabled = false
[feedback]
enabled = false
[windows]
sandbox = "unelevated"
''',
        encoding="utf-8",
    )
    return env


MODES = {
    "read-only": ("on-request", "readOnly"),
    "workspace-write": ("on-request", "workspaceWrite"),
    "danger-full-access": ("never", "dangerFullAccess"),
}


def loaded_child(app, root, index, server):
    for _ in range(20):
        ids = app.rpc("thread/loaded/list")["data"]
        if len(ids) == 2 and root in ids:
            child = next(k for k in ids if k != root)
            t = app.rpc("thread/read", threadId=child, includeTurns=True)["thread"]
            if t["status"]["type"] == "idle" and len(t["turns"]) >= index + 1:
                return child
        time.sleep(0.15)
    raise RuntimeError(f"child not ready: {len(ids)} threads after {server.count} HTTP requests")


def check_context(tmp, tid, mode, previous_turn):
    f = next((tmp / "CODEX_HOME" / "sessions").rglob("*" + tid + ".jsonl"))
    events = [json.loads(row) for row in f.read_text(encoding="utf8").splitlines()]
    last = [e["payload"] for e in events if e["type"] == "turn_context"][-1]
    assert last["turn_id"] != previous_turn, "old turn reused"
    actual = (last["approval_policy"], last["sandbox_policy"]["type"])
    assert actual == (MODES[mode][0], mode), actual
    return last["turn_id"]


def check(args, server, tmp):
    env = isolated(tmp, f"http://127.0.0.1:{server.server_port}/v1")
    cwd = tmp / "project"
    cwd.mkdir()
    exe = args.exe or next(
        (Path(os.environ["LOCALAPPDATA"]) / "Microsoft/WinGet/Packages").glob(
            "OpenAI.Codex_*/codex-x86_64-pc-windows-msvc.exe"
        )
    )
    cmd = [str(exe.resolve()), "app-server"]
    if args.launcher:
        if args.launcher.suffix.lower() == ".cmd":
            cmd = [str(args.launcher.resolve()), "app-server"]
        else:
            cmd = [shutil.which("node"), str(args.launcher.resolve()), *cmd]
    if args.saved:
        aid = env["PASEO_AGENT_ID"] = str(uuid4())
        record = tmp / "PASEO_HOME" / "agents" / "fixture" / (aid + ".json")
        record.parent.mkdir(parents=True)
    root = child = None
    previous = {}
    base = "workspace-write" if args.workspace else "read-only"
    full = "danger-full-access"
    initial = full if args.first == "down" else base
    flow = [full, base, full] if args.first in ("up", "retry") else [base, full, base]
    with ExitStack() as stack:
        for i, mode in enumerate(flow):
            policy, kind = MODES[mode]
            if not i or args.saved or not (args.launcher or args.hot):
                stack.close()
                if args.saved and root:
                    mode_id = {
                        "read-only": "read-only",
                        "workspace-write": "auto",
                        "danger-full-access": "full-access",
                    }[mode]
                    state = {
                        "id": aid,
                        "provider": "codex",
                        "persistence": {"sessionId": root},
                        "config": {"modeId": mode_id},
                        "lastModeId": mode_id,
                    }
                    record.write_text(json.dumps(state), encoding="utf8")
                app = stack.enter_context(App(cmd, cwd, env))
                app.init()
            opts = {
                "approvalPolicy": policy,
                "sandbox": mode,
                "approvalsReviewer": "user",
                "cwd": str(cwd),
            }
            if root and (args.saved or not (args.launcher or args.hot)):
                if args.saved:
                    opts = {"cwd": str(cwd)}
                response = app.rpc("thread/resume", threadId=root, excludeTurns=True, **opts)
                assert root == response["thread"]["id"]
            elif not root:
                opts.update(approvalPolicy=MODES[initial][0], sandbox=initial)
                response = app.rpc("thread/start", multiAgentMode="proactive", **opts)
                root = response["thread"]["id"]
                print("Thread opened:", initial, flush=True)
            else:
                response = None
            if response:
                assert response["modelProvider"] == "fixture"
                effective = (response["approvalPolicy"], response["sandbox"]["type"])
                assert effective == MODES[mode if i else initial], effective
            server.command = (
                ("spawn_agent", {"task_name": "worker", "message": "fixture child one"})
                if i == 0
                else ("followup_task", {"target": "worker", "message": f"fixture child {i + 1}"})
            )
            sandbox = {"type": kind}
            if kind == "readOnly":
                sandbox["networkAccess"] = False
            elif kind == "workspaceWrite":
                sandbox.update(
                    networkAccess=False,
                    writableRoots=[],
                    excludeTmpdirEnvVar=False,
                    excludeSlashTmp=False,
                )
            app.completed.clear()
            permissions = dict(approvalPolicy=policy, sandboxPolicy=sandbox, approvalsReviewer="user")
            if not i and args.first == "implicit":
                permissions = {}
            if not i and args.first == "retry":
                try:
                    app.rpc("turn/start", threadId=root, input=[], model=7, **permissions)
                except RuntimeError as exc:
                    assert "-32600" in str(exc) or "-32602" in str(exc), exc
                else:
                    raise AssertionError("invalid first turn accepted")
                assert server.count == 0
                assert root in app.rpc("thread/loaded/list")["data"]
            app.rpc(
                "turn/start",
                threadId=root,
                input=[{"type": "text", "text": f"fixture parent {i}", "text_elements": []}],
                multiAgentMode="proactive",
                **permissions,
            )
            if root not in app.completed:
                app.wait(lambda _, parent=root, client=app: parent in client.completed)
            c = loaded_child(app, root, i, server)
            child = child or c
            assert c == child
            child_response = app.rpc("thread/resume", threadId=child, excludeTurns=True)
            t = child_response["thread"]
            assert (
                t["id"] == child and t["parentThreadId"] == root and t["canAcceptDirectInput"] is False
            ), t.get("source")
            result = (child_response["approvalPolicy"], child_response["sandbox"]["type"])
            expected = base if args.hot else mode
            assert result == MODES[expected], result
            for tid, expected_mode in [(root, mode), (child, expected)]:
                previous[tid] = check_context(tmp, tid, expected_mode, previous.get(tid))
            print(f"Parent {policy}/{mode} | child {result[0]}/{expected}", flush=True)
    print("PASS: stable V2 IDs, separate turn contexts, loopback requests", server.count)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--exe", type=Path)
    parser.add_argument("--first", choices=("up", "down", "implicit", "retry"))
    parser.add_argument(
        "--workspace", action="store_true", help="use workspace-write instead of read-only"
    )
    parser.add_argument(
        "--saved", action="store_true", help="simulate Paseo mode restoration from a temporary record"
    )
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--launcher", type=Path)
    modes.add_argument("--hot", action="store_true")
    args = parser.parse_args()
    if args.saved and not args.launcher:
        parser.error("--saved requires --launcher")
    if args.first and not args.launcher:
        parser.error("--first requires --launcher")
    with (
        tempfile.TemporaryDirectory(prefix="codex-child9-") as tmp,
        ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server,
    ):
        server.command = None
        server.count = 0
        server.lock = threading.Lock()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            check(args, server, Path(tmp))
        finally:
            server.shutdown()
