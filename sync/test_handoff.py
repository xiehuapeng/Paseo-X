import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

import handoff
import sync
import codex_reader


class Handoff(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(setattr,sync,"HOME",sync.HOME)
        self.home = sync.HOME = Path(tmp.name)
        self.db = sqlite3.connect(self.home/"paseo.db")
        self.addCleanup(self.db.close)
        self.db.executescript("""
          CREATE TABLE timeline_scopes(id,agent_id,subagent_id);
          INSERT INTO timeline_scopes VALUES(1,'a',NULL);
          CREATE TABLE timeline_rows(scope_id,seq_start,item_type,row,retired_by);
          CREATE TABLE agent_message_queue_items(recipient_id);
        """)
        self.push(1,"user_message",text="保留原始界面")
        self.push(2,"assistant_message",text="已修改 game.ts，测试通过\n下一步修复渲染")
        self.push(3,"user_message",text="继续开发🌿")
        self.prefix=self.change(4,"dsh","codex","d")

    def push(self,seq,kind,**data):
        raw={"item":{"type":kind,**data}}
        if kind=="user_message" and seq>4:
            raw.update(providerMessageId="m",providerPromptText=self.prefix+"\n"+data["text"])
        self.db.execute("INSERT INTO timeline_rows VALUES(1,?,?,?,NULL)",(seq,kind,json.dumps(raw)))
        self.db.commit()

    def change(self,seq,src,dst,sid,truncated=False):
        text=handoff.HEADER+src+" to "+dst+".\n\n上下文🌿\n"+handoff.END
        self.push(seq,"provider_switch",fromProvider=src,toProvider=dst,fromSessionId=sid,
                  context=dict(charCount=len(text.encode("utf-16-le"))//2,truncated=truncated,budgetChars=100000))
        return text

    def native(self,prefix):
        return dict(provider="codex",id="c",users=[prefix+"\n执行"],codex_prompts=[("m",[prefix,"执行"],[])])

    def test_switch_back_matches_only_own_segments(self):
        self.push(5,"user_message",text="执行")
        self.prefix=self.change(6,"codex","dsh","c")
        self.push(7,"user_message",text="检查")
        r=dict(provider="dsh",id="d",users=["保留原始界面","继续开发🌿",self.prefix+"检查"])
        self.assertEqual(sync.conversation("a",r),(r["users"],False))
        self.assertEqual(sync.conversation("a",dict(r,id="new"))[0],None)
        self.assertEqual(sync.conversation("a",r,current=False)[0],r["users"][:2])

    def test_codex_turn_id_and_body_checked(self):
        self.push(5,"user_message",text="执行")
        row=self.native(self.prefix)
        self.assertEqual(sync.conversation("a",row),(row["users"],False))
        row["codex_prompts"][0][1][0]+="!"
        self.assertIsNone(sync.conversation("a",row)[0])
        row["codex_prompts"]=[("wrong",[self.prefix,"执行"],[])]
        self.assertIsNone(sync.conversation("a",row)[0])

    def test_truncated_receipt_and_tampering(self):
        self.db.execute("DELETE FROM timeline_rows WHERE seq_start=4")
        self.prefix=self.change(4,"dsh","codex","d",True)
        sent=handoff.enrich(self.home,self.db,"a","codex",self.prefix)
        for part in ("保留原始界面","继续开发🌿","game.ts","下一步修复渲染"):
            self.assertIn(part,sent)
        self.assertNotIn("原始界面",handoff.receipt(self.home,"a",4).read_text("utf8"))
        self.push(5,"user_message",text="执行")
        row=self.native(sent)
        self.assertEqual(sync.conversation("a",row),(row["users"],False))
        self.assertIsNone(sync.conversation("a",self.native(sent.replace("渲染","登录")))[0])

    def test_untruncated_is_unchanged(self):
        self.assertEqual(handoff.enrich(self.home,self.db,"a","codex",self.prefix),self.prefix)

    def test_stdio_launch_reuses_verified_codex_id(self):
        import test_codex_reader
        fixture = test_codex_reader.CodexReader()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.paseo("project")
        root = self.home
        store = root/".codex"
        store.mkdir()
        for f in fixture.root.glob("*.sqlite"):
            shutil.copy(f,store)
        paseo=root/".paseo"
        aid="11111111-1111-1111-1111-111111111111"
        folder=paseo/"agents"/"01"
        folder.mkdir(parents=True)
        info=dict(id=aid,cwd=str(fixture.root),provider="dsh",persistence=dict(sessionId="d"),
                  previousSessions=[dict(provider="codex",sessionId="s")])
        (folder/(aid+".json")).write_text(json.dumps(info),"utf8")
        self.db.execute("DELETE FROM timeline_rows")
        self.db.execute("UPDATE timeline_scopes SET agent_id=?",(aid,))
        self.push(1,"user_message",text="Read")
        self.push(2,"user_message",text="Write")
        self.change(3,"codex","dsh","s")
        with closing(sqlite3.connect(paseo/"paseo.db")) as to:
            self.db.backup(to)
        for name in ("sync.py","handoff.py","handoff.cjs","codex_placement.py",
                     "codex_reader.py","dsh_reader.py","agy_reader.py","agy_placement.py"):
            shutil.copy(Path(__file__).with_name(name),root)
        (root/"python-path.txt").write_text(sys.executable,"utf8")
        env=dict(os.environ,USERPROFILE=str(root),HOME=str(root),PASEO_HOME=str(paseo),
                 PASEO_AGENT_ID=aid,PASEO_AGENT_CWD=str(fixture.root))
        code="""const h=require('./handoff.cjs');
        const m={method:'thread/start',params:{cwd:process.env.PASEO_AGENT_CWD}};
        h.startCodex(m); console.log(m.method,m.params.threadId,m.params.excludeTurns);"""
        def launch():
            return subprocess.run(["node","-e",code],cwd=root,env=env,capture_output=True,timeout=12)
        run=launch()
        self.assertEqual(run.stdout.strip(),b"thread/resume s true",run.stderr[:500])
        with closing(sqlite3.connect(store/"queue_1.sqlite")) as q:
            q.execute("insert into queued_items values ('s')")
            q.commit()
        self.assertNotEqual(launch().returncode,0)

    def test_acp_switch_returns_exact_id_and_suppresses_replay(self):
        import test_agy_reader
        import test_dsh_reader
        d=test_dsh_reader.ReaderTests()
        d.setUp()
        self.addCleanup(d.doCleanups)
        sid=d.add(text="甲")
        d.build()
        ag=test_agy_reader.AntigravityReaderTest()
        ag.setUp()
        self.addCleanup(ag.doCleanups)
        room=ag.home/"Documents"/"Paseo"/"Conversations"
        room.mkdir(parents=True,exist_ok=True)
        root=self.home
        aid="11111111-1111-1111-1111-111111111111"
        home=ag.home/".paseo"
        folder=home/"agents"/"test"
        folder.mkdir(parents=True)
        (home/"config.json").write_text(json.dumps({"agents":{"providers":{"dsh":{"env":{"DSH_HOME":str(d.home)}}}}}))
        env=dict(os.environ,HOME=str(ag.home),USERPROFILE=str(ag.home),PASEO_HOME=str(home),PASEO_AGENT_ID=aid)
        src=Path(__file__).parent
        for sub,names in [("sync",("sync.py","handoff.py","handoff.cjs","codex_placement.py","codex_reader.py",
                                   "dsh_reader.py","dsh_read.cjs","agy_reader.py","agy_placement.py")),
                          ("acp",("bridge.cjs","model-catalog.cjs","dsh-idle.cjs"))]:
            (root/sub).mkdir()
            base=src if sub=="sync" else src.parent/"paseo-local-acp"
            if not base.exists():
                base=src.parent/"acp"
            for name in names:
                shutil.copy(base/name,root/sub)
        (root/"sync/python-path.txt").write_text(sys.executable,"utf8")
        # Replace only the external ACP process. Exercise the installed bridge protocol and real readers.
        (root/"offline.cjs").write_text("""
        const cp=require('node:child_process'), spawn=cp.spawn;
        cp.spawn=()=>spawn(process.execPath,['echo.cjs'],{stdio:['pipe','pipe','inherit']});""","utf8")
        (root/"echo.cjs").write_text("""
        require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
          const m=JSON.parse(line);
          console.log(JSON.stringify({method:'session/update',params:{sessionId:m.params.sessionId}}));
          console.log(JSON.stringify({id:m.id,result:{called:m.method}}));
        });""","utf8")
        for provider,native,cwd,method in [("dsh",sid,d.home,"session/resume"),
                                            ("agydesktop",ag.session,room,"session/load")]:
            info=dict(id=aid,cwd=str(cwd),provider="codex",persistence=dict(sessionId="new"),
                      previousSessions=[dict(provider=provider,sessionId=native)])
            (folder/(aid+".json")).write_text(json.dumps(info),"utf8")
            self.db.execute("DELETE FROM timeline_rows")
            self.db.execute("UPDATE timeline_scopes SET agent_id=?",(aid,))
            self.push(1,"user_message",text="甲")
            if provider=="agydesktop":
                self.push(2,"user_message",text="乙")
            self.change(3,provider,"codex",native)
            with closing(sqlite3.connect(home/"paseo.db")) as to:
                self.db.backup(to)
            req={"method":"session/new","id":3,"params":{"cwd":str(cwd),"mcpServers":[]}}
            run=subprocess.run(["node","-r","./offline.cjs","acp/bridge.cjs",provider],
                input=json.dumps(req).encode()+b"\n",cwd=root,env=env,capture_output=True,timeout=15)
            self.assertEqual(run.returncode,0,run.stderr[:350])
            self.assertEqual(json.loads(run.stdout),{"id":3,"result":{"sessionId":native,"called":method}})

    def test_adjacent_agy_replay(self):
        import hashlib
        root=self.home
        maps=root/"native-sync-ids"
        maps.mkdir()
        sha=lambda s:hashlib.sha256(s.encode()).hexdigest()
        (maps/(sha("session")+".json")).write_text(json.dumps({
            "ids":["one","two"],"ends":[sha("first"),sha("second"),sha("third")]}))
        (root/"offline.cjs").write_text("""
        const cp=require('node:child_process'),spawn=cp.spawn;
        cp.spawn=()=>spawn(process.execPath,['chunks.cjs']);""")
        (root/"chunks.cjs").write_text("""
        require('node:readline').createInterface({input:process.stdin}).on('line',()=>{
          for(const text of ['fi','rst','second','third'])
            console.log(JSON.stringify({method:'session/update',params:{sessionId:'session',
              update:{sessionUpdate:'user_message_chunk',content:{type:'text',text}}}}));
          console.log(JSON.stringify({id:1,result:{}}));
        });""")
        bridge=Path(__file__).resolve().parents[1]/"acp"/"bridge.cjs"
        req={"method":"session/load","id":1,"params":{"sessionId":"session"}}
        out=subprocess.check_output(["node","-r","./offline.cjs",bridge,"agydesktop"],
            cwd=root,env=dict(os.environ,PASEO_HOME=str(root)),input=json.dumps(req).encode()+b"\n",timeout=10)
        ids=[json.loads(line)["params"]["update"]["messageId"] for line in out.splitlines()[:-1]]
        self.assertEqual(ids,["one","one","two","native:session:2"])

    def test_official_acp_handles(self):
        handle=handoff.import_id("agydesktop","thread")
        self.assertEqual(handle,'plugin:{"version":1,"data":{"sessionId":"thread"}}')
        for sid in ("thread",handle):
            self.assertEqual(handoff.native_id("agydesktop",sid),"thread")
            switch=dict(fromProvider="agydesktop",fromSessionId=sid,toProvider="codex")
            self.assertEqual(list(handoff.segments([(5,switch)],"agydesktop","thread")),[(0,5,None)])
        self.assertEqual(handoff.native_id("codex",handle),handle)

    def test_unique_target(self):
        agent={"cwd":str(self.home),"previousSessions":[{"provider":"dsh","sessionId":"d"}]}
        route=codex_reader._paseo_route
        self.assertEqual(route(agent,self.home,({self.home:("p","game")},None)),("game",("project","p")))
        self.assertIsNone(route(agent,self.home.parent,({},None)))
        self.assertIsNone(route(agent,self.home,({},None))[1][1])
