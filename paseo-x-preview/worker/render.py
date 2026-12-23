"""Render one page on the file's host. Only JSON travels over stdio."""
import base64
from contextlib import closing
import io
import json
import msvcrt
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).with_name("vendor")))

OFFICE = {
    ".doc": "writer", ".docx": "writer", ".odt": "writer",
    ".xls": "calc", ".xlsx": "calc", ".ods": "calc",
    ".ppt": "impress", ".pptx": "impress", ".odp": "impress",
}
IMAGES = {".png", ".jpeg", ".jpg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".avif"}


class PreviewError(Exception):
    pass


def convert(soffice, source, work, profile):
    python = soffice.with_name("python.exe")
    if not (soffice.is_file() and python.is_file()):
        raise PreviewError("主机尚未安装完整的 LibreOffice 预览组件")
    # Neither the profile nor LibreOffice's side files belong in the user's workspace.
    copied = work / ("input" + source.suffix.lower())
    shutil.copyfile(source, copied)
    pipe = "pipe,name=px_" + uuid4().hex + ";urp;StarOffice.ComponentContext"
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("PYTHON")}
    env.update(TMP=str(profile), TEMP=str(profile),
               SAL_DISABLE_OPENCL="1", SAL_DISABLESKIA="1", SAL_DISABLEGL="1")
    opts = dict(cwd=work, env=env, creationflags=subprocess.CREATE_NO_WINDOW,
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    office = subprocess.Popen([
        soffice, "-env:UserInstallation=" + (profile/"user-data").as_uri(),
        "--headless", "--nologo", "--norestore", "--nofirststartwizard", "--nodefault",
        "--accept=" + pipe
    ], **opts)
    try:
        exporter = subprocess.run([
            python, "-B", "-s", Path(__file__).with_name("office.py").resolve(),
            pipe, copied.as_uri(), (work/"output.pdf").as_uri(), OFFICE[copied.suffix] + "_pdf_Export"
        ], **opts, timeout=62)
        if exporter.returncode == 75:
            code = office.poll()
            if code is not None:
                raise PreviewError(f"预览进程提前退出（代码 {code}）")
            raise PreviewError("预览进程启动超时，请稍后重试")
        exporter.check_returncode()
    finally:
        try:
            office.wait(timeout=4)
        except subprocess.TimeoutExpired:
            # The disposable headless instance alone may hang on a damaged input.
            subprocess.run([Path(os.environ["SYSTEMROOT"])/"System32/taskkill.exe",
                            "/PID", str(office.pid), "/T", "/F"], **opts, timeout=4)
            office.wait(timeout=2)


def office_pdf(source, cache, soffice):
    cache.mkdir(parents=True, exist_ok=True)
    output = cache / "document.pdf"
    if output.exists():
        return output
    deadline = time.monotonic() + 70
    with (cache/"convert.lock").open("a+b") as lock:
        while True:
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if time.monotonic() > deadline:
                    raise PreviewError("文档正在转换，请稍后重试")
                time.sleep(0.25)
        if not output.exists():
            # UNO adds long registry names. Keeping profiles under the cache hash
            # can exceed Windows path limits before the pipe even starts.
            scratch = Path(os.environ["LOCALAPPDATA"])/"PaseoSetup/Paseo-X/preview-runtime/tmp"
            scratch.mkdir(parents=True, exist_ok=True)
            with (tempfile.TemporaryDirectory(dir=cache, ignore_cleanup_errors=True) as tmp,
                  tempfile.TemporaryDirectory(dir=scratch, ignore_cleanup_errors=True) as short):
                work = Path(tmp)
                convert(soffice, source, work, Path(short))
                result = work/"output.pdf"
                with result.open("rb") as stream:
                    if stream.read(5) != b"%PDF-":
                        raise PreviewError("文档转换失败")
                result.replace(output)
    return output


def picture(image, pages, photo=False):
    from PIL import Image
    if image.has_transparency_data:
        rgba = image.convert("RGBA")
        image = Image.new("RGB", rgba.size, "white")
        image.paste(rgba, mask=rgba.getchannel("A"))
    elif image.mode != "RGB":
        image = image.convert("RGB")
    # Keep the base64 envelope itself under 2 MiB, even on photo-heavy slides.
    for fmt, quality in ([("PNG", 0)] if not photo else []) + [("JPEG", 90), ("JPEG", 76), ("JPEG", 65)]:
        if quality == 65:
            image.thumbnail((1200, 1600), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        image.save(buf, format=fmt, quality=quality)
        if buf.tell() < 1_500_000:
            encoded = base64.b64encode(buf.getvalue()).decode("ascii")
            return dict(pages=pages, width=image.width, height=image.height,
                        image=f"data:image/{fmt.lower()};base64,{encoded}")
    raise PreviewError("页面过大，请降低预览分辨率")


def render(request):
    from PIL import Image, ImageOps
    source = Path(request["path"])
    ext = source.suffix.lower()
    kind = request["kind"]
    page = request.get("page", 1)
    thumb = kind == "thumb"
    width = min(request.get("width", 240 if thumb else 1440), 512 if thumb else 2400)
    height = 640 if thumb else 3200
    if ext in IMAGES:
        with Image.open(source) as image:
            if kind == "info":
                return dict(pages=1)
            if page != 1:
                raise PreviewError("页码超出范围")
            image.thumbnail((width, height), Image.Resampling.LANCZOS)
            return picture(ImageOps.exif_transpose(image), 1, photo=ext not in {".png", ".gif"})
    if ext not in OFFICE and ext != ".pdf":
        raise PreviewError("暂不支持此文件类型")
    import pypdfium2 as pdf
    if ext in OFFICE:
        source = office_pdf(source, Path(request["cache"]).resolve(), Path(request.get("soffice") or "soffice.com"))
    try:
        with pdf.PdfDocument(source) as doc:
            if kind == "info":
                return dict(pages=len(doc))
            if not 1 <= page <= len(doc):
                raise PreviewError("页码超出范围")
            with closing(doc[page-1]) as item:
                w, h = item.get_size()
                with closing(item.render(scale=min(width/w, height/h))) as bitmap:
                    return picture(bitmap.to_pil(), len(doc))
    except pdf.PdfiumError:
        raise PreviewError("无法读取 PDF，请检查文件是否加密或损坏")


def main():
    try:
        result = render(json.load(sys.stdin))
    except PreviewError as exc:
        result = dict(pages=0, error=str(exc))
    except ImportError:
        result = dict(pages=0, error="主机尚未安装预览依赖")
    except subprocess.TimeoutExpired:
        result = dict(pages=0, error="文档转换超时")
    except subprocess.CalledProcessError:
        result = dict(pages=0, error="文档转换失败，请检查文件是否加密或损坏")
    except Exception:
        result = dict(pages=0, error="无法读取此文件，请下载后查看")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
