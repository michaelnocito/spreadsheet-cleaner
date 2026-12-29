"""Build the one-file browser app from web/src.

    python web/build.py            # writes docs/app/index.html
    python web/build.py --claude OUT.html   # the copy for a Claude artifact
    python web/build.py --standalone OUT.html  # a file to hand out, still blocked from the network
    python web/build.py --skill OUT.zip     # the Make It My Own skill for Claude

Everything (engine, fonts, picture, sample) is placed inside the page, so it
works with no connection and makes no requests.
"""

from __future__ import annotations

import base64
import json
import sys
import zipfile
from pathlib import Path

import yaml

WEB = Path(__file__).resolve().parent
REPO = WEB.parent
SRC = WEB / "src"

# The browser itself blocks every connection, so the page cannot send data.
CSP = (
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; "
    "script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline'; "
    "img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'\">"
)
META = """<meta name="description" content="Get a messy CSV or Excel file ready for a data migration in your browser: find problems, fix them, match columns to the new system, and download a load-ready file. Nothing is uploaded.">
<link rel="canonical" href="https://michaelnocito.github.io/spreadsheet-cleaner/app/">
<meta property="og:title" content="Spreadsheet Cleaner">
<meta property="og:description" content="Get a messy spreadsheet ready to load. It runs in your browser and nothing is uploaded.">
<meta property="og:type" content="website">
<meta property="og:url" content="https://michaelnocito.github.io/spreadsheet-cleaner/app/">"""
CRUMB = '<nav class="crumb" aria-label="Breadcrumb"><a href="../"><span aria-hidden="true">&lsaquo;&nbsp;</span>About</a></nav>'
FOOTER = """<footer class="foot"><nav aria-label="Site"><ul><li><a href="https://michaelnocito.github.io/">Home</a></li><li><a href="../">About this tool</a></li><li><a href="https://michaelnocito.github.io/privacy.html">Privacy</a></li><li><a href="https://michaelnocito.github.io/analyst-prep-kit/contact.html">Contact</a></li><li><a href="index.html" download="Spreadsheet-Cleaner_v@VERSION@.html">Save a copy to use offline</a></li></ul></nav>
<p>This page counts no visits and cannot send your file anywhere. The sample names and data are made up.</p><p>&copy; 2026 Michael Nocito. v@VERSION@. Art: Fluent Emoji by Microsoft (MIT).</p></footer>"""
CLAUDE_FOOTER = """<footer class="foot"><p>The sample names and data are made up. v@VERSION@. Art: Fluent Emoji by Microsoft (MIT).</p></footer>"""


def data_uri(path: Path, mime: str) -> str:
    return f"data:{mime};base64,{base64.b64encode(path.read_bytes()).decode()}"


def build(for_claude: bool, *, is_standalone: bool = False) -> str:
    read = lambda name: (SRC / name).read_text(encoding="utf-8")  # noqa: E731
    engine = "\n".join(read(n) for n in ("xlsx.js", "engine.js", "report.js", "core.js"))
    version = engine.split("const VERSION = '")[1].split("'")[0]
    logo = data_uri(REPO / "docs/assets/art/card_index_dividers_3d_v01.webp", "image/webp")
    css = read("style.css").replace(
        "/*FIGTREE*/", data_uri(SRC / "fonts/figtree-latin-wght-normal.woff2", "font/woff2"))
    sample = {
        "csv": (REPO / "sample_data/client_contacts.csv").read_text(encoding="utf-8"),
        "schema": yaml.safe_load((REPO / "sample_data/contacts_target.yml").read_text(encoding="utf-8")),
    }
    header = "<!--\n" + read("header.txt").strip() + "\n-->"
    parts = {
        "<!--HEADER-->": header,
        "<!--CSP-->": "" if for_claude else CSP,
        "<!--META-->": "" if for_claude or is_standalone else META,
        "<!--CRUMB-->": "" if for_claude or is_standalone else CRUMB,
        "<!--FOOTER-->": CLAUDE_FOOTER if for_claude or is_standalone else FOOTER,
        "/*CSS*/": css,
        "/*ENGINE*/": engine,
        "/*SAMPLE*/": json.dumps(sample).replace("<", "\\u003c"),
        "/*FORMAT*/": read("mine_format.txt"),
        "/*MINE*/": read("mine.js"),
        "/*UI*/": read("ui.js"),
        "/*LOGO*/": logo,
        "@VERSION@": version,
    }
    page = read("page.html")
    for key, value in parts.items():
        page = page.replace(key, value)
    return page


SKILL = WEB / "claude-skill/make-it-my-own/SKILL.md"


def build_skill() -> str:
    """The Claude skill, with the same reply format the app puts in its request."""
    intro = (SRC / "skill_intro.md").read_text(encoding="utf-8")
    return intro.rstrip() + "\n\n" + (SRC / "mine_format.txt").read_text(encoding="utf-8")


def write_skill_zip(out: Path) -> None:
    """The zip a person uploads to Claude. Fixed dates, so the same text gives the same file."""
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        info = zipfile.ZipInfo("spreadsheet-cleaner-make-it-my-own/SKILL.md", (2026, 12, 29, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, build_skill())


if __name__ == "__main__":
    if "--skill" in sys.argv:
        out = Path(sys.argv[sys.argv.index("--skill") + 1])
        write_skill_zip(out)
    elif "--standalone" in sys.argv:
        out = Path(sys.argv[sys.argv.index("--standalone") + 1])
        out.write_text(build(False, is_standalone=True), encoding="utf-8")
    elif "--claude" in sys.argv:
        out = Path(sys.argv[sys.argv.index("--claude") + 1])
        out.write_text(build(True), encoding="utf-8")
    else:
        out = REPO / "docs/app/index.html"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(build(False), encoding="utf-8")
        SKILL.parent.mkdir(parents=True, exist_ok=True)
        SKILL.write_text(build_skill(), encoding="utf-8")
    print(f"Wrote {out} ({out.stat().st_size / 1024:.0f} KB)")
