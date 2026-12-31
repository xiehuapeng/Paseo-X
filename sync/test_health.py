import json
from pathlib import Path
from subprocess import CompletedProcess
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import sync


class WorkerHealth(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.project = root / "Reports"
        self.project.mkdir()
        self.enterContext(patch.multiple(sync, HERE=root, HOME=root, READERS={}))
        self.live = self.enterContext(patch.object(sync, "live", return_value={}))
        self.state = root / "state.json"
        self.backup = root / "state.last-good.json"
        self.status = root / "status.json"
        self.legacy = dict(since=42, bound=["codex:a"], retry={"codex:b":123},
                           placements={"a":{"result":"placed"}}, agyPlacements={"c":"project"})
        self.state.write_text(json.dumps(self.legacy), "utf8")

    def test_legacy_state_and_zeroed_files(self):
        sync.sync_once(99, True)
        self.assertEqual(self.state.read_bytes(), self.backup.read_bytes())
        self.state.write_bytes(bytes(self.state.stat().st_size))
        self.status.write_bytes(bytes(self.status.stat().st_size))
        result = sync.sync_once(99, True)
        self.assertTrue(result["watch"])
        self.assertIsNotNone(result["recoveredAt"])
        self.assertEqual(sync.read_json("state.json"), dict(self.legacy, cycles=2, imported=0, refreshed=0))
        self.assertEqual(sync.read_json("status.json"), result)
        self.assertEqual(sync.sync_once(None, True)["recoveredAt"], result["recoveredAt"])

    def test_no_backup_no_reset_and_repair_while_running(self):
        self.state.write_bytes(b"{}")
        report = sync.sync_once(99, True)
        self.assertEqual(report["healthErrors"], {"state":"InvalidState"})
        self.assertIsNone(report["lastSuccess"])
        self.assertEqual(self.state.read_bytes(), b"{}")
        self.assertFalse(self.backup.exists())
        self.live.assert_not_called()
        self.backup.write_text(json.dumps(self.legacy), "utf8")
        recovered = sync.sync_once(99, True)
        self.assertEqual(recovered["consecutiveFailures"], 0)
        self.assertEqual(sync.read_json("state.json")["since"], 42)

    def test_dry_run_and_missing_primary(self):
        self.state.rename(self.backup)
        self.assertEqual(sync.load_state(99, False), (self.legacy, True))
        self.assertFalse(self.state.exists())
        self.assertFalse(self.status.exists())
        result = sync.sync_once(99, False)
        self.assertFalse(result["watch"])
        self.assertEqual(sync.read_json("state.json")["bound"], self.legacy["bound"])

    def test_new_install_and_host_recovery(self):
        self.state.unlink()
        self.live.side_effect = [RuntimeError(), RuntimeError(), {}]
        self.assertEqual(sync.sync_once(24, True)["healthErrors"], {"host":"RuntimeError"})
        self.assertEqual(sync.sync_once(99, True)["consecutiveFailures"], 2)
        result = sync.sync_once(99, True)
        self.assertEqual(result["lastSuccess"], result["finished"])
        self.assertEqual(result["consecutiveFailures"], 0)
        self.assertEqual(sync.read_json("state.last-good.json")["since"], 24)
        self.live.side_effect = RuntimeError()
        with self.assertRaises(RuntimeError):
            sync.sync_once(None, False)
        self.assertEqual(sync.read_json("status.json")["lastSuccess"], result["finished"])

    def test_flush_failure_does_not_replace_valid_state(self):
        sync.load_state(None, True)
        with patch.object(sync.os, "fsync", side_effect=OSError()):
            with self.assertRaises(OSError):
                sync.save_state(dict(self.legacy, cycles=1))
        self.assertEqual(sync.read_json("state.json"), self.legacy)
        self.assertEqual(sync.read_json("state.last-good.json"), self.legacy)
        self.assertEqual(sync.sync_once(None, True)["errors"], {})

    def test_single_thread_does_not_mark_worker_failed(self):
        report = dict(finished=1, errors={"codex:sample":"RuntimeError"}, items={"codex:x":"review"})
        sync.record_status(report, True, None)
        self.assertEqual(report["healthErrors"], {})
        self.assertEqual(report["lastSuccess"], 1)
        error = dict(finished=2, errors={"codex":"RuntimeError"})
        sync.record_status(error, True, None)
        self.assertEqual(error["healthErrors"], error["errors"])
        self.assertEqual(error["lastSuccess"], 1)

    def test_idle_wake_and_new_request_during_a_failed_cycle(self):
        first = int(time.time()*1000)-1000
        sleeps, receipts = [], []
        def idle(seconds):
            sleeps.append(seconds)
            if len(sleeps)==1:
                self.assertIsNone(sync.read_json("status.json")["manualSync"])
                sync.write_json("sync-now.json",{"id":first})
            else:
                raise KeyboardInterrupt
        def snapshot():
            if self.live.call_count>1:
                receipts.append(sync.read_json("status.json")["manualSync"])
            if self.live.call_count==2:
                sync.write_json("sync-now.json",{"id":first+1})
                raise RuntimeError()
            return {}
        self.live.side_effect = snapshot
        with patch.object(sync.time,"sleep",side_effect=idle), self.assertRaises(KeyboardInterrupt):
            sync.watch_worker(None)
        self.assertEqual(self.live.call_count,3)
        self.assertEqual(receipts,[None,{"id":first,"ok":False}])
        self.assertLessEqual(max(sleeps),1)
        receipt = {"id":first+1,"ok":True}
        self.assertEqual(sync.read_json("status.json")["manualSync"],receipt)
        self.assertEqual(sync.read_json("sync-now.json"),{"id":first+1})
        self.live.side_effect = None
        self.assertEqual(sync.sync_once(None,True)["manualSync"],receipt)
        self.assertIsNone(sync.wait_for_sync(receipt,time.monotonic()))

    def test_stale_or_invalid_request_cannot_trigger_a_cycle(self):
        now = int(time.time()*1000)
        for signal in (False,{},{"id":True},{"id":"now"},{"id":now-121000}):
            sync.write_json("sync-now.json",signal)
            self.assertIsNone(sync.wait_for_sync(None,time.monotonic()))

    def completed_row(self):
        self.enterContext(patch.object(sync.codex_reader,"HOME",sync.HOME))
        now = time.time()
        return dict(id="new",provider="codex",created=now,updated=now,ready=True,completed=True,
                    title="Session report",users=["Summarize the week"],project="Work",cwd=str(self.project),
                    finals=[(1,"final","summary")])

    def test_manual_import_is_verified_in_the_same_report(self):
        row = self.completed_row()
        agent = dict(id="a",title=row["title"],labels={"nativeProject":"Work","nativeSync":"matched"})
        sync.READERS["codex"] = SimpleNamespace(scan=lambda *_:[row])
        self.assertFalse(sync.stable(dict(row,provider="dsh"),time.time(),True))
        self.assertEqual(sync.sync_once(None,True)["items"]["codex:new"],"settling")
        empty = sync.inventory()
        self.enterContext(patch.object(sync,"inventory",side_effect=[empty,empty,({"codex":{"new":agent}},set())]))
        cli = self.enterContext(patch.object(sync,"cli"))
        verify = self.enterContext(patch.object(sync,"verify",return_value=True))
        result = sync.sync_once(None,True,int(time.time()*1000))
        cli.assert_called_once()
        verify.assert_called_once_with("a",row,None)
        self.assertEqual(result["codexChecks"],{"a":"matched"})
        self.assertEqual(result["items"]["codex:new"],"imported")

    def test_manual_import_rechecks_writer(self):
        row = self.completed_row()
        lock = sync.HOME/"thread-writer-locks/new.lock"
        lock.parent.mkdir()
        def scan(*args):
            lock.touch()
            return [row]
        sync.READERS["codex"] = SimpleNamespace(scan=scan)
        with patch.object(sync,"cli",side_effect=AssertionError("unexpected import")):
            self.assertEqual(sync.process(row,None,{},self.legacy,True,immediate=True),"changed")

    def test_only_a_closed_single_codex_segment_is_eligible_for_increment(self):
        row = dict(id="new", provider="codex", updated=51, ready=True, users=["one","two"])
        previous = dict(provider="dsh",sessionId="old")
        agent = dict(id="a",lastStatus="closed",previousSessions=[previous])
        live = {"a":{"status":"closed"}}
        def state():
            return sync.process(row,agent,live,{},False)
        with patch.object(sync,"conversation",return_value=(["one"],False)):
            self.assertEqual(state(),"pending")
            agent["lastStatus"]="idle"
            self.assertEqual(state(),"review")
            agent["lastStatus"]="closed"
            agent["previousSessions"].append(dict(provider="codex",sessionId="new"))
            self.assertEqual(state(),"review")
            agent["previousSessions"]=[previous]
            row["provider"]="agydesktop"
            self.assertEqual(state(),"review")
        row["provider"]="codex"
        with patch.object(sync,"conversation",return_value=(["different"],False)):
            self.assertEqual(state(),"review")

    def test_active_writer_waits_without_reimporting(self):
        row = dict(id="sample", provider="codex", created=50, updated=51, ready=True,
                   title="Session report", users=["Summarize the week"], project="Work", cwd=str(self.project))
        sync.READERS["codex"] = SimpleNamespace(scan=lambda *_: [row])
        denied = CompletedProcess([], 1, b"", b"thread private already has an active writer")
        with patch.object(sync.subprocess, "run", return_value=denied) as run:
            before = sync.time.time()
            for _ in range(2):
                report = sync.sync_once(None, True)
                self.assertEqual(report["counts"]["codex"]["busy"], 1)
                self.assertEqual(report["writerBusy"], 1)
                self.assertEqual(report["errors"], {})
            run.assert_called_once()
        self.assertNotIn("private", self.status.read_text("utf8"))
        config = sync.read_json("state.json")
        self.assertGreaterEqual(config["retry"]["codex:sample"], before + 300)
        config["retry"]["codex:sample"] = 0
        sync.save_state(config)
        with patch.object(sync.subprocess, "run", return_value=CompletedProcess([], 1, b"", b"other")):
            report = sync.sync_once(None, True)
        self.assertEqual(report["writerBusy"], 0)
        self.assertEqual(report["errors"], {"codex:sample":"RuntimeError"})

    def test_bound_codex_never_reloads_an_idle_or_rebound_session(self):
        row = dict(id="new", provider="codex", updated=51, ready=True, users=["one", "two"])
        agent = dict(id="a", lastStatus="idle", provider="codex", persistence={"sessionId":"new"})
        current = {"a":{"status":"idle"}}
        self.live.return_value = current
        sync.READERS["codex"] = SimpleNamespace(scan=lambda *_: [row])
        self.enterContext(patch.object(sync,"inventory",return_value=({"codex":{"new":agent}},set())))
        self.enterContext(patch.object(sync,"conversation",return_value=(["one"],False)))
        self.enterContext(patch.object(sync,"cli",side_effect=AssertionError("Unexpected CLI action")))
        self.enterContext(patch.object(sync,"label",return_value=True))
        self.enterContext(patch.object(sync,"verify",return_value=True))
        append = self.enterContext(patch.object(sync,"codex_increment",return_value="appended"))
        marker = sync.HOME/"paseo-x/idle/new.json"
        marker.parent.mkdir(parents=True)
        def park(**changes):
            info = dict(agentId="a",threadId="new",wrapperPid=123,parked=True,pid=0)
            marker.write_text(json.dumps({**info,**changes}),"utf8")
        config = dict(since=0,retry={})
        def run():
            return sync.process(row,agent,current,config,True)

        self.assertEqual(run(),"busy")
        marker.write_text("","utf8")
        self.assertEqual(run(),"busy")
        for change in (dict(parked=False),dict(pid=1),dict(agentId="b"),dict(threadId="old"),
                       dict(wrapperPid=None),dict(wrapperPid=0)):
            park(**change)
            self.assertEqual(run(),"busy")
        park()
        for change in (dict(status="running"),dict(status="closed"),dict(localWaitingOn=1),
                       dict(pendingPermissions=[{}]),dict(backgroundWork={"count":1})):
            with patch.dict(current["a"],change):
                self.assertEqual(run(),"busy")
        with patch.object(sync,"live",side_effect=lambda: (park(wrapperPid=456),current)[1]):
            self.assertEqual(run(),"changed")
        park()
        agent["previousSessions"]=[dict(provider="codex",sessionId="new")]
        self.assertEqual(run(),"review")
        append.assert_not_called()
        agent["previousSessions"]=[dict(provider="dsh",sessionId="other")]
        self.assertEqual(run(),"refreshed")
        append.assert_called_once_with(agent,row,wrapper_pid=123)
        append.return_value = "changed"
        self.assertEqual(run(),"changed")
        self.assertEqual(config["retry"],{})
        marker.unlink()
        agent["lastStatus"] = current["a"]["status"] = "closed"
        append.return_value = "appended"
        self.assertEqual(run(),"refreshed")
        append.assert_called_with(agent,row,wrapper_pid=0)


if __name__ == "__main__":
    unittest.main()
