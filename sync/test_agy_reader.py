import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import agy_reader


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
                killed INTEGER, app_data_dir TEXT, raw_summary BLOB);
            CREATE TABLE conversation_parents(conversation_id TEXT, parent_id TEXT);
            CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED,
                chunk_index UNINDEXED, archived UNINDEXED, project, step_count UNINDEXED, user_body,
                user_step_byte_offsets UNINDEXED);
        """)
        self.index.execute("""INSERT INTO conversation_summaries VALUES
            (?, '标题', 4, '2026-12-16 01:02:03.123+00:00', '', 'CASCADE_RUN_STATUS_IDLE',
             '', 'outside-of-project', '', '', 0, '', 0, 0, 'antigravity', X'3A020864')""", (self.session,))
        self.index.execute("INSERT INTO conversations_fts VALUES (?, -1, 0, '', 4, '', '')", (self.session,))
        self.index.execute("INSERT INTO conversations_fts VALUES (?, 0, 0, '', 0, ?, ?)",
                           (self.session, "甲\n乙\n", "[[0,0],[2,4]]"))
        self.trajectory = sqlite3.connect(folder / "conversations" / (self.session + ".db"), isolation_level=None)
        self.addCleanup(self.trajectory.close)
        self.trajectory.executescript("""
            CREATE TABLE trajectory_meta(cascade_id TEXT, source INTEGER, trajectory_type INTEGER);
            CREATE TABLE steps(idx INTEGER, step_type INTEGER, status INTEGER, metadata BLOB);
            INSERT INTO steps VALUES (0,14,5,X'1804'),(1,15,3,NULL),(2,14,3,X'1804'),(3,15,3,NULL);
        """)
        self.trajectory.execute("INSERT INTO trajectory_meta VALUES (?,1,4)", (self.session,))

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

    def _bound_acp(self):
        self.index.execute("DELETE FROM conversations_fts")
        self.trajectory.execute("UPDATE trajectory_meta SET source=17")
        self.trajectory.execute("CREATE TABLE parent_references(parent_id TEXT)")
        self.trajectory.execute("ALTER TABLE steps ADD COLUMN step_payload BLOB")
        for i, text in [(0, "甲"), (2, "乙")]:
            data = text.encode()
            prompt = b"\x12\x03" + data + b"\x1a\x05\x0a\x03" + data
            self.trajectory.execute("UPDATE steps SET step_payload=? WHERE idx=?",
                                    (b"\x9a\x01\x0c" + prompt, i))

    def test_acp_without_fts_only_when_already_bound(self):
        self._bound_acp()
        self.assertEqual(agy_reader.scan(set(), 0), [])
        row, = agy_reader.scan({self.session}, 101)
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
