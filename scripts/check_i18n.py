#!/usr/bin/env python3
"""Check UI translation coverage for ui/app/*.js + ui/index.html against ui/i18n.js."""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UI = ROOT / "ui"
APP_DIR = UI / "app"
HTML = UI / "index.html"
I18N = UI / "i18n.js"


def main():
    app = "\n".join(p.read_text(encoding="utf-8") for p in sorted(APP_DIR.glob("*.js")))
    html = HTML.read_text(encoding="utf-8")
    node = os.environ.get("NODE") or shutil.which("node")
    if not node:
        print("node executable not found (set NODE or add node to PATH)")
        return 1
    js = (
        "global.window = {};"
        f"require({json.dumps(I18N.as_posix())});"
        "console.log(JSON.stringify({en:Object.keys(window.__i18n.en),"
        "ja:Object.keys(window.__i18n.ja)}));"
    )
    out = subprocess.run([node, "-e", js], capture_output=True, text=True, encoding="utf-8")
    if out.returncode != 0:
        print("node error:", out.stderr)
        return 1
    data = json.loads(out.stdout)
    en = set(data["en"])
    ja = set(data["ja"])

    keys = set()
    for m in re.finditer(r"tr\('((?:[^'\\]|\\.)*)'\)", app):
        keys.add(m.group(1).replace("\\'", "'"))
    for m in re.finditer(r"trf\('((?:[^'\\]|\\.)*)'", app):
        keys.add(m.group(1).replace("\\'", "'"))
    for m in re.finditer(r'data-i18n(?:-title|-placeholder)?="([^"]*)"', html):
        keys.add(m.group(1))
    for m in re.finditer(r"\{ label: '[^']*', title: '([^']*)'", app):
        keys.add(m.group(1))

    print(f"used keys: {len(keys)}  en keys: {len(en)}  ja keys: {len(ja)}")
    miss_en = sorted(k for k in keys if k not in en)
    miss_ja = sorted(k for k in keys if k not in ja)
    unused_en = sorted(k for k in en if k not in keys)
    unused_ja = sorted(k for k in ja if k not in keys)
    diff = sorted(en ^ ja)
    for k in miss_en:
        print("  EN MISSING:", k)
    for k in miss_ja:
        print("  JA MISSING:", k)
    print("unused in en:", len(unused_en), unused_en[:20])
    print("unused in ja:", len(unused_ja), unused_ja[:20])
    print("en-ja diff:", len(diff), diff[:20])
    if miss_en or miss_ja or diff:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
