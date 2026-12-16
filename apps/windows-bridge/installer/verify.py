"""Stream an NSIS installer through 7-Zip and verify the complete program file set."""

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("payload", type=Path)
    parser.add_argument("installer", type=Path)
    args = parser.parse_args()
    seven = os.environ.get("SEVENZIP") or shutil.which("7zz") or "7z"
    expected = {
        f.relative_to(args.payload).as_posix(): f
        for f in args.payload.rglob("*")
        if f.is_file()
    }
    installer = args.installer.resolve(strict=True)
    listing = subprocess.check_output(
        [seven, "l", "-tnsis", "-slt", "-sccUTF-8", installer], encoding="utf-8"
    )
    with installer.open("rb") as stream:
        stream.seek(0x3C)
        stream.seek(int.from_bytes(stream.read(4), "little"))
        if stream.read(6) != b"PE\0\0\x64\x86":
            raise ValueError("Expected a Windows x64 installer")
    files = [
        line[7:].replace("\\", "/")
        for line in listing.split("----------\n")[-1].splitlines()
        if line.startswith("Path = ") and not line.startswith("Path = $PLUGINSDIR")
    ]
    if "Uninstall.exe" in files:
        uninstaller = subprocess.check_output(
            [seven, "x", installer, "-so", "-tnsis", "Uninstall.exe"]
        )
        if not uninstaller.startswith(b"MZ"):
            raise ValueError("Invalid NSIS uninstaller")
        files.remove("Uninstall.exe")
        print("NSIS uninstaller SHA256", hashlib.sha256(uninstaller).hexdigest())
    if not files or len(files) != len(expected) or set(files) != set(expected):
        raise ValueError(f"Unexpected or missing payload entries: {set(files) ^ set(expected)}")
    length = 0
    command = [seven, "x", installer, "-so", "-tnsis", "-x!$PLUGINSDIR/*", "-x!Uninstall.exe"]
    with subprocess.Popen(command, stdout=subprocess.PIPE) as proc:
        for name in files:
            with expected[name].open("rb") as file:
                while chunk := file.read(1 << 20):
                    if proc.stdout.read(len(chunk)) != chunk:
                        raise ValueError(f"Installer mismatch: {name}")
                    length += len(chunk)
        if proc.stdout.read(1) or proc.wait() != 0:
            raise ValueError("Unexpected trailing bytes or extraction failure")
    print(f"{len(files)} payload files verified byte for byte ({length:,} bytes)")


if __name__ == "__main__":
    main()
