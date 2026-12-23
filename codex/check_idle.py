"""Offline Windows smoke test with the installed Codex executable and isolated data."""
import argparse
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
from uuid import uuid4
from http.server import ThreadingHTTPServer

from check_v2 import App, Fixture, isolated

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"sync"))
import release


def check(tmp, http, launcher):
    env = isolated(tmp, f"http://127.0.0.1:{http.server_port}/v1")
    aid = env["PASEO_AGENT_ID"] = str(uuid4())
    home, codex = Path(env["PASEO_HOME"]), Path(env["CODEX_HOME"])
    db = sqlite3.connect(home/"paseo.db")
    db.execute("CREATE TABLE agent_message_queue_items(recipient_id TEXT)")
    db.close()
    record = home/"agents"/"fixture"/(aid+".json")
    record.parent.mkdir(parents=True)
    if launcher.suffix == ".cmd":
        command = [str(launcher.resolve()), "app-server"]
    else:
        exe = next((Path(os.environ["LOCALAPPDATA"])/"Microsoft/WinGet/Packages").glob(
            "OpenAI.Codex_*/codex-x86_64-pc-windows-msvc.exe"))
        command = [shutil.which("node"), str(launcher.resolve()), str(exe), "app-server"]
    project = tmp/"project"
    project.mkdir()
    with App(command, project, env) as app:
        app.init()
        tid = app.rpc("thread/start", approvalPolicy="never", sandbox="read-only",
                      cwd=str(project))["thread"]["id"]
        lock = codex/"thread-writer-locks"/(tid+".lock")
        record.write_text(json.dumps(dict(provider="codex", id=aid, lastStatus="idle",
                                         persistence=dict(sessionId=tid))), encoding="utf8")

        def turn():
            app.completed.clear()
            app.rpc("turn/start", threadId=tid, input=[dict(type="text", text="fixture", text_elements=[])])
            if tid not in app.completed:
                app.wait(lambda _: tid in app.completed)

        turn()
        start = time.monotonic()
        assert release.holders(lock)
        while time.monotonic()-start < 75 and release.holders(lock):
            time.sleep(1)
        assert 59 <= time.monotonic()-start < 75 and not release.holders(lock)
        assert tid not in app.rpc("thread/loaded/list")["data"]
        print("Automatic release confirmed by Windows", flush=True)
        assert app.rpc("thread/resume", threadId=tid, cwd=str(project), excludeTurns=True)["thread"]["id"] == tid
        turn()
        time.sleep(1.2)
        state = release.run(home,codex,aid,"check")
        assert state["status"] == "ready", state
        result = release.run(home,codex,aid,"release")
        assert result["status"] == "released" and not release.holders(lock), result
        turn()
        history = app.rpc("thread/read",threadId=tid,includeTurns=True)["thread"]
        assert history["id"] == tid and len(history["turns"]) == 3 and http.count == 3
        print("Manual release, resume and direct turn confirmed on the same three-turn thread")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--launcher", type=Path, default=Path(__file__).with_name("launch.cjs"))
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="codex-idle-") as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as http:
        http.command, http.count, http.lock = None, 0, threading.Lock()
        threading.Thread(target=http.serve_forever, daemon=True).start()
        try:
            check(Path(tmp), http, args.launcher)
        finally:
            http.shutdown()
