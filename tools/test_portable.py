import argparse
from pathlib import Path
import tempfile
import unittest

from portable import SIDE, deploy, read, save, routes
from background import sync_script, upgrade_sync


class Installer(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.config = self.home/"config.json"

    def test_install_upgrade_rollback_uninstall(self):
        base = {"version":1,"pluginsEnabled":True,"plugins":{"other":{"enabled":True}},
                "daemon":{"listen":"127.0.0.1:16787"}}
        save(self.config,base)
        db = self.home/"paseo.db"
        db.write_bytes(b"untouched")
        deploy(self.home,"install")
        first = read(self.config)
        side = Path(first["plugins"][SIDE]["path"])
        self.assertEqual(sync_script(self.home),side.parent/"sync/sync.py")
        self.assertTrue(sync_script(self.home).is_file())
        self.assertTrue((side.parent/"node_modules/@getpaseo/client/package.json").is_file())
        self.assertNotIn("host-example",(side/"shared/project-links.ts").read_text())
        deploy(self.home,"install")
        self.assertNotEqual(read(self.config),first)
        deploy(self.home,"rollback")
        self.assertEqual(read(self.config),first)
        deploy(self.home,"uninstall")
        self.assertEqual(read(self.config),base)
        self.assertEqual(db.read_bytes(),b"untouched")

    def test_fresh_and_conflict(self):
        deploy(self.home,"install")
        cfg=read(self.config)
        cfg["plugins"][SIDE]["enabled"]=False
        save(self.config,cfg)
        with self.assertRaises(ValueError):
            deploy(self.home,"rollback")
        self.assertEqual(read(self.config),cfg)
        with self.assertRaises(ValueError):
            sync_script(self.home)

    def test_unknown_worker_is_not_replaced(self):
        script = self.home/"sync.py"
        script.write_text("# custom worker")
        (self.home/"codex-history.cjs").write_text("# custom reader")
        with self.assertRaises(ValueError):
            upgrade_sync(self.home, Path(__file__).resolve().parents[1]/"sync/sync.py")
        self.assertEqual(script.read_text(),"# custom worker")

    def test_host_commands(self):
        def run(action,**opts):
            routes(self.home,argparse.Namespace(action=action,id="B",**opts))
            return read(self.home/"paseo-x/hosts.json")["peers"]
        self.assertFalse(run("add",label="Remote",ssh="pc",share=False)[0]["share"])
        self.assertEqual(run("rename",label="Studio")[0]["label"],"Studio")
        self.assertTrue(run("share",mode="on")[0]["share"])
        self.assertEqual(run("remove"),[])
