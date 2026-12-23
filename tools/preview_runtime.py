"""Install the Windows preview runtime privately, without invoking Windows Installer."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import sysconfig
import tempfile
import urllib.request
import zipfile


OFFICE = (
    "https://download.documentfoundation.org/libreoffice/stable/26.8.4/win/x86_64/LibreOffice_26.8.4_Win_x86-64.msi",
    "ee44cbdb322e78eb730ccc4f6a3363443f71918b8ac7970dd3297a44da4588db",
)
LESSMSI = (
    "https://github.com/activescott/lessmsi/releases/download/v2.12.14/lessmsi-v2.12.14.zip",
    "450e99a0b081f12385a4543fbb3a59a2410822fee88979a7f59ced2cf52f823e",
)
WHEELS = ("pypdfium2==5.16.0", "Pillow==13.0.0", "imageio-ffmpeg==0.6.0")
PROGRAM = Path("LibreOffice/SourceDir/LibreOffice/program")


def check(base: Path):
    if not base.exists():
        raise ValueError("Preview runtime missing. Run python -B tools/preview_runtime.py install")
    files = [PROGRAM / name for name in
             ("soffice.com", "soffice.bin", "python.exe", "uno.py", "pyuno.pyd", "mergedlo.dll")]
    files.extend([
        Path("python/pypdfium2_raw/pdfium.dll"),
        Path("python/PIL") / ("_imaging" + sysconfig.get_config_var("EXT_SUFFIX")),
        Path("python/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v7.1.exe"),
    ])
    for wheel in WHEELS:
        name, version = wheel.split("==")
        package = name.lower().replace("-", "_")
        files.append(Path("python") / f"{package}-{version}.dist-info/METADATA")
    for file in files:
        if not (base / file).is_file():
            raise ValueError(f"Preview runtime incomplete or incompatible. Check {file}. Existing files were not replaced.")


def download(source, target):
    url, expected = source
    digest = hashlib.sha256()
    with urllib.request.urlopen(url, timeout=120) as response, target.open("xb") as dest:
        while chunk := response.read(1024 * 1024):
            digest.update(chunk)
            dest.write(chunk)
    if digest.hexdigest() != expected:
        raise ValueError(f"Unexpected SHA-256 for {target.name}")


def private_directory(path):
    system = Path(os.environ["SYSTEMROOT"]) / "System32"
    identity = subprocess.check_output([system / "whoami.exe", "/user", "/fo", "csv", "/nh"])
    sid = re.search(rb'"(S-1-[0-9-]+)"', identity).group(1).decode("ascii")
    subprocess.run([system / "icacls.exe", path, "/inheritance:r", "/grant:r",
                    f"*{sid}:(OI)(CI)F", "*S-1-5-18:(OI)(CI)F"], check=True, stdout=subprocess.DEVNULL)


def install(base: Path):
    if base.exists():
        return check(base)
    if sysconfig.get_platform() != "win-amd64":
        raise ValueError("Use Windows x64 with 64-bit Python")
    base.parent.mkdir(parents=True, exist_ok=True)
    # Stage beside the final location so no worker sees an incomplete runtime.
    with tempfile.TemporaryDirectory(dir=base.parent, prefix="px-") as work:
        stage = Path(work).resolve()
        private_directory(stage)
        runtime = stage / "runtime"
        runtime.mkdir()
        private_directory(runtime)
        msi, archive = stage / "office.msi", stage / "lessmsi.zip"
        download(OFFICE, msi)
        download(LESSMSI, archive)
        with zipfile.ZipFile(archive) as payload:
            payload.extractall(stage / "lessmsi")
        subprocess.run([sys.executable, "-m", "pip", "install", "--only-binary=:all:",
                        "--target", runtime / "python", *WHEELS], check=True)
        # lessmsi treats a directory without the trailing separator as a file selection.
        subprocess.run([stage / "lessmsi/lessmsi.exe", "x", msi, str(runtime / "LibreOffice") + "\\"],
                       cwd=stage, check=True, stdout=subprocess.DEVNULL)
        check(runtime)
        runtime.rename(base)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("check", "install"))
    args = parser.parse_args()
    base = Path(os.environ["LOCALAPPDATA"]) / "PaseoSetup/Paseo-X/preview-runtime"
    try:
        (install if args.action == "install" else check)(base)
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"Preview runtime: {exc}\n")
    print("Preview runtime ready (LibreOffice, PDFium, Pillow, FFmpeg)")
