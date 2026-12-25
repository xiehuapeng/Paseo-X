import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import doubao_reader as reader


class DoubaoReader(unittest.TestCase):
    def test_task_fill_requires_same_job_neighbours_and_exact_reply(self):
        turns=[dict(query="A",response="a"),dict(query=reader.MISSING,response="tool\nresult"),
               dict(query="B",response="b")]
        lines=[dict(role="user",content="A"),dict(role="user",content="task"),
               dict(role="assistant",content="result"),dict(role="user",content="B")]
        with TemporaryDirectory() as tmp, patch.object(reader,"SESSIONS",Path(tmp)):
            path=Path(tmp)/"42/agents/id/system/trajectory.jsonl"
            path.parent.mkdir(parents=True)
            path.write_text("\n".join(json.dumps(row) for row in lines),"utf8")
            recovered=reader.recover("42",turns,["task"])
            self.assertEqual(recovered[1],dict(query="task",response="tool\nresult",recovered=True))
            self.assertEqual(turns[1]["query"],reader.MISSING)
            self.assertEqual(reader.task_prompts("42",turns,["other"]),{})
            self.assertEqual(reader.task_prompts("43",turns,["task"]),{})
            self.assertEqual(reader.task_prompts("42",turns*2,["task"]),{})
            for i,key in [(0,"query"),(2,"query"),(1,"response")]:
                changed=[t.copy() for t in turns]
                changed[i][key]="different"
                self.assertEqual(reader.task_prompts("42",changed,["task"]),{})
            past=[(t["query"],t["response"]) for t in turns]
            self.assertEqual(reader.compare(past,recovered),"pending")
            past[1]=(reader.MISSING,"result")
            self.assertEqual(reader.compare(past,recovered),"review")
            past[1]=("actual","tool\nresult")
            self.assertEqual(reader.compare(past,recovered),"review")
            past[1]=("task","tool\nresult")
            self.assertEqual(reader.compare(past,recovered),"matched")

    def test_manual_refresh_even_if_updated_at_stays_the_same(self):
        row={"session_id":"42","updated_at":"unchanged"}
        first=[dict(query="A",response="1")]
        second=first+[dict(query="B",response="2")]
        self.addCleanup(reader._cache.clear)
        with patch.object(reader,"command",side_effect=[json.dumps(first),json.dumps(second)]):
            self.assertEqual(reader.export(row,"acct",True)[0],first)
            self.assertEqual(reader.export(row,"acct",False)[0],first)
            self.assertEqual(reader.export(row,"acct",True)[0],second)

    def test_two_way_keys_only(self):
        values={"acp:session:U":json.dumps(json.dumps({"id":"U","conversationId":"42"})),
                "acp:conversation:42":json.dumps("U")}
        self.assertEqual(reader.bindings(values),{"U":"42"})
        values["acp:conversation:42"]=json.dumps("other")
        with self.assertRaises(ValueError):
            reader.bindings(values)

    def test_cloud_number_is_not_an_acp_id(self):
        rows={"42":{"title":"记录"},"43":{"title":"记录"}}
        def ids(known, blocked=()):
            return [(sid,skip) for _,_,sid,skip in reader.plan("acct",rows,{"U":"42"},known,set(blocked))]
        self.assertEqual(ids({}),[("U",None),("dbw-acct-43",None)])
        self.assertEqual(ids({"dbw-acct-42":1})[0],("dbw-acct-42",None))
        self.assertEqual(ids({"U":1,"dbw-acct-42":2})[0],(None,"excluded"))
        self.assertEqual(ids({},["U"])[0],(None,"excluded"))
        self.assertEqual(ids({},["dbw-acct-42"])[0],(None,"excluded"))

    def test_missing_text_never_verifies_as_complete(self):
        rows,ok=reader.history([dict(query="",response=""),dict(query="",response="原文"),
                                dict(query="提问",response="")])
        self.assertFalse(ok)
        self.assertEqual(rows,[dict(query=reader.MISSING,response="原文"),dict(query="提问",response="")])

    def test_no_text_rows_are_not_message_turns(self):
        blank=dict(query=" ",response="\n")
        turn=dict(query="问题",response="回复")
        self.assertEqual(reader.history([blank,turn,blank]),([turn],True))
        self.assertEqual(reader.history([blank])[0],[])
        for row in [dict(query="问题",response=""),dict(query="",response="回复")]:
            self.assertFalse(reader.history([row])[1])

    def test_growing_reply_only_at_the_end(self):
        turns=[dict(query="A",response="first"),dict(query="B",response="second"),
               dict(query="C",response="last")]
        self.assertEqual(reader.compare([("A","first"),("B","sec")],turns),"pending")
        for conflict in [[("A","fir"),("B","second")],[("A","first"),("B"," sec")],
                         [("A","first"),("B","second!")],[("A","")],[("B","sec")]]:
            self.assertEqual(reader.compare(conflict,turns),"review")

    def test_projects_follow_explicit_membership_but_keep_custom_labels(self):
        projects={"42":"项目 A","43":None,"44":"a,b"}
        a={"id":"a","labels":{"nativeProject":"历史会话"}}
        self.assertEqual(reader.project_label(None,"42",projects,{}),"项目 A")
        self.assertEqual(reader.project_label(a,"42",projects,{}),"项目 A")
        a["labels"]["nativeProject"]="项目 B"
        self.assertIsNone(reader.project_label(a,"42",projects,{}))
        managed={"a":"项目 B"}
        self.assertEqual(reader.project_label(a,"42",projects,managed),"项目 A")
        self.assertEqual(reader.project_label(a,"43",projects,managed),"历史会话")
        self.assertIsNone(reader.project_label(a,"44",projects,managed))
        self.assertIsNone(reader.project_label(a,"45",projects,managed))
        self.assertIsNone(reader.project_label({"id":"b"},"43",projects,managed))

    def test_question_and_answer_prefix(self):
        turns,ok=reader.history([dict(query="A",response="1"),dict(query="B",response="2")])
        self.assertTrue(ok)
        self.assertEqual(reader.compare([("A","1")],turns),"pending")
        self.assertEqual(reader.compare([("A","1"),("B",None)],turns),"pending")
        self.assertEqual(reader.compare([("A","1"),("B","2")],turns),"matched")
        for conflict in [[("A",None),("B","2")],[("X","1")],[("A","2")],[("A","1"),("B","2"),("C","3")]]:
            self.assertEqual(reader.compare(conflict,turns),"review")
