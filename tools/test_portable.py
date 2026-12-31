import argparse
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from portable import SIDE, USAGE, PREVIEW, SRC, VERSION, deploy, main, read, save, routes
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
        preview = Path(first["plugins"][PREVIEW]["path"])
        self.assertEqual(preview, side.parent/PREVIEW)
        self.assertTrue(first["plugins"][PREVIEW]["enabled"])
        for file in ("paseo-plugin.json","index.client.tsx","index.server.ts","worker/office.py","worker/render.py"):
            self.assertTrue((preview/file).is_file(), file)
        self.assertEqual((preview/"worker/python-path.txt").read_text("utf8"),sys.executable)
        for file in ("acp/bridge.cjs","acp/doubao.cjs","sync/doubao_reader.py","sync/doubao_projects.py","sync/doubao-history.cjs"):
            self.assertTrue((side.parent/file).is_file(), file)
        self.assertEqual((side.parent/"sync/python-path.txt").read_text("utf8"),sys.executable)
        for file in ("node_modules","tests","worker/vendor","worker/__pycache__","worker/test_render.py"):
            self.assertFalse((preview/file).exists(), file)
        current = read(self.home/"paseo-x/install.json")[-1]
        self.assertEqual(current["version"], VERSION)
        self.assertIsNone(current["before"][PREVIEW])
        self.assertEqual(current["after"][PREVIEW], first["plugins"][PREVIEW])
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

    def test_upgrade_from_x6_and_restore(self):
        plugins = {name:dict(path=str(self.home/"old"/name),source="directory",enabled=True)
                   for name in (SIDE, USAGE)}
        cfg = dict(version=1,pluginsEnabled=True,plugins=plugins)
        state = self.home/"paseo-x/install.json"
        history = [dict(version="0.22.1-x.6",after=plugins,before=dict.fromkeys(plugins),enabled=None)]
        save(self.config,cfg)
        save(state,history)
        deploy(self.home,"install")
        self.assertIn(PREVIEW, read(self.config)["plugins"])
        deploy(self.home,"rollback")
        self.assertEqual(read(self.config),cfg)
        self.assertEqual(read(state),history)
        deploy(self.home,"uninstall")
        self.assertEqual(read(self.config),{"version":1})

    def test_runtime_dispatch_is_independent(self):
        for mode in ("check","install"):
            args = ["portable.py","--home",str(self.home),"preview-runtime",mode]
            with patch.object(sys,"argv",args), patch("portable.subprocess.run") as run:
                run.return_value.returncode = 0
                main()
                run.assert_called_once_with([sys.executable,"-B","-X","utf8",SRC/"tools/preview_runtime.py",mode])
        self.assertFalse(self.config.exists())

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

    def test_identical_worker_with_windows_line_endings_is_unchanged(self):
        source = SRC/"sync/sync.py"
        for name in ("sync.py","codex-history.cjs","codex_reader.py","agy_reader.py"):
            incoming = source.with_name(name).read_bytes()
            self.home.joinpath(name).write_bytes(incoming.replace(b"\r\n",b"\n").replace(b"\n",b"\r\n"))
        upgrade_sync(self.home, source)
        self.assertFalse((self.home/"backups").exists())
        for name in ("doubao_projects.py","doubao_reader.py","doubao-history.cjs"):
            self.assertEqual((self.home/name).read_bytes(),source.with_name(name).read_bytes())
        (self.home/"doubao_projects.py").write_text("# local version")
        with self.assertRaises(ValueError):
            upgrade_sync(self.home,source)
        self.assertEqual((self.home/"doubao_projects.py").read_text(),"# local version")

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
