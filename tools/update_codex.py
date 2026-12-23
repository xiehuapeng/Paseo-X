"""Opt in to idle release for an existing Windows PaseoSetup Codex launcher."""
import argparse
import hashlib
import os
from pathlib import Path

from background import read, replace_worker_file

LEGACY_SHA = "772941497be63928943741326df667204099be300edc0bf04676d4ddb21e58a1"


def digest(script):
    # Git for Windows may export a checkout and a release ZIP with different line endings.
    return hashlib.sha256(script.replace(b"\r\n", b"\n")).hexdigest()


def update(home, directory, source, action):
    command = read(home/"config.json").get("agents", {}).get("providers", {}).get("codex", {}).get("command")
    batch = directory/"codex.cmd"
    launch = directory/"launch.cjs"
    idle = directory/"idle.cjs"
    backup = directory/"backups/before-x6/launch.cjs"
    if not isinstance(command, list) or not command:
        raise ValueError("No PaseoSetup Codex launcher configured")
    if Path(command[0]) == batch:
        if '"%~dp0launch.cjs"' not in batch.read_text("utf-8-sig"):
            raise ValueError("Check the custom codex.cmd before updating")
    elif len(command) < 2 or Path(command[0]).name.lower() not in {"node", "node.exe"} or Path(command[1]) != launch:
        raise ValueError("This provider does not use the PaseoSetup Codex launcher")

    current = launch.read_bytes()
    incoming = (source/"launch.cjs").read_bytes()
    helper = (source/"idle.cjs").read_bytes()
    installed = digest(current) == digest(incoming)
    if idle.exists() and digest(idle.read_bytes()) != digest(helper):
        raise ValueError("Custom idle.cjs found. Review local changes first.")
    if installed and not idle.exists():
        raise ValueError("The installed launcher is missing idle.cjs")
    if not installed and digest(current) != LEGACY_SHA:
        raise ValueError("Unknown launch.cjs. Review local changes first.")
    if installed and action != "rollback":
        return "x.6 launcher installed"
    if not installed and action != "install":
        return "Original launcher installed"

    if action == "rollback":
        original = backup.read_bytes()
        if digest(original) != LEGACY_SHA:
            raise ValueError("Check the original launcher backup")
        replace_worker_file(launch, original)
        idle.unlink()
        return "Original launcher restored"

    backup.parent.mkdir(parents=True, exist_ok=True)
    if not backup.exists():
        backup.write_bytes(current)
    if backup.read_bytes() != current:
        raise ValueError("Check the existing launcher backup")
    # New launches can require the helper as soon as the launcher is replaced.
    replace_worker_file(idle, helper)
    replace_worker_file(launch, incoming)
    return "Updated for newly started Codex launchers"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["check", "install", "rollback"])
    args = parser.parse_args()
    home = Path(os.environ.get("PASEO_HOME", Path.home()/".paseo"))
    directory = Path(os.environ["LOCALAPPDATA"])/"PaseoSetup/codex"
    source = Path(__file__).resolve().parents[1]/"codex"
    print(update(home, directory, source, args.action))
