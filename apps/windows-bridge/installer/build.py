"""Build a per-user x64 installer with Python 3.11+ and NSIS 3.11+."""

import argparse
import hashlib
import os
from pathlib import Path, PureWindowsPath
import re
import subprocess
import tempfile


def validate(value):
    text = str(value)
    if any(c in text for c in '"\n\r\t') or "${" in text:
        raise ValueError(f"Unsupported NSIS path: {text}")
    return text


def win(path):
    return validate(PureWindowsPath(path)).replace("$", "$$")


def inventory(src):
    seen = {"uninstall.exe"}
    folders = {}
    total = 0
    for path in sorted(src.rglob("*")):
        item = path.relative_to(src)
        key = str(item).casefold()
        if key in seen:
            raise ValueError(f"Duplicate or reserved filename: {item}")
        seen.add(key)
        if (
            path.is_symlink()
            or (hasattr(path, "is_junction") and path.is_junction())
            or path.name.endswith((".", " "))
            or any(c in path.name for c in '<>:"\\|?*')
            or PureWindowsPath(path.name).is_reserved()
        ):
            raise ValueError(f"Invalid Windows path: {item}")
        if path.is_file():
            folders.setdefault(item.parent, []).append(item)
            total += path.stat().st_size
        elif not path.is_dir():
            raise ValueError(f"Invalid file type: {item}")
    return folders, total


def file_commands(src, folders):
    install, remove, dirs = [], [], set()
    for folder, entries in sorted(folders.items()):
        if folder != Path("."):
            dirs.add(folder)
            dirs.update(p for p in folder.parents if p != Path("."))
        suffix = "" if folder == Path(".") else "\\" + win(folder)
        install.append(f'SetOutPath "$INSTDIR{suffix}"')
        for item in entries:
            install.append(f'File "/oname={win(item.name)}" "{validate(src / item)}"')
            remove.append(f'Delete "$INSTDIR\\{win(item)}"')
    remove.append("IfErrors inuse")
    for folder in sorted(dirs, key=lambda p: (-len(p.parts), str(p))):
        remove.append(f'RMDir "$INSTDIR\\{win(folder)}"')
    remove.append("ClearErrors")
    return install, remove


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("payload", type=Path, help="Assembled program directory containing Bridge.exe")
    parser.add_argument("outfile", type=Path, help="Destination installer .exe outside the payload")
    parser.add_argument("--version", default="0.3.0")
    parser.add_argument("--icon", required=True, type=Path, help="Windows .ico file")
    parser.add_argument("--art", required=True, type=Path, help="164 x 314 BMP rendered from art.svg")
    args = parser.parse_args()
    src = args.payload.resolve(strict=True)
    out = args.outfile.resolve()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", args.version):
        parser.error("Expected MAJOR.MINOR.PATCH")
    if not (src / "Bridge.exe").is_file():
        parser.error("Bridge.exe is missing from the payload root")
    if src in out.parents or out.suffix.lower() != ".exe":
        parser.error("Expected an .exe destination outside the payload")
    folders, total = inventory(src)
    install, remove = file_commands(src, folders)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        for name, lines in [("install.nsh", install), ("delete.nsh", remove)]:
            (work / name).write_text("\n".join(lines) + "\n", encoding="utf-8-sig")
        defines = {
            "OUTPUT": validate(out),
            "VERSION": args.version,
            "ICON": validate(args.icon.resolve(strict=True)),
            "ART": validate(args.art.resolve(strict=True)),
            "KIB": (total + 1023) // 1024,
            "INSTALL": validate(work / "install.nsh"),
            "DELETE": validate(work / "delete.nsh"),
        }
        flag = "/" if os.name == "nt" else "-"
        subprocess.run(
            [
                os.environ.get("MAKENSIS", "makensis"),
                flag + "V2",
                flag + "WX",
                flag + "INPUTCHARSET",
                "UTF8",
                *(f"{flag}D{key}={value}" for key, value in defines.items()),
                str(Path(__file__).resolve().with_name("bridge.nsi")),
            ],
            check=True,
        )
    count = sum(map(len, folders.values()))
    print(f"{count} program files, {total:,} bytes before compression")
    with out.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    print(f"{out} ({out.stat().st_size:,} bytes) SHA256 {digest}")


if __name__ == "__main__":
    main()
