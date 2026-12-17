"""Offline app-server integration with the existing loopback Responses fixture."""
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import codex_placement as placement

base = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(base / "paseo-codex" if (base / "paseo-codex").is_dir() else base / "codex"))
import check_v2 as fixture


class Placement(unittest.TestCase):
    def setUp(self):
        self.exe = placement._executable()
        tmp = tempfile.TemporaryDirectory(prefix="codex-placement-")
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        server = fixture.ThreadingHTTPServer(("127.0.0.1", 0), fixture.Fixture)
        self.addCleanup(server.server_close)
        server.command = None
        server.count = 0
        server.lock = threading.Lock()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.server = server
        env = fixture.isolated(root, f"http://127.0.0.1:{server.server_port}/v1")
        self.home = root / "home"
        codex = self.home / ".codex"
        codex.mkdir()
        (codex / "config.toml").write_bytes((root / "CODEX_HOME/config.toml").read_bytes())
        env.update(CODEX_HOME=str(codex), CODEX_SQLITE_HOME=str(codex))
        entry = root / "LOCALAPPDATA/PaseoSetup/codex/codex.cmd"
        entry.parent.mkdir(parents=True)
        entry.write_text(f'"unused" "%~dp0launch.cjs" "{self.exe}" %*\n', encoding="ascii")
        isolated = patch.dict(os.environ, env, clear=True)
        isolated.start()
        self.addCleanup(isolated.stop)
        self.assertEqual(Path.home() / ".codex", codex)
        self.env = env

    def test_native_placement(self):
        work = self.home / "work"
        work.mkdir()
        with placement._client(self.exe, self.env) as rpc:
            section = rpc("threadSection/create", name="随便问")["section"]["id"]
            projects = [
                rpc("project/create", name="同名", idempotencyKey=str(uuid4()),
                    roots=[{"path": str(path)}])["project"]["id"]
                for path in (self.home, work)
            ]

        with fixture.App([str(self.exe), "app-server"], work, self.env) as app:
            self.addCleanup(app.proc.stdout.close)
            self.addCleanup(app.proc.stderr.close)
            app.init()
            threads = []
            for i in range(2):
                response = app.rpc("thread/start", cwd=str(work), approvalPolicy="on-request",
                                   sandbox="read-only")
                self.assertEqual(response["modelProvider"], "fixture")
                tid = response["thread"]["id"]
                threads.append(tid)
                if i == 0:
                    with self.assertRaisesRegex(RuntimeError, "codexThreadUnavailable"):
                        placement.place(tid, "section", section)
                app.rpc("turn/start", threadId=tid, input=[{"type": "text", "text": "fixture"}])
                if tid not in app.completed:
                    app.wait(lambda _: tid in app.completed)

            casual, formal = threads
            with self.assertRaisesRegex(RuntimeError, "codexTargetUnavailable"):
                placement.place(casual, "section", str(uuid4()))
            self.assertEqual(placement.place(casual, "section", section), "placed")
            self.assertEqual(placement.place(casual, "section", section), "already")
            self.assertEqual(placement.place(casual, "project", projects[1]), "occupied")
            self.assertEqual(placement.place(formal, "project", projects[1]), "placed")
            self.assertEqual(placement.place(formal, "project", projects[0]), "occupied")
            self.assertEqual(placement.place(formal, "section", section), "occupied")

        with placement._client(self.exe, self.env) as rpc:
            def ids(**filters):
                page = rpc("thread/list", archived=False, sourceKinds=[], modelProviders=[],
                           useStateDbOnly=True, **filters)
                return [t["id"] for t in page["data"]]

            self.assertEqual(ids(sectionId=section), [casual])
            self.assertEqual(ids(projectId=projects[1]), [formal])
            self.assertEqual(ids(projectId=projects[0]), [])
            rpc("thread/archive", threadId=casual)
        with self.assertRaisesRegex(RuntimeError, "codexThreadUnavailable"):
            placement.place(casual, "section", section)
        self.assertEqual(self.server.count, 2)


if __name__ == "__main__":
    unittest.main()
