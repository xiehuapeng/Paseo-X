import unittest
from pathlib import Path
from sync import reject_new,compare,stable,available

def source(**fields):
    return dict(dict(title="汇总交付进度",project="交付",cwd=str(Path.home()),
        created=100,users=["请整理这周的项目记录"],ready=True,updated=110),**fields)

class Tests(unittest.TestCase):
    def test_development_mentions_are_not_probe_labels(self):
        for changes in [
            dict(title="测试一下登录流程，修复失败时的提示"),
            dict(users=["请为支付模块补充单元测试"]),
            dict(users=["检查改动", "再测试一次离线同步"]),
            dict(title="Run the unit tests", users=["Test the changes and fix failures"]),
            dict(project="自动化测试平台", cwd=str(Path.home()/"testing-tools")),
        ]:
            with self.subTest(changes=changes):
                self.assertIsNone(reject_new(source(**changes),100))

    def test_explicit_probes_and_temporary_sessions_still_skip(self):
        for text in ["测试", "测试一下！", "临时测试会话", "连通性测试", "冒烟测试", "测试专用",
                     "test", "TEST 17", "Test Thread 17", "smoke-test", "请只回复 ok", "reply only pong"]:
            with self.subTest(text=text):
                self.assertEqual(reject_new(source(users=[text,"后续记录"]),100),"test")

    def test_candidates(self):
        self.assertIsNone(reject_new(source(),100))
        self.assertEqual(reject_new(source(created=99),100),"history")
        for kw in [dict(title="Test Thread 17"),dict(title="接口连通性测试"),
                   dict(users=["smoke-test"]),dict(users=["仅回复 ok"]),dict(project="acp-probe"),
                   dict(users=["ping"]),dict(cwd=str(Path.home()/"tmp-TEST2")),
                   dict(users=["你好"]),dict(title=""),dict(users=[])]:
            self.assertIsNotNone(reject_new(source(**kw),100))
    def test_prefix(self):
        row=source(users=["第一条","第二条"])
        self.assertEqual(compare(row,["第一条","第二条"]),"matched")
        self.assertEqual(compare(row,["第一条"]),"pending")
        for divergent in [[],["第二条"],["新分支"],["第一条","第三条"]]:
            self.assertEqual(compare(row,divergent),"review")
    def test_idle(self):
        self.assertFalse(stable(source(),111))
        self.assertTrue(stable(source(),180))
        self.assertFalse(stable(source(ready=False),500))
        for j in [None,dict(status="idle",waitingOn=1),dict(status="running"),
                  dict(status="closed",archivedAt=1),dict(status="initializing")]:
            self.assertFalse(available(j))
        self.assertTrue(available(dict(status="idle",waitingOn=0)))

if __name__=="__main__":
    unittest.main()
