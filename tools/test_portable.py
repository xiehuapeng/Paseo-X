import argparse
import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from portable import SIDE, deploy, read, save, routes
from background import sync_script, upgrade_sync
from update_codex import update


class Installer(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.config = self.home/"config.json"

    def test_install_upgrade_rollback_uninstall(self):
        base = {"version":1,"pluginsEnabled":True,"plugins":{"other":{"enabled":True}},
                "agents":{"providers":{"codex":{"command":["codex.exe"]}}},
                "daemon":{"listen":"127.0.0.1:16787"}}
        save(self.config,base)
        db = self.home/"paseo.db"
        db.write_bytes(b"untouched")
        deploy(self.home,"install")
        first = read(self.config)
        self.assertEqual(first["agents"], base["agents"])
        side = Path(first["plugins"][SIDE]["path"])
        self.assertEqual(sync_script(self.home),side.parent/"sync/sync.py")
        self.assertTrue(sync_script(self.home).is_file())
        self.assertTrue((side.parent/"sync/release.py").is_file())
        self.assertTrue((side/"client/release.tsx").is_file())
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


class CodexLauncher(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.directory = self.home/"PaseoSetup/codex"
        self.directory.mkdir(parents=True)
        self.source = self.home/"kit"
        self.source.mkdir()
        self.launch = self.directory/"launch.cjs"
        self.idle = self.directory/"idle.cjs"
        self.backup = self.directory/"backups/before-x6/launch.cjs"
        self.batch = self.directory/"codex.cmd"
        self.batch.write_text('node "%~dp0launch.cjs" "codex.exe" %*')
        self.config = self.home/"config.json"
        save(self.config, {"agents":{"providers":{"codex":{"command":[str(self.batch)]}}}})
        self.launch.write_bytes(b"old\r\n")
        (self.source/"launch.cjs").write_bytes(b"new")
        (self.source/"idle.cjs").write_bytes(b"helper")
        self.enterContext(patch("update_codex.LEGACY_SHA",hashlib.sha256(b"old\n").hexdigest()))

    def invoke(self, action):
        return update(self.home, self.directory, self.source, action)

    def test_explicit_update_and_rollback(self):
        original = self.config.read_bytes()
        self.invoke("check")
        self.assertFalse(self.backup.exists())
        self.assertFalse(self.idle.exists())
        self.invoke("install")
        self.invoke("install")
        self.assertEqual(self.launch.read_bytes(),b"new")
        self.assertEqual(self.idle.read_bytes(),b"helper")
        self.assertEqual(self.backup.read_bytes(),b"old\r\n")
        self.invoke("rollback")
        self.assertEqual(self.launch.read_bytes(),b"old\r\n")
        self.assertFalse(self.idle.exists())
        self.assertEqual(self.config.read_bytes(),original)

    def test_default_provider_and_custom_launchers_untouched(self):
        for target in (self.batch,self.launch,self.idle,self.config):
            before = target.read_bytes() if target.exists() else None
            custom = b'{"agents":{"providers":{"codex":{"command":["codex.exe"]}}}}' if target == self.config else b"custom"
            target.write_bytes(custom)
            with self.assertRaises(ValueError):
                self.invoke("install")
            self.assertEqual(target.read_bytes(),custom)
            self.assertFalse(self.backup.exists())
            if before is None:
                target.unlink()
            else:
                target.write_bytes(before)

    def test_rollback_checks_backup(self):
        self.invoke("install")
        self.backup.write_bytes(b"damaged")
        with self.assertRaises(ValueError):
            self.invoke("rollback")
        self.assertEqual(self.launch.read_bytes(),b"new")
        self.assertTrue(self.idle.exists())

    def test_git_archive_line_endings(self):
        for file in ("idle.cjs", "launch.cjs"):
            (self.source/file).write_bytes(b"code\n")
        self.invoke("install")
        for file in ("idle.cjs", "launch.cjs"):
            (self.source/file).write_bytes(b"code\r\n")
        self.assertEqual(self.invoke("check"), "x.6 launcher installed")
        self.invoke("rollback")
        self.assertEqual(self.launch.read_bytes(),b"old\r\n")
