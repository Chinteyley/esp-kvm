#!/usr/bin/env python3
"""Pre-build script for PlatformIO (and standalone CLI):
Reads web/index.html, validates embedded JS syntax if `node` is present,
gzips it at level 9, and writes src/web_ui.h as a PROGMEM byte array.
Also writes docs/app/index.html, the same page with web/demo.js in front, for the website.
"""

import gzip
import hashlib
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def demo_page(project_dir: Path) -> str:
    """The control page as the website shows it, with web/demo.js standing in for a board."""
    page = (project_dir / "web" / "index.html").read_text(encoding="utf-8")
    demo = (project_dir / "web" / "demo.js").read_text(encoding="utf-8")
    version = re.search(r'ESP_KVM_VERSION=\\"([^"\\]+)\\"', (project_dir / "platformio.ini").read_text(encoding="utf-8"))
    if not version:
        raise RuntimeError("No ESP_KVM_VERSION found in platformio.ini")
    demo = demo.replace("__VERSION__", version.group(1))
    page = page.replace("<title>", '<meta name="robots" content="noindex">\n<title>', 1)
    return page.replace("<script>", f"<script>\n{demo}</script>\n<script>", 1)


def generate_web_ui(project_dir: Path) -> None:
    html_path = project_dir / "web" / "index.html"
    out_path = project_dir / "src" / "web_ui.h"

    raw_text = html_path.read_text(encoding="utf-8")
    raw_bytes = raw_text.encode("utf-8")

    # Validate embedded JS syntax when node is available
    m = re.search(r"<script>(.*)</script>", raw_text, re.S)
    if not m:
        raise RuntimeError("No <script> block found in web/index.html")
    try:
        with tempfile.NamedTemporaryFile(suffix=".js", mode="w", encoding="utf-8") as f:
            f.write(m.group(1))
            f.flush()
            res = subprocess.run(["node", "--check", f.name], capture_output=True, text=True)
            if res.returncode != 0:
                raise RuntimeError(f"JS syntax check failed:\n{res.stdout}\n{res.stderr}")
    except FileNotFoundError:
        pass

    gz = gzip.compress(raw_bytes, compresslevel=9, mtime=0)
    lines = [
        "#pragma once",
        "#include <stddef.h>",
        "#include <stdint.h>",
        "#include <pgmspace.h>",
        "",
        f"// Auto-generated from web/index.html ({len(raw_bytes)} bytes raw -> {len(gz)} bytes gzip)",
        f"static constexpr size_t kWebUiHtmlGzLen = {len(gz)};",
        f'static constexpr char kWebUiEtag[] = "\\"{hashlib.sha256(raw_bytes).hexdigest()[:16]}\\"";',
        "static const uint8_t kWebUiHtmlGz[] PROGMEM = {",
    ]
    for i in range(0, len(gz), 16):
        chunk = ", ".join(f"0x{b:02x}" for b in gz[i : i + 16])
        lines.append(f"  {chunk},")
    lines.append("};")
    lines.append("")

    content = "\n".join(lines)
    if not out_path.exists() or out_path.read_text(encoding="utf-8") != content:
        out_path.write_text(content, encoding="utf-8")
    demo_path = project_dir / "docs" / "app" / "index.html"
    demo_path.parent.mkdir(exist_ok=True)
    demo_path.write_text(demo_page(project_dir), encoding="utf-8")
    print(f"[build_web_ui] {html_path.name}: {len(raw_bytes)} B -> {len(gz)} B gzip ({len(gz)*100//len(raw_bytes)}%)")


# Support both PlatformIO pre-script execution and standalone CLI invocation
try:
    Import("env")  # type: ignore[name-defined]
    generate_web_ui(Path(env.subst("$PROJECT_DIR")))  # type: ignore[name-defined]
except NameError:
    if __name__ == "__main__":
        generate_web_ui(Path(__file__).resolve().parent.parent)
