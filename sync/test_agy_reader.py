import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import agy_reader
import sync


class AntigravityReaderTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        home = patch.object(agy_reader.Path, "home", return_value=self.home)
        home.start()
        self.addCleanup(home.stop)
        self.session = str(uuid4())
        folder = self.home / ".gemini" / "antigravity"
        (folder / "conversations").mkdir(parents=True)
        self.index = sqlite3.connect(folder / "conversation_summaries.db", isolation_level=None)
        self.addCleanup(self.index.close)
        self.index.executescript("""
            CREATE TABLE conversation_summaries(
                conversation_id TEXT, title TEXT, step_count INTEGER, last_modified_time TEXT,
                workspace_uris TEXT, status TEXT, source TEXT, project_id TEXT, agent_name TEXT,
                parent_conversation_id TEXT, nesting_depth INTEGER, battle_id TEXT, not_fully_idle INTEGER,
                killed INTEGER, app_data_dir TEXT, raw_summary BLOB, last_user_input_time TEXT);
            CREATE TABLE conversation_parents(conversation_id TEXT, parent_id TEXT);
            CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED,
                chunk_index UNINDEXED, archived UNINDEXED, project, step_count UNINDEXED, user_body,
                user_step_byte_offsets UNINDEXED);
        """)
        self.index.execute("""INSERT INTO conversation_summaries VALUES
            (?, '标题', 4, '2026-12-16 01:02:03.123+00:00', '', 'CASCADE_RUN_STATUS_IDLE',
             '', 'outside-of-project', '', '', 0, '', 0, 0, 'antigravity', X'3A020864',
             '2026-12-16 09:01:02.456789+08:00')""", (self.session,))
        self.index.execute("INSERT INTO conversations_fts VALUES (?, -1, 0, '', 4, '', '')", (self.session,))
        self.index.execute("INSERT INTO conversations_fts VALUES (?, 0, 0, '', 0, ?, ?)",
                           (self.session, "甲\n乙\n", "[[0,0],[2,4]]"))
        self.trajectory = sqlite3.connect(folder / "conversations" / (self.session + ".db"), isolation_level=None)
        self.addCleanup(self.trajectory.close)
        self.trajectory.executescript("""
            CREATE TABLE trajectory_meta(cascade_id TEXT, source INTEGER, trajectory_type INTEGER);
            CREATE TABLE steps(idx INTEGER, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
            INSERT INTO steps(idx,step_type,status,metadata) VALUES
                (0,14,5,X'1804'),(1,15,3,NULL),(2,14,3,X'1804'),(3,15,3,NULL);
        """)
        self.trajectory.execute("INSERT INTO trajectory_meta VALUES (?,1,4)", (self.session,))
        for i, text in [(0, "甲"), (2, "乙")]:
            data = text.encode()
            prompt = b"\x12\x03" + data + b"\x1a\x05\x0a\x03" + data
            self.trajectory.execute("UPDATE steps SET step_payload=? WHERE idx=?",
                                    (b"\x9a\x01\x0c" + prompt, i))

    def _answer(self, text, copy):
        first, second = text.encode(), copy.encode()
        body = bytes([10, len(first)]) + first + bytes([66, len(second)]) + second
        self.trajectory.execute("UPDATE steps SET step_payload=? WHERE idx=3",
                                (b"\xa2\x01" + bytes([len(body)]) + body,))

    def test_final_and_native_utc_activity(self):
        self._answer(" 终答\n", " 终答\n")
        row, = agy_reader.scan({self.session}, 0)
        self.assertEqual(row["agy_final"], "终答")
        self.assertEqual(row["agy_activity"], {
            "lastUserMessageAt": "2026-12-16T01:01:02.456Z",
            "lastActivityAt": "2026-12-16T01:02:03.123Z",
        })
        self._answer("更新", "更新")
        latest, = agy_reader.scan({self.session}, 0)
        self.assertEqual(latest["users"], row["users"])
        self.assertEqual(latest["agy_final"], "更新")

    def test_final_requires_two_matching_copies_and_finished_answer_step(self):
        for text, copy in [("甲", "乙"), (" ", " ")]:
            with self.subTest(text=text):
                self._answer(text, copy)
                self.assertIsNone(agy_reader.scan({self.session}, 0)[0]["agy_final"])
        self.trajectory.execute("UPDATE steps SET step_payload=X'A201030A0141' WHERE idx=3")
        self.assertIsNone(agy_reader.scan({self.session}, 0)[0]["agy_final"])
        self._answer("终答", "终答")
        self.index.execute("UPDATE conversation_summaries SET not_fully_idle=1")
        self.assertIsNone(agy_reader.scan({self.session}, 0)[0]["agy_final"])
        self.index.execute("UPDATE conversation_summaries SET not_fully_idle=0")
        self.trajectory.execute("UPDATE steps SET step_type=17 WHERE idx=3")
        self.assertIsNone(agy_reader.scan({self.session}, 0)[0]["agy_final"])

    def test_cutoff_known_and_utf8(self):
        self.assertFalse(agy_reader.scan(set(), 101))
        item, = agy_reader.scan({self.session}, 101)
        self.assertEqual(item["users"], ["甲", "乙"])
        self.assertEqual(item["project"], "Conversations")
        self.assertEqual(item["created"], 100)
        self.assertTrue(item["ready"])
        self.assertEqual(agy_reader.scan(set(), 100), [item])

    def test_named_project(self):
        workspace = self.home / "项目 路径"
        workspace.mkdir()
        self.index.execute("UPDATE conversation_summaries SET project_id='abc', workspace_uris=?",
                           (json.dumps([workspace.as_uri()]),))
        self.index.execute("UPDATE conversations_fts SET project='展示名' WHERE chunk_index=-1")
        item, = agy_reader.scan(set(), 0)
        self.assertEqual(item["project"], "展示名")
        self.assertEqual(Path(item["cwd"]), workspace)

    def test_archive_cli_child_and_no_human(self):
        baseline = sqlite3.connect(":memory:")
        self.addCleanup(baseline.close)
        self.index.backup(baseline)
        for change in (
            "UPDATE conversations_fts SET archived=1 WHERE chunk_index=-1",
            "UPDATE conversation_summaries SET parent_conversation_id='root'",
            "UPDATE conversation_summaries SET nesting_depth=1",
            "UPDATE conversation_summaries SET source='CORTEX_TRAJECTORY_SOURCE_CLI'",
            "UPDATE conversation_summaries SET app_data_dir='antigravity-cli'",
            "UPDATE conversation_summaries SET killed=1",
            "UPDATE conversation_summaries SET title=''",
        ):
            with self.subTest(change=change):
                baseline.backup(self.index)
                self.index.execute(change)
                self.assertFalse(agy_reader.scan(set(), 0))
        baseline.backup(self.index)
        self.trajectory.execute("UPDATE steps SET metadata=X'1801' WHERE step_type=14")
        self.assertFalse(agy_reader.scan(set(), 0))

    def test_archive_flags_follow_bound_main_header_only(self):
        self.index.execute("UPDATE conversations_fts SET archived=1 WHERE chunk_index=-1")
        flags = {}
        self.assertFalse(agy_reader.scan(set(), 0, archive_flags=flags))
        self.assertEqual(flags, {})
        self.assertFalse(agy_reader.scan({self.session}, 101, archive_flags=flags))
        self.assertEqual(flags, {self.session: True})
        self.index.execute("UPDATE conversations_fts SET archived=0 WHERE chunk_index=-1")
        flags = {}
        self.assertTrue(agy_reader.scan({self.session}, 101, archive_flags=flags))
        self.assertEqual(flags, {self.session: False})
        self.index.execute("INSERT INTO conversation_parents VALUES (?, 'root')", (self.session,))
        flags = {}
        self.assertFalse(agy_reader.scan({self.session}, 0, archive_flags=flags))
        self.assertEqual(flags, {})

    def test_archive_cycle_recovery_and_verified_reply(self):
        home = self.home / ".paseo"
        folder = home / "agents"
        folder.mkdir(parents=True)
        provider = "agydesktop"
        agent = dict(id="a", provider=provider, title="会话",
                     labels=dict(nativeProject="Conversations",nativeSync="matched"),
                     persistence=dict(sessionId=sync.handoff.import_id(provider,self.session)))
        (folder / "a.json").write_text(json.dumps(agent))
        self.enterContext(patch.multiple(sync, HOME=home, HERE=home, READERS={provider:agy_reader}))
        self.enterContext(patch.object(sync,"live",return_value={"a":{"status":"closed"}}))
        cli = self.enterContext(patch.object(sync,"cli"))
        conn = sqlite3.connect(home/"paseo.db",isolation_level=None)
        self.addCleanup(conn.close)
        conn.executescript("""
            CREATE TABLE timeline_scopes(id,agent_id,subagent_id,epoch,next_seq);
            INSERT INTO timeline_scopes VALUES(1,'a',NULL,'first',5);
            CREATE TABLE timeline_rows(scope_id,seq_start,item_type,row,retired_by);
            CREATE TABLE timeline_text(scope_id,seq_start,seq,text_json);
            CREATE TABLE agent_message_queue_items(recipient_id);
        """)
        for i,(kind,text) in enumerate([("user","甲"),("assistant","旧"),("user","乙"),("assistant","终")],1):
            item = dict(type=kind+"_message",text=text)
            conn.execute("INSERT INTO timeline_rows VALUES(1,?,?,?,NULL)",(i,item["type"],json.dumps(dict(item=item))))
        conn.execute("INSERT INTO timeline_text VALUES(1,4,5,?)",(json.dumps("答"),))
        self._answer("终答","终答")
        state = dict(since=110,bound=[],retry={})
        def run():
            result = sync.cycle(state,True)
            self.assertEqual(result["errors"],{})
            return result
        self.index.execute("UPDATE conversations_fts SET archived=1 WHERE chunk_index=-1")
        self.assertEqual(run()["counts"][provider],{"notIndexed":0,"archived":1})
        original = state["agyArchives"]["a"]
        self.assertEqual(original["threadId"],self.session)
        self.index.execute("UPDATE conversations_fts SET chunk_index=-2 WHERE chunk_index=-1")
        run()
        self.assertEqual(state["agyArchives"],{"a":original})
        self.index.execute("UPDATE conversations_fts SET chunk_index=-1,archived=0 WHERE chunk_index=-2")
        shelf=home/"sidebar-state-v2.json"
        shelf.write_text(json.dumps([dict(kind="agent",id="a",bucket="trash")]))
        self.assertEqual(run()["counts"][provider]["shelved"],1)
        self.assertEqual(state["agyArchives"],{})
        shelf.unlink()
        result=run()
        self.assertEqual(result["codexChecks"],{"a":"matched"})
        self.assertEqual(result["codexActivity"]["a"]["seq"],4)
        cli.assert_not_called()
        self._answer("改过的终答","改过的终答")
        self.assertEqual(run()["codexChecks"],{"a":"review"})
        conn.execute("DELETE FROM timeline_rows WHERE seq_start=4")
        self.assertEqual(run()["codexChecks"],{"a":"review"})
        self.assertTrue(all(call.args[:2]==("agent","update") for call in cli.call_args_list))

    def test_archive_not_carried_to_another_binding(self):
        saved={"a":dict(threadId=self.session,name="原会话",at="2026-12-16")}
        self.assertFalse(sync.agy_archives({"new":dict(id="a")},set(),{},saved))
        self.assertFalse(sync.agy_archives({self.session:dict(id="a")},{("agydesktop",self.session)},
                                           {self.session:True},saved))

    def _bound_acp(self):
        self.index.execute("DELETE FROM conversations_fts")
        self.trajectory.execute("UPDATE trajectory_meta SET source=17")
        self.trajectory.execute("CREATE TABLE parent_references(parent_id TEXT)")

    def test_acp_without_fts_only_when_already_bound(self):
        self._bound_acp()
        self.assertEqual(agy_reader.scan(set(), 0), [])
        flags = {}
        row, = agy_reader.scan({self.session}, 101, archive_flags=flags)
        self.assertEqual(flags, {})
        self.assertEqual(row["users"], ["甲", "乙"])
        self.assertTrue(row["ready"])
        self.index.execute("UPDATE conversation_summaries SET step_count=5")
        self.assertFalse(agy_reader.scan({self.session}, 0)[0]["ready"])
        self.trajectory.execute("INSERT INTO parent_references VALUES ('root')")
        self.assertEqual(agy_reader.scan({self.session}, 0), [])

    def test_acp_no_bypass_for_archive_or_incomplete_index(self):
        self._bound_acp()
        self.index.execute("INSERT INTO conversations_fts VALUES (?, -1, 1, '', 4, '', '')", (self.session,))
        self.assertEqual(agy_reader.scan({self.session}, 0), [])
        self.index.execute("UPDATE conversations_fts SET archived=0")
        self.assertEqual(agy_reader.scan({self.session}, 0), [])
        self.index.execute("UPDATE conversations_fts SET chunk_index=0")
        self.assertEqual(agy_reader.scan({self.session}, 0), [])

    def test_bound_stale_index_must_be_exact_prefix(self):
        self._bound_acp()
        self.index.execute("INSERT INTO conversations_fts VALUES (?, -1, 0, '', 2, '', '')", (self.session,))
        self.index.execute("INSERT INTO conversations_fts VALUES (?, 0, 0, '', 0, '甲', '[[0,0]]')", (self.session,))
        self.assertFalse(agy_reader.scan(set(), 0))
        row, = agy_reader.scan({self.session}, 0)
        self.assertTrue(row["ready"])
        self.assertEqual(row["users"], ["甲", "乙"])
        self.index.execute("UPDATE conversations_fts SET user_body='错' WHERE chunk_index=0")
        self.assertFalse(agy_reader.scan({self.session}, 0))

    def test_stale_desktop_index_requires_binding_and_exact_prefix(self):
        self.index.execute("UPDATE conversations_fts SET step_count=2 WHERE chunk_index=-1")
        self.index.execute("UPDATE conversations_fts SET user_body='甲', user_step_byte_offsets='[[0,0]]' WHERE chunk_index=0")
        self.assertFalse(agy_reader.scan(set(), 0))
        row, = agy_reader.scan({self.session}, 0)
        self.assertTrue(row["ready"])
        self.assertEqual(row["users"], ["甲", "乙"])
        self.index.execute("UPDATE conversations_fts SET user_body='错' WHERE chunk_index=0")
        self.assertFalse(agy_reader.scan({self.session}, 0))

    def test_acp_mismatching_text_or_nonhuman_fails_closed(self):
        self._bound_acp()
        self.trajectory.execute("UPDATE steps SET metadata=X'1801' WHERE idx=2")
        self.assertEqual(agy_reader.scan({self.session}, 0), [])
        self.trajectory.execute("UPDATE steps SET metadata=X'1804',step_payload=X'9A01081201411A030A0142' WHERE idx=2")
        self.assertEqual(agy_reader.scan({self.session}, 0), [])

    def test_incomplete_never_ready(self):
        self.index.execute("UPDATE conversation_summaries SET not_fully_idle=1")
        self.assertFalse(agy_reader.scan(set(), 0)[0]["ready"])
        self.index.execute("UPDATE conversation_summaries SET not_fully_idle=0")
        self.trajectory.execute("UPDATE steps SET status=1 WHERE idx=3")
        self.assertFalse(agy_reader.scan(set(), 0)[0]["ready"])
        self.index.execute("DELETE FROM conversations_fts WHERE chunk_index=0")
        self.assertFalse(agy_reader.scan(set(), 0))


if __name__ == "__main__":
    unittest.main()
