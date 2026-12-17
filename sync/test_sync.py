import unittest
from pathlib import Path
from sync import reject_new,compare,stable,available

def source(**fields):
    return dict(dict(title="汇总交付进度",project="交付",cwd=str(Path.home()),
        created=100,users=["请整理这周的项目记录"],ready=True,updated=110),**fields)

class Tests(unittest.TestCase):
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
