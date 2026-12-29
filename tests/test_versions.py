"""The version number lives in four files; they must agree, and the built page must be current."""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

from spreadsheet_cleaner import __version__

REPO = Path(__file__).resolve().parent.parent


def test_versions_match():
    assert f'version = "{__version__}"' in (REPO / "pyproject.toml").read_text(encoding="utf-8")
    assert __version__ in (REPO / "installer.iss").read_text(encoding="utf-8")
    assert f"const VERSION = '{__version__}'" in (REPO / "web/src/engine.js").read_text(encoding="utf-8")


def test_built_page_matches_its_source():
    built = (REPO / "docs/app/index.html").read_text(encoding="utf-8")
    code = f"import sys; sys.path.insert(0, {str(REPO / 'web')!r}); import build; sys.stdout.reconfigure(encoding='utf-8'); print(build.build(False), end='')"
    fresh = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True,
                           encoding="utf-8", check=True).stdout
    assert built == fresh, "Run: python web/build.py"


def test_page_makes_no_outside_requests():
    built = (REPO / "docs/app/index.html").read_text(encoding="utf-8")
    assert "connect-src 'none'" in built
    assert not re.search(r"<(?:script|img|iframe)[^>]+src=[\"']https?:|@import|googletagmanager|fetch\(", built)
