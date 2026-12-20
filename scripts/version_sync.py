#!/usr/bin/env python3
"""Keep rNotepad's version in Cargo.toml, Cargo.lock and CHANGELOG in sync.

Usage:
  python scripts/version_sync.py --check
  python scripts/version_sync.py --set 0.2.36
  python scripts/version_sync.py --check --check-exe
"""
import argparse
import datetime
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CARGO_TOML = ROOT / "Cargo.toml"
CARGO_LOCK = ROOT / "Cargo.lock"
CHANGELOG = ROOT / "CHANGELOG.md"
SEMVER = re.compile(r"^\d+\.\d+\.\d+$")


def read(path):
    return path.read_text(encoding="utf-8")


def write(path, text):
    path.write_text(text, encoding="utf-8", newline="\n")


def cargo_toml_version(text):
    m = re.search(r'(?ms)^\[package\]\s*.*?^version\s*=\s*"([^"]+)"', text)
    return m.group(1) if m else None


def set_cargo_toml_version(text, version):
    return re.sub(
        r'(?ms)(^\[package\]\s*.*?^version\s*=\s*")([^"]+)(")',
        lambda m: m.group(1) + version + m.group(3),
        text,
        count=1,
    )


def cargo_lock_version(text):
    m = re.search(r'(?ms)^\[\[package\]\]\s*\nname = "(?i:rnotepad)"\s*\nversion = "([^"]+)"', text)
    return m.group(1) if m else None


def set_cargo_lock_version(text, version):
    return re.sub(
        r'(?ms)(^\[\[package\]\]\s*\nname = "(?i:rnotepad)"\s*\nversion = ")([^"]+)(")',
        lambda m: m.group(1) + version + m.group(3),
        text,
        count=1,
    )


def changelog_versions(text):
    return re.findall(r"(?m)^##\s+v([0-9]+\.[0-9]+\.[0-9]+)\b", text)


def exe_version(path):
    try:
        out = subprocess.run(
            [
                "powershell", "-NoProfile", "-Command",
                f"(Get-Item -LiteralPath '{path}').VersionInfo.FileVersion",
            ],
            capture_output=True, text=True, timeout=20,
        )
    except Exception as exc:  # pragma: no cover - Windows helper
        return f"error: {exc}"
    if out.returncode != 0:
        return "error: " + (out.stderr or out.stdout).strip()
    return out.stdout.strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--set", dest="new_version", help="update Cargo.toml and Cargo.lock to this version")
    ap.add_argument("--check", action="store_true", help="verify versions are consistent (default)")
    ap.add_argument("--check-exe", action="store_true", help="also verify dist/rNotepad.exe FileVersion")
    args = ap.parse_args()

    toml_text = read(CARGO_TOML)
    lock_text = read(CARGO_LOCK)
    changelog_text = read(CHANGELOG)
    toml_ver = cargo_toml_version(toml_text)
    lock_ver = cargo_lock_version(lock_text)
    cl_versions = changelog_versions(changelog_text)
    cl_top = cl_versions[0] if cl_versions else None

    if args.new_version:
        ver = args.new_version.strip()
        if not SEMVER.match(ver):
            print("invalid version (expected X.Y.Z):", ver)
            return 2
        if not toml_ver or not lock_ver:
            print("could not locate package version in Cargo.toml / Cargo.lock")
            return 2
        new_toml = set_cargo_toml_version(toml_text, ver)
        new_lock = set_cargo_lock_version(lock_text, ver)
        if new_toml == toml_text and toml_ver != ver:
            print("failed to update Cargo.toml")
            return 2
        if new_lock == lock_text and lock_ver != ver:
            print("failed to update Cargo.lock")
            return 2
        write(CARGO_TOML, new_toml)
        write(CARGO_LOCK, new_lock)
        toml_ver = lock_ver = ver
        if cl_top != ver:
            today = datetime.date.today().isoformat()
            print(f"updated Cargo.toml/Cargo.lock to {ver}")
            print(f"CHANGELOG top is v{cl_top}; add '## v{ver} — {today}' with the release notes.")
            return 1
        print(f"updated Cargo.toml/Cargo.lock/CHANGELOG to {ver}")
        return 0

    ok = True
    print(f"Cargo.toml: {toml_ver}")
    print(f"Cargo.lock: {lock_ver}")
    print(f"CHANGELOG top: {cl_top}")
    if not toml_ver or toml_ver != lock_ver or toml_ver != cl_top:
        print("version mismatch")
        ok = False
    if args.check_exe:
        exe = ROOT / "dist" / "rNotepad.exe"
        if not exe.exists():
            print("dist/rNotepad.exe not found")
            ok = False
        else:
            fv = exe_version(exe)
            print(f"dist/rNotepad.exe FileVersion: {fv}")
            if not fv.startswith(str(toml_ver)):
                print("exe FileVersion mismatch")
                ok = False
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
