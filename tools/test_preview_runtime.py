import hashlib
from pathlib import Path
import subprocess
import sys
import sysconfig
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import preview_runtime as preview


def source(path):
    return path.as_uri(), hashlib.sha256(path.read_bytes()).hexdigest()


class PreviewRuntime(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="preview installer ")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.base = self.root / "preview-runtime"
        msi, archive = self.root / "office.msi", self.root / "lessmsi.zip"
        msi.write_bytes(b"offline installer fixture")
        with zipfile.ZipFile(archive, "w") as z:
            z.writestr("lessmsi.exe", b"offline extractor")
        self.enterContext(patch.object(preview, "OFFICE", source(msi)))
        self.enterContext(patch.object(preview, "LESSMSI", source(archive)))

    def test_check_does_not_install_and_incomplete_data_is_preserved(self):
        with self.assertRaisesRegex(ValueError, "missing"):
            preview.check(self.base)
        self.assertFalse(self.base.exists())
        self.base.mkdir()
        original = self.base / "original"
        original.write_bytes(b"unchanged")
        with self.assertRaisesRegex(ValueError, "not replaced"):
            preview.install(self.base)
        self.assertEqual(original.read_bytes(), b"unchanged")
        self.assertEqual(list(self.base.iterdir()), [original])

    def test_bad_checksum_stops_before_any_install(self):
        for name in ("office.msi", "lessmsi.zip"):
            with self.subTest(name=name):
                target = self.root / name
                saved = target.read_bytes()
                target.write_bytes(b"tampered")
                with self.assertRaisesRegex(ValueError, "SHA-256"):
                    preview.install(self.base)
                self.assertFalse(self.base.exists())
                self.assertEqual(list(self.root.glob("px-*")), [])
                target.write_bytes(saved)

    def test_staged_install_and_reuse(self):
        calls = []
        run = subprocess.run

        def touch(root, files):
            for name in files:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"fixture")

        def build(args, **kwargs):
            if Path(args[0]).name.lower() in ("whoami.exe", "icacls.exe"):
                return run(args, **kwargs)
            self.assertFalse(self.base.exists())
            calls.append(args)
            if args[0] == sys.executable:
                self.assertEqual(args[1:6], ["-m", "pip", "install", "--only-binary=:all:", "--target"])
                self.assertEqual(tuple(args[7:]), preview.WHEELS)
                touch(args[6], ["pypdfium2_raw/pdfium.dll", "PIL/_imaging" + sysconfig.get_config_var("EXT_SUFFIX"),
                                "imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v7.1.exe",
                                "pypdfium2-5.16.0.dist-info/METADATA", "pillow-13.0.0.dist-info/METADATA",
                                "imageio_ffmpeg-0.6.0.dist-info/METADATA"])
            else:
                self.assertEqual(args[0].name, "lessmsi.exe")
                self.assertEqual(args[0].read_bytes(), b"offline extractor")
                self.assertEqual(args[1], "x")
                self.assertEqual(args[2].read_bytes(), b"offline installer fixture")
                self.assertTrue(Path(args[3]).is_absolute() and args[3].endswith("\\"))
                touch(Path(args[3]) / "SourceDir/LibreOffice/program",
                      ["soffice.com", "soffice.bin", "python.exe", "uno.py", "pyuno.pyd", "mergedlo.dll"])

        with patch.object(preview.subprocess, "run", side_effect=build):
            preview.install(self.base)
            preview.check(self.base)
            preview.install(self.base)
        self.assertEqual(len(calls), 2)
        self.assertEqual(list(self.root.glob("px-*")), [])
        self.assertEqual(sorted(f.name for f in self.base.iterdir()), ["LibreOffice", "python"])
