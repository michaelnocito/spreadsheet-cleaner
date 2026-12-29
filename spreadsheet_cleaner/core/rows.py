"""Rows that sit among the records but are not records.

Hand-kept lists and printed reports carry section headings, subtotal rows,
repeated headers, and notes under the data. Counted as records they would load
as junk. ``extra_rows`` names them and says how sure it is: only sure rows are
removed by the safe fixes, the rest are left for a person to judge.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass

from spreadsheet_cleaner.core import types

REPEATED_HEADER = "repeated header"
SUBTOTAL = "total"
SECTION = "section heading"
NOTE = "note"

_TOTAL_RE = re.compile(
    r"(?:(?:grand|sub|running|report|overall)[\s-]*)?totals?(?:\s*:.*|\s+(?:for|of)\b.*)?"
    r"|.*\b(?:sub-?)?totals?\s*:?",
    re.IGNORECASE | re.DOTALL,
)


@dataclass(frozen=True)
class ExtraRow:
    position: int  # 0-based position in the table
    kind: str
    is_sure: bool


def _shape(value: str) -> str:
    """``C-10003`` -> ``A-9``: what a value looks like, whatever its length."""
    return re.sub(r"[^\W\d_]+", "A", re.sub(r"[0-9]+", "9", value))


def _median(numbers: list[int]) -> int:
    ordered = sorted(numbers)
    return ordered[len(ordered) // 2] if ordered else 0


def extra_rows(columns: list[str], rows: list[list[str]]) -> list[ExtraRow]:
    """Every row that repeats the header, totals a group, or holds one lone value."""
    names = [re.sub(r"\.\d+$", "", str(c)).strip().casefold() for c in columns]
    cells = [[str(v).strip() for v in row] for row in rows]
    filled = [sum(1 for v in row if v) for row in cells]
    usual = _median(filled)
    found: list[ExtraRow] = []
    usual_shape: dict[int, str | None] = {}

    def shape_of_column(col: int) -> str | None:
        """The one shape most of a column's values share, when it has digits in it."""
        if col not in usual_shape:
            shapes = Counter(_shape(r[col]) for r, n in zip(cells, filled) if n * 2 >= usual and r[col])
            top = max(shapes.items(), key=lambda kv: (kv[1], kv[0])) if shapes else ("", 0)
            is_code = "9" in top[0] and top[1] * 10 >= 7 * sum(shapes.values())
            usual_shape[col] = top[0] if is_code else None
        return usual_shape[col]

    last_record = max((i for i, n in enumerate(filled) if n * 2 >= usual), default=-1)
    for i, (row, n) in enumerate(zip(cells, filled)):
        same = sum(1 for v, name in zip(row, names) if v and v.casefold() == name)
        if same >= 2 and same * 5 >= n * 4:
            found.append(ExtraRow(i, REPEATED_HEADER, True))
            continue
        if usual < 3 or n >= usual:
            continue
        if n >= 2:
            labels = [v for v in row if v and _TOTAL_RE.fullmatch(v)]
            others = [v for v in row if v and v not in labels]
            numeric = [v for v in others if types.is_number(v)]
            # A value that fits an ID column means a real record that says "Total" somewhere.
            has_id = any(v and shape_of_column(j) == _shape(v) and (j == 0 or "A" in _shape(v))
                         for j, v in enumerate(row))
            if has_id:
                continue
            if labels and numeric and (n <= max(2, usual // 2) or len(numeric) == len(others)):
                found.append(ExtraRow(i, SUBTOTAL, True))
            continue
        col = next(j for j, v in enumerate(row) if v)
        value, shape = row[col], shape_of_column(col)
        is_words = bool(re.search(r"\s", value)) or not re.search(r"\d", value)
        is_sure = shape is not None and _shape(value) != shape and is_words
        found.append(ExtraRow(i, SECTION if i < last_record else NOTE, is_sure))
    return found


def describe(rows: list[ExtraRow]) -> str:
    """``2 repeated headers, 4 section headings``."""
    counts = Counter(r.kind for r in rows)
    return ", ".join(f"{counts[k]} {k}{'' if counts[k] == 1 else 's'}"
                     for k in (REPEATED_HEADER, SUBTOTAL, SECTION, NOTE) if counts[k])
