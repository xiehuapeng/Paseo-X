import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

import agy_placement as placement
from agy_reader import _fields


class PlacementTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.cwd = self.home / "业务 A" / "短剧"
        self.cwd.mkdir(parents=True)
        self.registry = self.home / ".gemini/config/projects"
        self.registry.mkdir(parents=True)
        self.target = self.register(self.cwd)
        self.session = str(uuid4())
        self.row = dict(id=self.session, cwd=str(self.cwd), project="剧集", agy_target=self.target,
                        agy_modified="ts", ready=True)
        self.backup = self.home / "backup"

    def register(self, folder, git=True):
        key = str(uuid4())
        entry = dict(folderUri=folder.as_uri())
        if git:
            entry = dict(gitFolder=entry)
        doc = dict(id=key, name="剧集", projectResources=dict(resources=[entry]))
        (self.registry / (key+".json")).write_text(json.dumps(doc), encoding="utf8")
        return key

    def test_exact_root_not_basename(self):
        self.register(self.home / "业务 B" / "短剧", False)
        self.assertEqual(placement.resolve(self.home, self.cwd), (self.target, "剧集"))
        self.assertIsNone(placement.resolve(self.home, self.cwd / "nested"))

    def test_ambiguous(self):
        self.register(self.cwd, False)
        self.assertIsNone(placement.resolve(self.home, self.cwd))

    def make_data(self, indexed=True):
        folder = self.home / ".gemini/antigravity"
        (folder / "conversations").mkdir(parents=True)
        self.db = sqlite3.connect(folder/"conversation_summaries.db", isolation_level=None)
        self.addCleanup(self.db.close)
        self.db.execute('ATTACH DATABASE ? AS t', (str(folder/"conversations"/(self.session+".db")),))
        self.db.executescript("""
            CREATE TABLE conversation_summaries(conversation_id,project_id,raw_summary,step_count,
                last_modified_time,status,not_fully_idle,killed,parent_conversation_id,nesting_depth,agent_name,battle_id);
            CREATE TABLE conversation_parents(conversation_id);
            CREATE TABLE conversations_fts(conversation_id,chunk_index,archived,project);
            CREATE TABLE t.trajectory_meta(cascade_id,source,trajectory_type);
            CREATE TABLE t.parent_references(parent);
            CREATE TABLE t.steps(idx,body);
            CREATE TABLE t.trajectory_metadata_blob(id,data);
            INSERT INTO t.steps VALUES (0,'question'),(1,'answer');
        """)
        self.meta = b"\x08\x02\x08\x03\x92\x01\x13default-cli-project"
        self.raw = b"\x8a\x01"+bytes([len(self.meta)])+self.meta
        self.db.execute("INSERT INTO conversation_summaries VALUES (?,?,?,2,'ts','CASCADE_RUN_STATUS_IDLE',0,0,'',0,'','')",
                        (self.session, placement.DEFAULT, self.raw))
        self.db.execute("INSERT INTO t.trajectory_meta VALUES (?,17,4)", (self.session,))
        self.db.execute("INSERT INTO t.trajectory_metadata_blob VALUES (1,?)", (self.meta,))
        if indexed:
            self.db.execute("INSERT INTO conversations_fts VALUES (?,-1,0,'CLI Project')", (self.session,))

    def place(self):
        return placement.place(self.home,self.row,self.backup)

    def test_change_once(self):
        self.make_data()
        self.assertEqual(self.place(), "placed")
        self.assertEqual(self.place(), "changed")
        self.assertEqual(self.db.execute("SELECT project FROM conversations_fts").fetchone(), ("剧集",))
        self.assertEqual((self.backup/"summary.pb").read_bytes(), self.raw)
        meta=self.db.execute("SELECT data FROM t.trajectory_metadata_blob").fetchone()[0]
        self.assertEqual(_fields(meta)[18],self.target.encode())
        self.assertEqual(meta[:4],self.meta[:4])
        self.assertEqual(self.db.execute("SELECT body FROM t.steps ORDER BY idx").fetchall(),[("question",),("answer",)])

    def test_missing_fts(self):
        self.make_data(False)
        self.assertEqual(self.place(), "placed")
        self.assertEqual(self.db.execute("SELECT count(*) FROM conversations_fts").fetchone(), (0,))

    def test_restart_rebuild_keeps_siblings_and_child(self):
        self.make_data()
        def entry(key):
            body=b"\x0a\x24"+key.encode()+b"\x12"+bytes([len(self.raw)])+self.raw
            return b"\x0a"+bytes([len(body)])+body
        sibling=entry(str(uuid4()))
        data=sibling+entry(self.session)+sibling
        cache=self.home/".gemini/antigravity/agyhub_summaries_proto.pb"
        cache.write_bytes(data)
        self.assertEqual(self.place(), "placed")
        expected=cache.read_bytes()
        self.assertTrue(expected.startswith(sibling) and expected.endswith(sibling))
        self.assertEqual(expected.count(self.target.encode()),1)
        self.assertEqual(placement.cache_update(expected,self.session,self.target),expected)
        # Simulate an old Hub process reconstructing its index from stale memory.
        cache.write_bytes(data)
        self.db.execute("UPDATE conversation_summaries SET project_id=?,raw_summary=?",
                        (placement.DEFAULT, self.raw))
        self.assertEqual(self.place(), "placed")
        self.assertEqual(cache.read_bytes(),expected)

    def test_preserve_archived_or_child(self):
        self.make_data()
        self.db.execute("UPDATE conversations_fts SET archived=1")
        self.assertEqual(self.place(), "changed")
        self.db.execute("UPDATE conversations_fts SET archived=0")
        self.db.execute("INSERT INTO t.parent_references VALUES ('parent')")
        self.assertEqual(self.place(), "changed")
        self.assertFalse(self.backup.exists())

    def test_new_step_or_active(self):
        self.make_data()
        self.row["ready"]=False
        self.assertEqual(self.place(), "changed")
        self.row["ready"]=True
        self.db.execute("INSERT INTO t.steps VALUES (2,'next question')")
        self.assertEqual(self.place(), "changed")

    def test_mismatched_metadata(self):
        self.make_data()
        self.db.execute("UPDATE t.trajectory_metadata_blob SET data=X'0801'")
        with self.assertRaises(ValueError):
            self.place()
        self.assertEqual(self.db.execute("SELECT raw_summary FROM conversation_summaries").fetchone()[0],self.raw)
