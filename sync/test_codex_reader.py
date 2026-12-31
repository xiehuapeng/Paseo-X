import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import codex_reader
import sync


class CodexReader(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.addCleanup(setattr, codex_reader, "HOME", codex_reader.HOME)
        codex_reader.HOME = self.root
        self.path = self.root / "sample.jsonl"
        self.path.write_bytes(b"{}\n")
        self.settings = {
            "local-projects": {"p": {"name": "Native", "rootPaths": [str(self.root)]}},
            "thread-project-assignments": {"s": {"projectId": "p", "projectKind": "local"}},
            "client-thread-bindings-v1": {"client-new-thread:a": "s"},
        }
        self.update(".codex-global-state.sqlite", "CREATE TABLE settings (key PRIMARY KEY,value)")
        self.save_settings()
        self.update("state_5.sqlite", """
            CREATE TABLE threads (id,thread_source,rollout_path,cwd,name,title,
                created_at_ms,created_at,updated_at_ms,updated_at,archived,archived_at,
                source,originator,attached_thread_parent_id,agent_path,agent_role,agent_nickname);
            CREATE TABLE thread_spawn_edges (child_thread_id);
        """)
        self.update("state_5.sqlite", """
            INSERT INTO threads VALUES ('s','user',?,?,'Title','Ignored',
                1000500,1000,2000000,2000,0,NULL,'vscode','Codex Desktop',NULL,NULL,NULL,NULL)
        """, (str(self.path), str(self.root)))
        self.update("queue_1.sqlite", "CREATE TABLE queued_items (thread_id)")
        self.update("thread_history_1.sqlite", """
            CREATE TABLE thread_items (thread_id,item_type,item_json,rollout_ordinal,turn_id,item_id,created_at_ms);
            CREATE TABLE thread_turns (thread_id,status,rollout_end_ordinal,rollout_ordinal,turn_id,final_agent_item_id);
            CREATE TABLE thread_history_projection_state (thread_id,next_rollout_ordinal,next_rollout_byte_offset);
            INSERT INTO thread_turns VALUES ('s','completed',9,1,'turn','answer');
            INSERT INTO thread_history_projection_state VALUES ('s',10,3);
            INSERT INTO thread_items VALUES ('s','agentMessage','{"id":"question","text":"async"}',2,'turn','question',1002000);
            INSERT INTO thread_items VALUES ('s','agentMessage','{"id":"answer","text":"done"}',8,'turn','answer',1008999);
        """)
        self.message("Write", 5)
        self.message("Read", 1)

    @staticmethod
    def update(name, sql, args=None):
        with closing(sqlite3.connect(codex_reader.HOME / name)) as db:
            if args is None:
                db.executescript(sql)
            else:
                db.execute(sql, args)
            db.commit()

    def save_settings(self):
        for k, v in self.settings.items():
            self.update(".codex-global-state.sqlite", "INSERT OR REPLACE INTO settings VALUES (?,?)",
                        (k, json.dumps(v)))

    def message(self, text, ordinal, client="desktop"):
        item = {"clientId": client, "content": [{"type": "text", "text": text}]}
        self.update("thread_history_1.sqlite", "INSERT INTO thread_items VALUES ('s','userMessage',?,?,'turn',NULL,?)",
                    (json.dumps(item), ordinal, 1000000 + ordinal * 1000))

    def test_order_and_cutoff(self):
        entry, = codex_reader.scan(set(), 1000.5)
        self.assertEqual(entry["users"], ["Read", "Write"])
        self.assertEqual(entry["finals"], [(2,"answer","done")])
        self.assertTrue(entry["ready"])
        self.assertEqual(entry["project"], "Native")
        self.assertEqual(entry["title"], "Title")
        self.assertFalse(codex_reader.scan(set(), 1000.6))
        self.assertEqual(codex_reader.scan({"s"}, 1000.6), [entry])

    def test_project_testing_conversation_discovered_on_both_sync_paths(self):
        self.update("state_5.sqlite", "UPDATE threads SET name='接下来测试一下设备的离线功能'")
        self.update("thread_history_1.sqlite", "DELETE FROM thread_items WHERE item_type='userMessage'")
        self.message("接下来测试一下设备的离线功能，帮我记录结果", 1)
        self.message("继续测试重连", 5)
        os.utime(self.path,(2000,2000))
        entry, = codex_reader.scan({}, 1000)
        self.assertEqual(entry["project"],"Native")
        for manual in (False,True):
            self.assertEqual(sync.process(entry,None,{},dict(since=1000,bound=[]),False,manual),"discover")
        self.assertEqual(sync.process(entry,None,{},dict(since=1000,bound=["codex:s"]),False),"previously-bound")

    def archive_fixture(self):
        (self.root/"sync").mkdir()
        self.enterContext(patch.multiple(sync, HOME=self.root, HERE=self.root/"sync",
                                         READERS={"codex":codex_reader}))
        self.enterContext(patch.object(sync, "live", return_value={"a":{"status":"closed"}}))
        self.enterContext(patch.object(sync, "cli", side_effect=AssertionError("unexpected CLI operation")))
        os.utime(self.path, (2000,2000))
        agent = dict(id="a", provider="codex", persistence={"sessionId":"s"}, cwd=str(self.root),
                     lastStatus="closed", labels={"nativeProject":"Native","nativeSync":"matched"})
        folder = self.root/"agents"
        folder.mkdir()
        (folder/"a.json").write_text(json.dumps(agent),"utf8")
        self.update("state_5.sqlite","UPDATE threads SET archived=1,archived_at=3000")
        self.update("paseo.db", """
            CREATE TABLE timeline_scopes(id,agent_id,subagent_id,epoch,next_seq);
            CREATE TABLE timeline_rows(scope_id,seq_start,retired_by,item_type,row);
            CREATE TABLE timeline_text(scope_id,seq_start,seq,text_json);
            CREATE TABLE agent_message_queue_items(recipient_id);
            INSERT INTO timeline_scopes VALUES(1,'a',NULL,'original',5);
            INSERT INTO timeline_rows VALUES
              (1,1,NULL,'user_message','{"item":{"text":"Read"}}'),
              (1,2,NULL,'assistant_message','{"item":{"messageId":"question","text":"async"}}'),
              (1,3,NULL,'user_message','{"item":{"text":"Write"}}'),
              (1,4,NULL,'assistant_message','{"item":{"messageId":"answer","text":""}}');
            INSERT INTO timeline_text VALUES (1,4,2,'"ne"'),(1,4,1,'"do"');
        """)
        return agent

    def test_archive_only_verified_binding_and_restore(self):
        agent=self.archive_fixture()
        self.assertFalse(codex_reader.scan({},0))
        self.assertFalse(codex_reader.scan({"s":dict(agent,persistence={"sessionId":"other"})},0))
        def cycle():
            report=sync.sync_once(0,True)
            self.assertFalse(report["errors"])
            return report["codexChecks"],sync.read_json("state.json").get("codexArchives",{})
        checks,archives=cycle()
        self.assertEqual(checks,{"a":"matched"})
        self.assertEqual(archives["a"]["threadId"],"s")
        self.assertEqual(cycle(),(checks,archives))
        self.update("state_5.sqlite","UPDATE threads SET archived_at=NULL")
        self.assertEqual(cycle(),({},archives))
        self.update("state_5.sqlite","UPDATE threads SET archived=0")
        self.assertEqual(cycle(),(checks,{}))
        self.path.unlink()
        self.assertEqual(cycle(),({},{}))

    def test_progress_after_final_does_not_replace_it(self):
        self.archive_fixture()
        self.update("paseo.db", """INSERT INTO timeline_rows VALUES
            (1,5,NULL,'assistant_message','{"item":{"messageId":"later","text":"progress"}}')""")
        row, = codex_reader.scan(sync.inventory()[0]["codex"],0)
        self.assertEqual(sync.check_history("a",row)[0],"matched")
        self.update("paseo.db", """UPDATE timeline_text SET text_json='"nx"' WHERE seq=2""")
        self.assertEqual(sync.check_history("a",row)[0],"review")

    def test_activity_for_existing_binding_uses_verified_message_times_and_cursor(self):
        self.archive_fixture()
        self.update("state_5.sqlite","UPDATE threads SET archived=0,archived_at=NULL")
        snapshot = (self.root/"agents/a.json").read_bytes()
        expected = dict(lastUserMessageAt="1970-01-01T00:16:45.000Z",
                        lastActivityAt="1970-01-01T00:16:48.999Z",epoch="original",seq=4)
        report=sync.sync_once(0,True)
        self.assertEqual(report["codexActivity"],{"a":expected})
        os.utime(self.path, (9000,9000))
        self.update("paseo.db","UPDATE timeline_scopes SET epoch='replaced',next_seq=11")
        expected.update(epoch="replaced",seq=10)
        self.assertEqual(sync.sync_once(0,True,321)["codexActivity"],{"a":expected})
        self.assertEqual(sync.read_json("status.json")["codexActivity"],{"a":expected})
        self.assertEqual((self.root/"agents/a.json").read_bytes(),snapshot)
        self.update("paseo.db","INSERT INTO agent_message_queue_items VALUES ('a')")
        self.assertEqual(sync.sync_once(0,True)["codexActivity"],{})
        self.update("paseo.db","DELETE FROM agent_message_queue_items; UPDATE timeline_text SET text_json='\"different\"'")
        with patch.object(sync,"label",return_value=True):
            self.assertEqual(sync.sync_once(0,True)["codexActivity"],{})

    def test_activity_after_append_reports_the_post_verification_head(self):
        self.archive_fixture()
        self.update("paseo.db","DELETE FROM timeline_rows WHERE seq_start=4; UPDATE timeline_scopes SET next_seq=4")
        def append(*args,**kwargs):
            self.update("paseo.db", """
                INSERT INTO timeline_rows VALUES
                  (1,4,NULL,'assistant_message','{"item":{"messageId":"answer","text":""}}');
                UPDATE timeline_scopes SET next_seq=5;
            """)
            return "appended"
        with patch.object(sync,"codex_increment",side_effect=append):
            report=sync.sync_once(0,True)
        self.assertEqual(report["items"]["codex:s"],"refreshed")
        self.assertEqual(report["codexActivity"]["a"]["seq"],4)
        self.assertEqual(report["codexActivity"]["a"]["lastActivityAt"],"1970-01-01T00:16:48.999Z")

    def test_last_prompt_after_completed_answer_advances_both_times(self):
        self.archive_fixture()
        self.message("Later",11)
        self.update("thread_history_1.sqlite", """
            INSERT INTO thread_turns VALUES ('s','interrupted',12,10,'new',NULL);
            UPDATE thread_items SET turn_id='new' WHERE rollout_ordinal=11;
            UPDATE thread_history_projection_state SET next_rollout_ordinal=13;
        """)
        self.update("paseo.db", """
            INSERT INTO timeline_rows VALUES (1,5,NULL,'user_message','{"item":{"text":"Later"}}');
            UPDATE timeline_scopes SET next_seq=6;
        """)
        latest = sync.sync_once(0,True)["codexActivity"]["a"]
        self.assertEqual(latest["lastUserMessageAt"],"1970-01-01T00:16:51.000Z")
        self.assertEqual(latest["lastActivityAt"],latest["lastUserMessageAt"])

    def split_answer(self):
        self.archive_fixture()
        self.update("paseo.db", """
            UPDATE timeline_rows SET row=json_set(row,'$.turnId','t','$.provider','codex','$.item.text','d')
                WHERE seq_start=4;
            DELETE FROM timeline_text;
            INSERT INTO timeline_rows VALUES
              (1,8,NULL,'assistant_message','{"turnId":"t","provider":"codex","item":{"messageId":"answer","text":""}}'),
              (1,5,9,'assistant_message','{"item":{"messageId":"answer","text":"retired"}}'),
              (1,9,NULL,'assistant_message','{"item":{"messageId":"later","text":"progress"}}');
            INSERT INTO timeline_text VALUES (1,8,3,'"e"'),(1,4,1,'"o"'),(1,8,2,'"n"');
        """)
        row, = codex_reader.scan(sync.inventory()[0]["codex"],0)
        return row

    def test_final_spans_consecutive_live_rows_with_streamed_text(self):
        row=self.split_answer()
        self.assertEqual(sync.check_history("a",row)[:2],("matched",False))
        self.assertEqual(sync.sync_once(0,True)["codexChecks"],{"a":"matched"})
        self.update("paseo.db","UPDATE timeline_rows SET row=json_set(row,'$.item.text',?) WHERE seq_start=4",
                    ("\n\n---\n\nd",))
        self.assertEqual(sync.check_history("a",row)[0],"matched")
        row["users"].append("a later message")
        self.assertEqual(sync.check_history("a",row)[0],"pending")

    def test_only_merge_an_unbroken_reply_in_one_turn(self):
        row=self.split_answer()
        for field,value in [("turnId","other"),("provider","other"),("item.messageId","other")]:
            with self.subTest(field=field):
                sql="UPDATE timeline_rows SET row=json_set(row,?,?) WHERE seq_start=8"
                self.update("paseo.db",sql,("$."+field,value))
                self.assertEqual(sync.check_history("a",row)[0],"review")
                self.update("paseo.db",sql,("$."+field,{"turnId":"t","provider":"codex","item.messageId":"answer"}[field]))
        self.update("paseo.db","""INSERT INTO timeline_rows VALUES
            (1,6,NULL,'tool_call','{"item":{"name":"progress"}}')""")
        self.assertEqual(sync.check_history("a",row)[0],"review")
        self.update("paseo.db","""UPDATE timeline_rows SET item_type='user_message',
            row='{"item":{"text":"next"}}' WHERE seq_start=6""")
        row["users"].append("next")
        self.assertEqual(sync.check_history("a",row)[0],"review")

    def test_split_duplicate_out_of_order_and_missing_text_require_review(self):
        row=self.split_answer()
        self.update("paseo.db","UPDATE timeline_text SET seq=5-seq WHERE seq_start=8")
        self.assertEqual(sync.check_history("a",row)[0],"review")
        self.update("paseo.db","UPDATE timeline_text SET seq=5-seq WHERE seq_start=8")
        self.update("paseo.db","DELETE FROM timeline_text WHERE seq_start=8")
        self.update("paseo.db","""UPDATE timeline_rows SET row=json_set(row,'$.item.text','ne') WHERE seq_start=8;
             INSERT INTO timeline_rows SELECT scope_id,7,retired_by,item_type,row FROM timeline_rows WHERE seq_start=8;""")
        self.assertEqual(sync.check_history("a",row)[0],"review")
        self.update("paseo.db","DELETE FROM timeline_rows WHERE seq_start IN (7,8)")
        self.assertEqual(sync.check_history("a",row)[0],"review")

    def test_manual_shelf_is_never_overwritten(self):
        self.archive_fixture()
        shelf=self.root/"sidebar-state-v2.json"
        for bucket in ("hidden","archive","trash"):
            saved=json.dumps([dict(kind="agent",id="a",bucket=bucket)])
            shelf.write_text(saved,"utf8")
            self.assertEqual(sync.sync_once(0,True)["codexChecks"],{})
            self.assertFalse(sync.read_json("state.json").get("codexArchives"))
            self.assertEqual(shelf.read_text("utf8"),saved)

    def test_wrong_reply_missing_answer_and_queue_block_archive(self):
        self.archive_fixture()
        self.update("paseo.db", """UPDATE timeline_text SET text_json='"nx"' WHERE seq=2""")
        self.enterContext(patch.object(sync,"label",return_value=True))
        self.assertEqual(sync.sync_once(0,True)["codexChecks"],{"a":"review"})
        self.update("paseo.db","UPDATE timeline_rows SET retired_by=5 WHERE seq_start=4")
        with patch.object(sync,"codex_increment",return_value="diverged") as append:
            self.assertEqual(sync.sync_once(0,True)["codexChecks"],{"a":"review"})
            append.assert_called_once()
        self.update("paseo.db","INSERT INTO agent_message_queue_items VALUES ('a')")
        self.assertEqual(sync.sync_once(0,True)["codexChecks"],{"a":"busy"})
        self.assertFalse(sync.read_json("state.json").get("codexArchives"))

    def test_stored_idle_must_predate_daemon_and_have_no_writer(self):
        agent=self.archive_fixture()
        agent.update(lastStatus="idle",updatedAt="2026-12-22T10:00:00Z")
        status=dict(status="idle")
        with patch.object(sync,"cli",return_value={"startedAt":"2026-12-23T10:00:00Z"}):
            self.assertEqual(sync.history_owner(agent,"s",status),"stored:"+agent["updatedAt"])
            self.assertIsNone(sync.history_owner(dict(agent,updatedAt="2026-12-23T10:00:01Z"),"s",status))
            self.assertIsNone(sync.history_owner(dict(agent,resumeOnStartup=True),"s",status))
            (self.root/"thread-writer-locks").mkdir()
            (self.root/"thread-writer-locks/s.lock").touch()
            self.assertIsNone(sync.history_owner(agent,"s",status))

    def test_no_archive_cli_child_or_automation(self):
        for assignment in ("archived=1", "archived_at=1002", "source='exec'", "source='cli'",
                           "thread_source='subagent'", "agent_role='helper'", "originator='cli'",
                           "attached_thread_parent_id='other'", "agent_path='/root/other'"):
            with self.subTest(assignment=assignment):
                self.update("state_5.sqlite", f"UPDATE threads SET {assignment}")
                self.assertFalse(codex_reader.scan({"s"}, 0))
                self.update("state_5.sqlite", """
                    UPDATE threads SET archived=0, archived_at=NULL, source='vscode', originator='Codex Desktop',
                        attached_thread_parent_id=NULL, agent_role=NULL, agent_path=NULL, thread_source='user'
                """)
        self.update("state_5.sqlite", "INSERT INTO thread_spawn_edges VALUES ('s')")
        self.assertFalse(codex_reader.scan(set(), 0))

    def test_new_must_be_desktop_and_human(self):
        self.settings["client-thread-bindings-v1"] = {}
        self.save_settings()
        self.assertFalse(codex_reader.scan(set(), 0))
        self.settings["thread-user-activity-times-v1"] = {'["local","s"]': 2000000}
        self.save_settings()
        self.assertTrue(codex_reader.scan(set(), 0))
        self.update("thread_history_1.sqlite", "DELETE FROM thread_items")
        self.assertFalse(codex_reader.scan(set(), 0))
        self.message("<codex_delegation>automated", 1)
        self.message("injected", 2, client=None)
        self.assertFalse(codex_reader.scan(set(), 0))

    def test_known_delegate_is_not_a_new_human_session(self):
        self.update("state_5.sqlite", "UPDATE threads SET thread_source='agent_created_thread'")
        self.assertFalse(codex_reader.scan(set(), 0))
        self.assertTrue(codex_reader.scan({"s"}, 0))

    def paseo(self, intent):
        self.update("state_5.sqlite", """
            UPDATE threads SET originator='codex_cli_rs', thread_source=NULL;
            CREATE TABLE thread_sections(id,name);
            INSERT INTO thread_sections VALUES ('sec','随便问');
            CREATE TABLE projects(id,name);
            CREATE TABLE project_roots(project_id,path);
            INSERT INTO projects VALUES ('old','Native'),('mapped','Native');
        """)
        for pid in ["old","mapped"]:
            self.update("state_5.sqlite","INSERT INTO project_roots VALUES (?,?)",(pid,str(self.root)))
        self.settings["thread-project-assignments"] = {}
        self.settings["app-server-project-id-by-legacy-project-id-by-host"] = {
            "local:" + str(self.root): {"p": "mapped"}}
        self.save_settings()
        return {"s":{"id":"a","cwd":str(self.root),"labels":{"codexPlacement":intent}}}

    def test_bound_paseo_only(self):
        jobs = self.paseo("project")
        self.assertEqual(codex_reader.scan({},0), [])
        row, = codex_reader.scan(jobs, 3000)
        self.assertEqual(row["placement"], ("project","mapped"))
        self.assertEqual(row["project"], "Native")
        self.assertEqual(codex_reader.scan({"s":dict(jobs["s"],cwd=str(self.root.parent))},0), [])
        self.settings["app-server-project-id-by-legacy-project-id-by-host"] = {}
        self.save_settings()
        self.assertEqual(codex_reader.scan(jobs,0)[0]["placement"], ("project",None))
        self.update("state_5.sqlite","INSERT INTO thread_spawn_edges VALUES ('s')")
        self.assertEqual(codex_reader.scan(jobs,0), [])

    def test_casual_sections(self):
        jobs = self.paseo("casual")
        for name in ("随便问","随便聊"):
            self.update("state_5.sqlite","UPDATE thread_sections SET name=?",(name,))
            row, = codex_reader.scan(jobs,0)
            self.assertEqual(row["placement"], ("section","sec"))
            self.assertEqual(row["project"], "随便聊")
        self.update("state_5.sqlite","INSERT INTO thread_sections VALUES ('other','随便问')")
        self.assertEqual(codex_reader.scan(jobs,0)[0]["placement"], ("section",None))
        self.settings["thread-project-assignments"] = {"s":{"projectKind":"local","projectId":"p"}}
        self.save_settings()
        self.assertIsNone(codex_reader.scan(jobs,0)[0]["placement"])

    def test_paseo_rejected_then_accepted(self):
        jobs = self.paseo("casual")
        self.addCleanup(setattr, sync, "HOME", sync.HOME)
        sync.HOME = self.root
        self.update("paseo.db", """
            CREATE TABLE timeline_scopes(id,agent_id,subagent_id);
            CREATE TABLE timeline_rows(scope_id,seq_start,retired_by,item_type,row);
            CREATE TABLE agent_message_queue_items(recipient_id);
            INSERT INTO timeline_scopes VALUES (1,'a',NULL);
            INSERT INTO timeline_rows VALUES
                 (1,1,NULL,'user_message','{"rejected":true,"item":{"text":"Read"}}'),
                 (1,2,NULL,'user_message','{"item":{"text":"Read"}}'),
                 (1,3,NULL,'user_message','{"item":{"text":"Write"}}');
        """)
        row, = codex_reader.scan(jobs,0)
        self.assertEqual(sync.conversation("a",row), (["Read","Write"],False))
        self.assertEqual(sync.place_once(jobs["s"],row,{},False),"wouldPlace")
        self.message("from desktop",7)
        row, = codex_reader.scan(jobs,0)
        self.assertEqual(sync.compare(row,sync.conversation("a",row)[0]),"pending")
        self.update("paseo.db","INSERT INTO agent_message_queue_items VALUES ('a')")
        self.assertEqual(sync.place_once(jobs["s"],row,{},False),"waiting")
        config = {"placements":{"s":{"section":"sec","result":"placed"}}}
        self.assertEqual(sync.place_once(jobs["s"],row,config,True),"handled")

    def test_busy_stale_or_queued(self):
        self.update("thread_history_1.sqlite", "INSERT INTO thread_turns VALUES ('s','inProgress',NULL,10,'next',NULL)")
        self.assertFalse(codex_reader.scan(set(), 0)[0]["ready"])
        self.update("thread_history_1.sqlite", "DELETE FROM thread_turns WHERE rollout_ordinal=10")
        self.path.write_bytes(b"{}\n{}\n")
        self.assertFalse(codex_reader.scan(set(), 0)[0]["ready"])
        self.path.write_bytes(b"{}\n")
        self.update("queue_1.sqlite", "INSERT INTO queued_items VALUES ('s')")
        self.assertFalse(codex_reader.scan(set(), 0)[0]["ready"])

    def test_manual_sync_shortens_only_completed_unlocked_turns(self):
        def immediate():
            row, = codex_reader.scan(set(),0)
            now = row["updated"]+1
            self.assertFalse(sync.stable(row,now))
            return sync.stable(row,now,True)

        self.assertTrue(immediate())
        locks = self.root/"thread-writer-locks"
        locks.mkdir()
        (locks/"s.lock").touch()
        self.assertFalse(immediate())
        (locks/"s.lock").unlink()
        self.update("queue_1.sqlite", "INSERT INTO queued_items VALUES ('s')")
        self.assertFalse(immediate())
        self.update("queue_1.sqlite", "DELETE FROM queued_items")
        for state in ("failed","interrupted","inProgress"):
            self.update("thread_history_1.sqlite","UPDATE thread_turns SET status=?",(state,))
            self.assertFalse(immediate())
        self.update("thread_history_1.sqlite","UPDATE thread_turns SET status='completed'")
        self.path.write_bytes(b"{}\n{}\n")
        self.assertFalse(immediate())
        self.path.write_bytes(b"{}\n")
        self.update("thread_history_1.sqlite","DELETE FROM thread_items WHERE item_id='answer'")
        self.assertFalse(immediate())

    def test_projectless_and_compressed_projection(self):
        self.settings["thread-project-assignments"] = {}
        self.save_settings()
        self.assertEqual(codex_reader.scan(set(), 0)[0]["project"], "Native")
        self.settings["projectless-thread-ids"] = ["s"]
        self.save_settings()
        self.path.unlink()
        self.assertFalse(codex_reader.scan(set(), 0))
        self.path.with_suffix(".jsonl.zst").write_bytes(b"\x28\xb5\x2f\xfd\x20\x03\x19\x00\x00{}\n")
        row, = codex_reader.scan(set(), 0)
        self.assertEqual(row["project"], "随便聊")
        self.assertTrue(row["ready"])
        self.assertEqual(row["users"], ["Read", "Write"])

    def test_attachment_receipt_and_increment(self):
        self.addCleanup(setattr, sync, "HOME", sync.HOME)
        sync.HOME = self.root
        uploads = self.root / "uploads" / "batch"
        uploads.mkdir(parents=True)
        image = self.root / "paseo-attachments" / "image.png"
        image.parent.mkdir()
        saved = uploads / "capture.png"
        image.write_bytes(b"image")
        saved.write_bytes(image.read_bytes())
        sheet = uploads / "sample.xlsx"
        sheet.write_bytes(b"sample")
        body = "核对截图和表格"
        extra = f"Uploaded file: {sheet.name}\nPath: {sheet}\nMIME: application/octet-stream\nSize: 6 bytes"
        prompt = body + "\n" + extra
        native = {"id":"turn3", "content":[{"type":"text","text":body},
                  {"type":"localImage","path":str(image)}, {"type":"text","text":extra}]}
        self.update("thread_history_1.sqlite", "INSERT INTO thread_items VALUES ('s','userMessage',?,7,'turn',NULL,1007000)",
                    (json.dumps(native),))
        self.update("paseo.db", """
            CREATE TABLE timeline_scopes(id, agent_id, subagent_id);
            CREATE TABLE timeline_rows(scope_id, seq_start, retired_by, item_type, row);
            CREATE TABLE agent_message_queue_items(recipient_id);
            INSERT INTO timeline_scopes VALUES (1,'a',NULL);
            INSERT INTO timeline_rows VALUES (1,1,NULL,'user_message','{"item":{"text":"Read"}}'),
                (1,2,NULL,'user_message','{"item":{"text":"Write"}}'),(1,3,NULL,'user_message','{}');
        """)
        def state(text=body, submitted=prompt, mid="turn3", images=(saved,)):
            entry = {"providerMessageId":mid, "providerPromptText":submitted,
                     "item":{"text":text,"images":[{"path":str(p)} for p in images]}}
            self.update("paseo.db", "UPDATE timeline_rows SET row=? WHERE seq_start=3", (json.dumps(entry),))
            row, = codex_reader.scan({"s"}, 0)
            stored, queued = sync.conversation("a", row)
            self.assertFalse(queued)
            return sync.compare(row, stored)

        self.assertEqual(state(), "matched")
        for change in [dict(text="另一条"), dict(mid=None), dict(mid="other"), dict(images=()),
                       dict(submitted=None), dict(submitted=body+extra),
                       dict(submitted=prompt.replace("batch", "other")),
                       dict(submitted=prompt.replace("6 bytes", "7 bytes")),
                       dict(submitted=prompt.replace("application/octet-stream", "text/plain"))]:
            with self.subTest(change=change):
                self.assertEqual(state(**change), "review")
        self.message("下一轮", 8)
        self.assertEqual(state(), "pending")
        image.write_bytes(b"other")
        self.assertEqual(state(), "review")
        image.write_bytes(saved.read_bytes())
        sheet.write_bytes(b"short")
        self.assertEqual(state(), "review")
        sheet.unlink()
        self.assertEqual(state(), "review")

    def test_only_verified_upload_blocks_are_eligible(self):
        folder = self.root / "uploads" / "one"
        folder.mkdir(parents=True)
        for name in ["a.txt", "b.txt"]:
            (folder / name).write_text("x")
        parts = ["正文"] + [f"\n\nUploaded file: {n}\nPath: {folder/n}\nMIME: text/plain\nSize: 1 bytes"
                         for n in ["a.txt","b.txt"]]
        entry = {"item":{"text":parts[0]}, "providerMessageId":"m", "providerPromptText":"\n".join(parts)}
        self.assertTrue(codex_reader.attachment_matches(("m",parts,[]),entry,self.root))
        self.assertFalse(codex_reader.attachment_matches(("m",[parts[0],parts[2],parts[1]],[]),entry,self.root))
        for extra in ["用户输入的额外说明", "Uploaded file: a.txt",
                      parts[1].replace(str(folder), str(self.root)), parts[1]+"\n另一条指令"]:
            entry["providerPromptText"] = parts[0] + "\n" + extra
            self.assertFalse(codex_reader.attachment_matches(("m",[parts[0],extra],[]),entry,self.root))


if __name__ == "__main__":
    unittest.main()
