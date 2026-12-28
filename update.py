#!/usr/bin/env python3
"""Builds a Vivaldi-compatible copy of the current "Claude in Chrome" extension.

Downloads the current version from the Chrome Web Store, adds vivaldi-shim.js in front of
the unmodified bundle, and writes the result to ./extension (load it once via "Load unpacked").
Run again after a new release, then click the reload icon on vivaldi://extensions.

Usage: python3 update.py [path/to/claude.crx]
"""
import base64
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

EXT_ID = "fcoeoabgfenejglbffodgkkbkcdhcgfn"
HERE = Path(__file__).resolve().parent
OUT = HERE / "extension"
SHIM = "vivaldi-shim.js"
MODULE_TAG = '<script type="module"'
# Chromium version told to the store, which only offers builds that fit it (Vivaldi 8.3 = 156).
CHROMIUM = "156.0.0.0"


def extension_id(key: str) -> str:
    digest = hashlib.sha256(base64.b64decode(key)).hexdigest()[:32]
    return "".join(chr(ord("a") + int(c, 16)) for c in digest)


def main() -> None:
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    with tempfile.TemporaryDirectory(prefix="claude-vivaldi-") as tmp:
        crx, new = Path(tmp) / "claude.crx", Path(tmp) / "extension"
        if source:
            crx = source
        else:
            url = (
                "https://clients2.google.com/service/update2/crx?response=redirect&acceptformat=crx3"
                f"&prodversion={CHROMIUM}&x=id%3D{EXT_ID}%26installsource%3Dondemand%26uc"
            )
            subprocess.run(["curl", "-fsSL", "-o", str(crx), url], check=True)
        with zipfile.ZipFile(crx) as z:
            z.extractall(new)

        manifest_path = new / "manifest.json"
        manifest = json.loads(manifest_path.read_text("utf-8"))
        if extension_id(manifest["key"]) != EXT_ID:
            sys.exit("Abort: the download is not the Claude extension.")
        manifest.pop("update_url", None)
        manifest["version_name"] = f"{manifest['version']} (Vivaldi)"
        manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), "utf-8")
        shutil.rmtree(new / "_metadata", ignore_errors=True)  # store signature, no longer valid

        shutil.copy(HERE / SHIM, new / SHIM)
        worker = new / manifest["background"]["service_worker"]
        worker.write_text(f"import './{SHIM}';\n" + worker.read_text("utf-8"), "utf-8")
        for name in ("sidepanel.html", "options.html", "pairing.html"):
            page = new / name
            html = page.read_text("utf-8")
            if MODULE_TAG not in html:
                sys.exit(f"Abort: {name} has a new layout, the shim needs an update.")
            page.write_text(html.replace(MODULE_TAG, f'<script src="/{SHIM}"></script>\n    {MODULE_TAG}', 1), "utf-8")

        # Keep the folder itself: Vivaldi remembers its path.
        OUT.mkdir(exist_ok=True)
        for old in OUT.iterdir():
            shutil.rmtree(old) if old.is_dir() else old.unlink()
        shutil.copytree(new, OUT, dirs_exist_ok=True)
    print(f"Built Claude {manifest['version_name']} in {OUT}")


if __name__ == "__main__":
    main()
