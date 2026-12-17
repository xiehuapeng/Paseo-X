import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from contextlib import closing
import sync


class Legacy(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(setattr, sync, 'HOME', sync.HOME)
        self.addCleanup(setattr, sync, 'HERE', sync.HERE)
        sync.HOME = Path(tmp.name)
        sync.HERE = sync.HOME/'sync'
        self.person = {"id":"a"}
        self.row = {"id":"s","provider":"dsh","users":["first","second"]}
        self.file = sync.HOME/'paseo.db'
        with closing(sqlite3.connect(self.file)) as db:
            db.executescript("""
              CREATE TABLE timeline_rows(scope_id,seq_start,row,item_type,retired_by);
              CREATE TABLE timeline_scopes(id,agent_id,subagent_id,rewind,provider_switch,active_segment_start_seq);
              INSERT INTO timeline_scopes VALUES(1,'a',NULL,NULL,NULL,0);
            """)
            db.execute("INSERT INTO timeline_rows VALUES(1,1,?,'user_message',NULL)",
                       (json.dumps({"item":{"type":"user_message","text":"first"},"provider":"dsh"}),))
            db.commit()

    def record(self):
        with closing(sqlite3.connect(self.file)) as db:
            return json.loads(db.execute("SELECT row FROM timeline_rows").fetchone()[0])

    def test_add_id_once(self):
        prev=self.record()
        for _ in range(2):
            self.assertTrue(sync.align_acp(self.person,self.row,["first"]))
        new=self.record()
        self.assertEqual(new.pop("providerMessageId"),"native:s:0")
        self.assertEqual(prev,new)
        self.assertEqual(len(list(sync.HOME.rglob("metadata-a.json"))),1)

    def test_no_change_if_mismatch(self):
        before=self.record()
        for row, history in [(self.row,["second"]),(dict(self.row,provider="agydesktop"),["first"]),
                             (dict(self.row,users=["changed","second"]),["first"])]:
            self.assertFalse(sync.align_acp(self.person,row,history))
        self.assertEqual(before,self.record())

    def test_no_change_if_unacknowledged(self):
        with closing(sqlite3.connect(self.file)) as db:
            db.execute("UPDATE timeline_rows SET row=json_set(row,'$.item.clientMessageId','client')")
            db.commit()
        self.assertFalse(sync.align_acp(self.person,self.row,["first"]))
        self.assertNotIn("providerMessageId",self.record())

if __name__=="__main__":
    unittest.main()
