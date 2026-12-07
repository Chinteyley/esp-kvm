#!/usr/bin/env python3
"""Extracts the embedded <script> from web/index.html and validates syntax with `node --check`."""

import re
import subprocess
import sys
import tempfile
from pathlib import Path

web_ui = Path(__file__).resolve().parent.parent / "web" / "index.html"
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
