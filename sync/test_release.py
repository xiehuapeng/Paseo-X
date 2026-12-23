from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from uuid import uuid4

import release


class Release(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.codex = self.home / "codex"
        self.aid, self.tid = str(uuid4()), str(uuid4())
        self.record = self.home / "agents" / "project" / f"{self.aid}.json"
        self.marker = self.home / "paseo-x" / "idle" / f"{self.tid}.json"
        self.lock = self.codex / "thread-writer-locks" / f"{self.tid}.lock"
        for path in (self.record, self.marker, self.lock):
            path.parent.mkdir(parents=True)
        self.agent = dict(id=self.aid, provider="codex", lastStatus="idle",
                          persistence=dict(provider="codex", sessionId=self.tid))
        self.identity = dict(pid=1234, agentId=self.aid, threadId=self.tid)
        self.record.write_text(json.dumps(self.agent), encoding="utf-8-sig")
        self.marker.write_text(json.dumps(dict(self.identity, busy=False)), encoding="utf8")
        self.lock.touch()

    def call(self, action="release"):
        return release.run(self.home, self.codex, self.aid, action)

    @unittest.skipUnless(os.name == "nt", "Windows Restart Manager")
    def test_queries_open_handles_and_preserves_empty_lock_file(self):
        self.assertEqual(release.holders(self.lock), [])
        script = "import sys; f=open(sys.argv[1],'rb'); print('ready',flush=True);sys.stdin.read(1)"
        with subprocess.Popen([sys.executable, "-B", "-c", script, str(self.lock)],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
            self.assertEqual(child.stdout.readline().strip(), b"ready")
            self.assertEqual(release.holders(self.lock), [child.pid])
        self.assertEqual(release.holders(self.lock), [])
        self.assertEqual(self.lock.read_bytes(), b"")
        self.assertFalse(release.process_owner(os.getpid()))

    @patch.object(release, "holders", side_effect=AssertionError)
    def test_only_unique_bound_main_codex_agent_is_inspected(self, _):
        for change in (dict(id="other"), dict(provider="agy"), dict(archivedAt="now"),
                       dict(parentAgentId="parent"), dict(labels={"paseo.parent-agent-id": "parent"}),
                       dict(background=True), dict(internal=True), dict(persistence=None),
                       dict(persistence={"provider": "other", "sessionId": self.tid}),
                       dict(persistence={"sessionId": "../other"})):
            self.record.write_text(json.dumps(dict(self.agent, **change)), encoding="utf8")
            self.assertEqual(self.call()["status"], "unavailable")
        self.record.write_text(json.dumps(self.agent), encoding="utf8")
        duplicate = self.record.parents[1] / "second" / self.record.name
        duplicate.parent.mkdir()
        duplicate.write_bytes(self.record.read_bytes())
        self.assertEqual(self.call()["status"], "unavailable")
        self.aid = "*"
        self.assertEqual(self.call()["status"], "unavailable")

    @patch.object(release, "ask_launcher", side_effect=AssertionError)
    @patch.object(release, "process_owner")
    @patch.object(release, "holders")
    def test_unlocked_native_unknown_or_ambiguous_never_signal(self, holders, owner, _):
        holders.return_value = []
        self.assertEqual(self.call("check"), dict(owner="none", status="unavailable"))
        self.assertEqual(self.call()["owner"], "none")
        holders.return_value = [1234, 1235]
        self.assertEqual(self.call()["owner"], "unknown")
        owner.assert_not_called()
        holders.return_value = [1234]
        for source in ("codex", ""):
            owner.return_value = source
            result = self.call()
            self.assertEqual(result["owner"], source or "unknown")
            self.assertEqual(result["status"], "unavailable")
        holders.side_effect = OSError("private failure")
        self.assertNotIn("private", str(self.call()))

    @patch.object(release, "ask_launcher", side_effect=AssertionError)
    @patch.object(release, "process_owner", return_value="paseo")
    @patch.object(release, "holders", return_value=[1234])
    def test_stale_missing_busy_and_legacy_markers_never_signal(self, holders, owner, _):
        self.assertEqual(self.call("check"), dict(owner="paseo", status="ready"))
        holders.assert_called_once_with(self.lock)
        owner.assert_called_once_with(1234)
        for change in (dict(lastStatus="running"), dict(lastStatus="closed"), dict(activeTurn={"id": "t"}),
                       dict(nextTurnPending=True), dict(backgroundWork={"count": 1}),
                       dict(pendingPermissions=[{}]), dict(waitingOn=1), dict(localWaitingOn=1)):
            self.record.write_text(json.dumps(dict(self.agent, **change)), encoding="utf8")
            self.assertEqual(self.call()["status"], "busy")
        self.record.write_text(json.dumps(self.agent), encoding="utf8")
        for change in (dict(pid=1235), dict(agentId="other"), dict(threadId="other"),
                       dict(busy=True), dict(busy=None)):
            state = {**self.identity, "busy": False, **change}
            self.marker.write_text(json.dumps(state), encoding="utf8")
            self.assertIn(self.call()["status"], ("busy", "unavailable"))
        self.marker.unlink()
        result = self.call()
        self.assertEqual((result["owner"], result["status"]), ("paseo", "unavailable"))

    def reply(self, value):
        until = time.monotonic() + 3
        while time.monotonic() < until:
            for request in self.marker.parent.glob(f"{self.tid}.*.request"):
                self.assertRegex(request.name, rf"^{self.tid}\.[0-9a-f]{{32}}\.request$")
                self.assertEqual(json.loads(request.read_text("utf8")), self.identity)
                temp = request.with_suffix(".pending")
                temp.write_text(json.dumps(value), encoding="utf8")
                temp.replace(request.with_suffix(".response"))
                return
            time.sleep(0.01)
        self.fail("No request")

    @patch.object(release, "process_owner", return_value="paseo")
    @patch.object(release, "holders")
    def test_scoped_handshake_rechecks_lock_and_keeps_other_requests(self, holders, _):
        other = self.marker.parent / f"{uuid4()}.{uuid4().hex}.request"
        other.write_bytes(b"unrelated")
        released = dict(owner="none", status="released")
        with ThreadPoolExecutor(max_workers=1) as pool:
            for reply, after, expected in ((released, [], "released"), (released, [5678], "unavailable"),
                                           (dict(owner="paseo", status="busy"), [1234], "busy"),
                                           (dict(owner="unknown", status="unavailable"), [], "unavailable")):
                holders.side_effect = [[1234], after]
                watcher = pool.submit(self.reply, reply)
                result = self.call()
                watcher.result()
                self.assertEqual(result["status"], expected)
                self.assertEqual(set(self.marker.parent.iterdir()), {self.marker, other})
        result = release.ask_launcher(self.marker.parent, self.identity, self.lock, timeout=0)
        self.assertEqual(result["status"], "unavailable")
        self.assertEqual(set(self.marker.parent.iterdir()), {self.marker, other})
        self.assertEqual(other.read_bytes(), b"unrelated")
        self.assertEqual(self.lock.read_bytes(), b"")


if __name__ == "__main__":
    unittest.main()
