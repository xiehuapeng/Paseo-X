"""Offline renderer checks. Set PASEO_TEST_SOFFICE to test local Office conversion."""
import base64
from concurrent.futures import ThreadPoolExecutor
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from PIL import Image


class Preview(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="预览 测试-")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.cache = self.root/"pages"

    def request(self, path, kind="info", **params):
        request = dict(path=str(path), cache=str(self.cache), kind=kind,
                       soffice=os.environ.get("PASEO_TEST_SOFFICE"), **params)
        job = subprocess.run([sys.executable, "-B", "-X", "utf8", Path(__file__).with_name("render.py")],
                             input=json.dumps(request), text=True, encoding="utf8", timeout=90,
                             capture_output=True, check=True)
        self.assertLess(len(job.stdout), 2 * 1024 * 1024)
        return json.loads(job.stdout)

    def decode(self, result):
        self.assertNotIn("error", result)
        image = Image.open(io.BytesIO(base64.b64decode(result["image"].split(",")[1])))
        self.assertEqual(image.size, (result["width"], result["height"]))
        return image

    def test_pdf_page_selection(self):
        pdf = self.root/"预览.pdf"
        Image.new("RGB", (300, 180), "red").save(
            pdf, save_all=True, append_images=[Image.new("RGB", (180, 300), "blue")])
        self.assertEqual(self.request(pdf), {"pages": 2})
        a = self.decode(self.request(pdf, "thumb", page=1, width=100))
        b = self.decode(self.request(pdf, "page", page=2, width=120))
        self.assertGreater(a.getpixel((2, 2))[0], 240)
        self.assertGreater(b.getpixel((2, 2))[2], 240)
        self.assertEqual(a.width, 100)
        self.assertEqual(b.width, 120)
        for page in (0, 3):
            self.assertIn("error", self.request(pdf, "page", page=page))
        self.assertFalse(self.cache.exists())

    def test_picture_thumbnail_and_size_limit(self):
        image = self.root/"图片.png"
        Image.new("RGBA", (1600, 800), (0, 0, 0, 0)).save(image)
        thumb = self.decode(self.request(image, "thumb"))
        self.assertEqual(thumb.size, (240, 120))
        self.assertEqual(thumb.getpixel((0, 0)), (255, 255, 255))
        Image.effect_noise((1800, 1800), 110).save(image)
        self.decode(self.request(image, "page", width=1800))

    def test_unknown_and_damaged_file_errors_are_private(self):
        for name in ["example.pdf", "example.exe", "example.png"]:
            path = self.root/name
            path.write_bytes(b"private sample")
            error = self.request(path, "page")["error"]
            self.assertNotIn(name, error)
            self.assertNotIn("private", error)

    @unittest.skipUnless(os.getenv("PASEO_TEST_SOFFICE"), "requires LibreOffice on Windows")
    def test_office_in_parallel(self):
        # Optional test fixtures only. The renderer never imports these libraries.
        from docx import Document
        from openpyxl import Workbook
        from pptx import Presentation

        doc = Document()
        doc.add_paragraph("First page")
        doc.add_page_break()
        doc.add_paragraph("第二页")
        book = Workbook()
        book.active["A1"] = "指标"
        book.active["B1"] = 100
        deck = Presentation()
        for title in ("开始", "结束"):
            deck.slides.add_slide(deck.slide_layouts[0]).shapes.title.text = title
        for ext, obj, count in [("pptx", deck, 2), ("docx", doc, 2), ("xlsx", book, 1)]:
            with self.subTest(extension=ext):
                path = self.root/("带 空格." + ext)
                obj.save(path)
                original = path.read_bytes()
                self.cache = self.root/ext/("x"*52)/"paseo-x"/"preview-cache"/("f"*64)
                with ThreadPoolExecutor(max_workers=2) as pool:
                    results = list(pool.map(lambda kind: self.request(path, kind), ("info", "thumb")))
                self.assertEqual(results[0], {"pages": count})
                self.decode(results[1])
                target = self.cache/"document.pdf"
                changed = target.stat().st_mtime_ns
                self.decode(self.request(path, "page", page=count))
                self.assertEqual(changed, target.stat().st_mtime_ns)
                self.assertEqual(path.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
