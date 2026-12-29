"""Cell colors that may carry meaning.

A yellow row in a hand-kept list often means something ("waiting on an answer")
that no column says. A load file has no colors, so that meaning would be lost.
"""

from __future__ import annotations

import re
from collections import Counter

_THEME_ORDER = ("lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6")


def color_name(rgb: str) -> str:
    """A plain word for RRGGBB, or "" for white."""
    if not re.fullmatch(r"[0-9A-Fa-f]{6}", rgb):
        return "colored"
    r, g, b = (int(rgb[i:i + 2], 16) for i in (0, 2, 4))
    top, low = max(r, g, b), min(r, g, b)
    if low >= 250:
        return ""
    if top - low < 18:
        return "gray" if top >= 40 else "black"
    span = top - low
    if top == r:
        hue = (60 * (g - b) / span) % 360
    elif top == g:
        hue = 60 * (b - r) / span + 120
    else:
        hue = 60 * (r - g) / span + 240
    for limit, name in ((15, "red"), (42, "orange"), (70, "yellow"), (165, "green"),
                        (200, "teal"), (255, "blue"), (290, "purple"), (345, "pink")):
        if hue < limit:
            return name
    return "red"


def theme_colors(xml: str) -> list[str]:
    """RRGGBB for each theme color number, in the order Excel counts them."""
    out = []
    for name in _THEME_ORDER:
        m = re.search(rf"<a:{name}>\s*<a:(?:srgbClr val|sysClr [^>]*lastClr)=\"([0-9A-Fa-f]{{6}})\"", xml)
        out.append(m.group(1) if m else "")
    return out


def meaningful_colors(cells: dict[int, dict[int, str]], rows: list[int]) -> dict[int, str]:
    """Row -> color, leaving out colors that only decorate.

    ``cells`` is row -> column -> color. A color on most of a column, on most
    rows, or on every other row is styling.
    """
    total = len(rows)
    if not total:
        return {}
    in_column = Counter((c, name) for r in rows for c, name in cells.get(r, {}).items())
    named: dict[int, str] = {}
    for r in rows:
        names = Counter(name for c, name in cells.get(r, {}).items() if in_column[c, name] * 2 <= total)
        if names:
            named[r] = min(names, key=lambda n: (-names[n], n))
    spots: dict[str, list[int]] = {}
    for i, r in enumerate(rows):
        if r in named:
            spots.setdefault(named[r], []).append(i)
    for name, at in spots.items():
        gaps = [b - a for a, b in zip(at, at[1:])]
        is_banding = len(at) >= 4 and gaps.count(2) * 10 >= 7 * len(gaps)
        if len(at) * 2 > total or is_banding:
            for i in at:
                del named[rows[i]]
    return named
