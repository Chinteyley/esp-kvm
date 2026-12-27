#!/usr/bin/env python3
"""Validates the committed Web UI and release metadata:
- the <script> in web/index.html passes `node --check`
- src/web_ui.h was regenerated from the current web/index.html
- docs/manifest.json carries the same version as platformio.ini
"""

import gzip
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
web_ui = root / "web" / "index.html"
text = web_ui.read_text(encoding="utf-8")
m = re.search(r"<script>(.*)</script>", text, re.S)
if not m:
    print("ERROR: No <script> block found in web/index.html", file=sys.stderr)
    sys.exit(1)

with tempfile.NamedTemporaryFile(suffix=".js", mode="w", encoding="utf-8") as f:
    f.write(m.group(1))
    f.flush()
    res = subprocess.run(["node", "--check", f.name], capture_output=True, text=True)
    if res.returncode != 0:
        print(res.stdout, res.stderr, file=sys.stderr)
        sys.exit(res.returncode)

print("OK: web/index.html embedded JavaScript passed syntax check.")

# Compare the unpacked bytes: gzip output itself differs between zlib builds
header = (root / "src" / "web_ui.h").read_text(encoding="utf-8")
packed = bytes(int(b, 16) for b in re.findall(r"\b0x([0-9a-f]{2})\b", header))
if gzip.decompress(packed) != text.encode("utf-8"):
    print("ERROR: src/web_ui.h is stale. Run: python3 scripts/build_web_ui.py", file=sys.stderr)
    sys.exit(1)

print("OK: src/web_ui.h matches web/index.html.")

m = re.search(r'ESP_KVM_VERSION=\\"([^"\\]+)\\"', (root / "platformio.ini").read_text(encoding="utf-8"))
if not m:
    print("ERROR: No ESP_KVM_VERSION found in platformio.ini", file=sys.stderr)
    sys.exit(1)
manifest_version = json.loads((root / "docs" / "manifest.json").read_text(encoding="utf-8"))["version"]
if m.group(1) != manifest_version:
    print(f"ERROR: platformio.ini is {m.group(1)} but docs/manifest.json is {manifest_version}", file=sys.stderr)
    sys.exit(1)

print(f"OK: release version {manifest_version} matches.")
