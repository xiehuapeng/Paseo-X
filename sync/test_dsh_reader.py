"""Offline sample v4 archives only. No provider or Paseo sessions are opened."""
import ctypes
from ctypes import wintypes
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from uuid import uuid4

import dsh_reader as reader


class ReaderTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name).resolve()
        self.ids = []
        self.archived = []
        self.samples = []
        (self.home / "storages").mkdir()

    def add(self, *, rpc=True, text="你好", done=True, **header):
        sid = "session-" + str(uuid4())
        self.ids.append(sid)
        f = self.home / "sessions" / "workspace" / sid / "session.v4.jsonl.zstd"
        f.parent.mkdir(parents=True)
        source = {"kind": "user"}
        if rpc:
            source["rpcId"] = str(uuid4())
        events = [
            dict(type="session", version=4, cwd=str(self.home), id=sid, createdAt=22000, **header),
            dict(type="session/title", data={"title": "工作进度"}),
            dict(type="turn/start", data={}),
            dict(type="user/message", data=dict(role="user", source=source,
                 content=[dict(type="text", text=text)])),
        ]
        if done:
            events.append(dict(type="turn/end", data={}))
        self.samples.append((str(f), "\n".join(map(json.dumps, events)) + "\n"))
        return sid

    def build(self):
        config = {
            "global": dict(workspaceIds=["w"], defaultWorkspaceId="w", archivedSessionIds=self.archived),
            "tables": {"workspaces": {"w": dict(path=str(self.home), title="default-workspace",
                                                  sessionIds=self.ids)}},
        }
        (self.home / "storages/workspace.json").write_text(json.dumps(config), encoding="utf-8")
        subprocess.run(["node", "-e", """
            const fs=require('node:fs'), z=require('node:zlib');
            for (const [path, text] of JSON.parse(fs.readFileSync(0, 'utf8')))
              fs.writeFileSync(path, z.zstdCompressSync(text));
        """], input=json.dumps(self.samples).encode(), check=True)

    def test_scope_and_creation_cutoff(self):
        normal = self.add()
        self.archived.append(self.add())
        self.add(origin="subagent")
        self.add(delegationDepth=1)
        self.add(text=" ")
        self.add(rpc=False)
        self.build()
        rows = reader._scan(self.home, set(), 22)
        self.assertEqual([(r["id"], r["ready"], r["project"], r["users"]) for r in rows],
                         [(normal, True, "默认工作区", ["你好"])])
        self.assertEqual(reader._scan(self.home, set(), 23), [])
        self.assertEqual(reader._scan(self.home, {normal}, 23), rows)

    def test_acp_needs_an_exact_binding(self):
        sid = self.add(rpc=False)
        self.build()
        self.assertEqual(reader._scan(self.home, set(), 0), [])
        self.assertEqual(reader._scan(self.home, {sid}, 0)[0]["id"], sid)

    def test_unfinished_turn(self):
        self.add(done=False)
        self.build()
        self.assertFalse(reader._scan(self.home, set(), 0)[0]["ready"])

    def test_lock_rechecked_on_cached_session(self):
        self.add()
        self.build()
        self.assertTrue(reader._scan(self.home, set(), 0)[0]["ready"])
        lock = Path(self.samples[0][0]).with_name("session.lock")
        name = "Local\\dsh-session-lock-" + hashlib.sha256(str(lock).lower().encode()).hexdigest()
        create = reader._kernel.CreateSemaphoreW
        create.argtypes = [ctypes.c_void_p, wintypes.LONG, wintypes.LONG, wintypes.LPCWSTR]
        create.restype = wintypes.HANDLE
        handle = create(None, 0, 1, name)
        self.assertTrue(handle)
        try:
            self.assertFalse(reader._scan(self.home, set(), 0)[0]["ready"])
        finally:
            reader._kernel.CloseHandle(handle)
        self.assertTrue(reader._scan(self.home, set(), 0)[0]["ready"])


if __name__ == "__main__":
    unittest.main()
