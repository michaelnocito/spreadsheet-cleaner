"""Robust ingest for messy CSV / Excel files.

Everything is read as strings and blanks are preserved as empty strings, so
the profiler sees the file exactly as it is - nothing is silently coerced or
dropped. Handles encoding and delimiter detection for text files, uneven rows,
title rows above the header, sheet selection for Excel, ZIP codes and IDs whose
zeros live only in the cell format, the OneDrive placeholder trap, and
leading/trailing/interior blank rows.
"""

from __future__ import annotations

import csv
import re
import zipfile
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime, time
from pathlib import Path
from typing import Any, Sequence

import pandas as pd
from openpyxl.styles.colors import COLOR_INDEX

from spreadsheet_cleaner.core import types
from spreadsheet_cleaner.core.colors import color_name, meaningful_colors, theme_colors
from spreadsheet_cleaner.core.rows import extra_rows

# Values that read as "present" but almost always mean missing.
PLACEHOLDER_NULLS = {"na", "n/a", "null", "none", "nil", "-", "--", "?", "."}

TEXT_SUFFIXES = (".csv", ".tsv", ".txt")
EXCEL_SUFFIXES = (".xlsx", ".xlsm")

_ENCODINGS = ("utf-8-sig", "utf-8", "cp1252", "latin-1")
_DELIMITERS = (",", ";", "\t", "|")
_HEADER_SCAN_ROWS = 20


class LoadError(Exception):
    """Raised with a human-readable message when a file cannot be loaded."""


@dataclass
class LoadedTable:
    frame: pd.DataFrame
    source: Path
    sheet: str | None = None
    sheet_names: list[str] = field(default_factory=list)
    blank_rows_ignored: int = 0
    header_row: int = 1  # 1-based row of the file that holds the column names
    # Row number in the original file for each data row, so a problem can be
    # traced back to the exact line the client sent.
    row_numbers: list[int] = field(default_factory=list)
    # Row number -> color, for rows whose color may mean something no column says.
    row_colors: dict[int, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if len(self.row_numbers) != len(self.frame):
            self.row_numbers = [i + 2 for i in range(len(self.frame))]

    @property
    def rows(self) -> int:
        return int(self.frame.shape[0])

    @property
    def cols(self) -> int:
        return int(self.frame.shape[1])


def is_missing(value: object) -> bool:
    """A cell is missing if it is null/NaN or blank/whitespace-only."""
    if value is None:
        return True
    text = str(value)
    return text.strip() == "" or text.lower() == "nan"


def is_placeholder_null(value: object) -> bool:
    """A present value that is a disguised null (``N/A``, ``-`` ...)."""
    if is_missing(value):
        return False
    return str(value).strip().casefold() in PLACEHOLDER_NULLS


# ---- text files --------------------------------------------------------------

def _pick_delimiter(text: str) -> str:
    """Pick the delimiter that splits the most lines into the same field count.

    Only real delimiters are candidates, so a single-column file can never be
    split on an ordinary letter. Ties go to the comma.
    """
    lines = text[:65536].splitlines()[:60]
    best, best_score = ",", 0
    for delimiter in _DELIMITERS:
        counts = Counter(
            len(row) for row in csv.reader(lines, delimiter=delimiter) if len(row) > 1
        )
        if not counts:
            continue
        width, hits = sorted(counts.items(), key=lambda kv: (-kv[1], -kv[0]))[0]
        score = hits * 1000 + min(width, 999)
        if score > best_score:
            best, best_score = delimiter, score
    return best


def _read_text(path: Path) -> list[list[str]]:
    text: str | None = None
    for encoding in _ENCODINGS:
        try:
            text = path.read_text(encoding=encoding)
            break
        except (UnicodeDecodeError, UnicodeError):
            continue
    if text is None:  # pragma: no cover - latin-1 decodes any byte
        raise LoadError(f"Could not decode {path.name}. Tried: {', '.join(_ENCODINGS)}.")
    if text.strip() == "":
        raise LoadError(f"The file appears to be empty: {path.name}")
    try:
        with path.open("r", encoding=encoding, newline="") as fh:
            return [list(row) for row in csv.reader(fh, delimiter=_pick_delimiter(text))]
    except csv.Error as exc:
        raise LoadError(f"Could not read {path.name} as a table: {exc}.") from exc


# ---- Excel -------------------------------------------------------------------

def _cell_text(value: object, number_format: str) -> str:
    """The text of one Excel cell, keeping what the person saw where it matters."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, int):
        # A "00000" format is how Excel shows ZIP codes and padded IDs. The
        # zeros are not in the number, so a plain read would lose them.
        if re.fullmatch(r"0{2,}", number_format or "") and value >= 0:
            return str(value).zfill(len(number_format))
        return str(value)
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d" if value.time() == time(0) else "%Y-%m-%d %H:%M:%S")
    if isinstance(value, date):
        return value.isoformat()
    return str(value)  # an error such as #N/A stays visible, so it can be reported


def _open_book(path: Path):
    from openpyxl import load_workbook

    with path.open("rb") as fh:
        magic = fh.read(8)
    if magic.startswith(b"\xd0\xcf\x11\xe0"):
        raise LoadError(
            f"{path.name} is password protected or saved in the old .xls format. "
            "Open it in Excel, remove the password, and save it as .xlsx."
        )
    try:
        return load_workbook(path, read_only=True, data_only=True)
    except zipfile.BadZipFile as exc:
        raise LoadError(
            f"Could not open {path.name}.\n\n"
            "This usually means the file lives in OneDrive but has not fully "
            "downloaded yet. In File Explorer, right-click it and choose "
            "'Always keep on this device', wait for the green check, then try "
            "again - or move the project outside OneDrive."
        ) from exc
    except Exception as exc:
        raise LoadError(f"Could not open {path.name} as an Excel file: {exc}.") from exc


def _fill_name(cell: Any, theme: list[str], palette: Sequence[str]) -> str:
    """The color a cell is filled with, as a word, or "" for none and white."""
    fill = getattr(cell, "fill", None)
    if fill is None or fill.fill_type != "solid":
        return ""
    color = fill.fgColor
    if color.type == "rgb" and isinstance(color.rgb, str):
        return color_name(color.rgb[-6:])
    if color.type == "theme":
        base = theme[color.theme] if color.theme < len(theme) else ""
        return color_name(base) or ("gray" if color.tint < 0 else "")
    if color.type == "indexed":  # 64 and 65 are the system's own text and background
        return color_name(palette[color.indexed][-6:]) if color.indexed < min(64, len(palette)) else ""
    return "colored"


def _read_excel(
    path: Path, sheet: str | None
) -> tuple[list[list[str]], list[str], str, dict[int, dict[int, str]]]:
    """Rows, sheet names, the sheet read, and row -> column -> color (0-based)."""
    book = _open_book(path)
    try:
        sheet_names = [ws.title for ws in book.worksheets]
        target = sheet if sheet is not None else (sheet_names[0] if sheet_names else "")
        if target not in sheet_names:
            raise LoadError(
                f"Sheet '{target}' not found. Available sheets: {', '.join(sheet_names)}."
            )
        worksheet = book[target]
        worksheet.reset_dimensions()  # some exports record a wrong sheet size
        theme = theme_colors((book.loaded_theme or b"").decode("utf-8", "replace"))
        palette = getattr(book, "_colors", None) or COLOR_INDEX  # a workbook can carry its own
        rows: list[list[str]] = []
        colors: dict[int, dict[int, str]] = {}
        by_style: dict[int, str] = {}  # thousands of cells share a few styles
        for i, row in enumerate(worksheet.iter_rows()):
            rows.append([_cell_text(c.value, getattr(c, "number_format", "") or "") for c in row])
            for j, cell in enumerate(row):
                style = getattr(cell, "_style_id", 0)
                if style not in by_style:
                    by_style[style] = _fill_name(cell, theme, palette)
                if by_style[style]:
                    colors.setdefault(i, {})[j] = by_style[style]
    finally:
        book.close()
    return rows, sheet_names, target, colors


# ---- shaping -----------------------------------------------------------------

def detect_header_row(rows: list[list[str]]) -> int:
    """0-based index of the header row, skipping title lines above the table.

    Conservative on purpose: a row is skipped only when it is nearly empty
    (one cell, or two in a table of five or more columns) and a fuller row
    follows. An ordinary file always answers 0. When that fuller row reads as
    data, the short row above it is the header, with some columns left unnamed.
    """
    head = rows[:_HEADER_SCAN_ROWS]
    filled = [sum(1 for v in row if not is_missing(v)) for row in head]
    width = max(filled, default=0)
    if width < 3:
        return next((i for i, n in enumerate(filled) if n), 0)
    limit = 2 if width >= 5 else 1
    at = next((i for i, n in enumerate(filled) if n > limit), 0)
    above = [i for i in range(at) if filled[i]]
    return above[-1] if above and _reads_as_data(rows, at) else at


def _reads_as_data(rows: list[list[str]], at: int) -> bool:
    """True when a row holds values, not names.

    Years and dates can be headings, so a date counts only when the row below has
    one in the same column.
    """
    cells = [str(v).strip() for v in rows[at] if not is_missing(v)]
    if any(types.is_email(v) or (types.is_number(v) and not re.fullmatch(r"(?:19|20)[0-9]{2}", v))
           for v in cells):
        return True
    below = next((r for r in rows[at + 1:] if any(not is_missing(v) for v in r)), [])
    return any(types.is_date(str(a)) and types.is_date(str(b)) for a, b in zip(rows[at], below))


def _column_names(header: list[str], width: int) -> list[str]:
    names: list[str] = []
    seen: Counter[str] = Counter()
    for i in range(width):
        raw = re.sub(r"\s+", " ", header[i]).strip() if i < len(header) else ""
        name = raw or f"(unnamed column {i + 1})"
        base = name
        while name in names:
            seen[base] += 1
            name = f"{base}.{seen[base]}"
        names.append(name)
    return names


def _shape(rows: list[list[str]], header_index: int) -> tuple[pd.DataFrame, list[int], int]:
    """Rows to (frame, original row numbers, blank rows ignored)."""
    header = rows[header_index] if rows else []
    body = rows[header_index + 1:]
    while body and all(is_missing(v) for v in body[-1]) and not body[-1]:
        body = body[:-1]  # the empty line at the end of a text file is not data
    # Trailing columns with neither a name nor a value are not part of the table.
    width = max(_used_width(header), max((_used_width(r) for r in body), default=0))
    data: list[list[str]] = []
    numbers: list[int] = []
    blank = 0
    for offset, row in enumerate(body):
        cells = [("" if is_missing(v) else str(v)) for v in row[:width]]
        cells += [""] * (width - len(cells))
        if any(cells):
            data.append(cells)
            numbers.append(header_index + offset + 2)
        else:
            blank += 1
    frame = pd.DataFrame(data, columns=_column_names(header, width), dtype=object)
    return frame, numbers, blank


def _used_width(row: list[str]) -> int:
    for i in range(len(row), 0, -1):
        if not is_missing(row[i - 1]):
            return i
    return 0


def load(
    path: str | Path, sheet: str | None = None, *, header_row: int | None = None
) -> LoadedTable:
    """Load a CSV or Excel file into a normalized, all-string table.

    ``header_row`` is the 1-based row holding the column names. Left out, title
    lines above the table are detected and skipped.
    """
    path = Path(path)
    if not path.exists():
        raise LoadError(f"File not found: {path}")

    suffix = path.suffix.lower()
    sheet_names: list[str] = []
    used_sheet: str | None = None
    colors: dict[int, dict[int, str]] = {}

    if suffix in TEXT_SUFFIXES:
        rows = _read_text(path)
    elif suffix in EXCEL_SUFFIXES or suffix == ".xls":
        rows, sheet_names, used_sheet, colors = _read_excel(path, sheet)
    else:
        raise LoadError(
            f"Unsupported file type '{suffix}'. Use a .csv, .tsv, .txt, or .xlsx file."
        )

    if header_row is not None and not 1 <= header_row <= max(len(rows), 1):
        raise LoadError(f"Header row {header_row} is outside the file ({len(rows)} rows).")
    index = header_row - 1 if header_row is not None else detect_header_row(rows)
    frame, numbers, blank = _shape(rows, index)
    row_colors: dict[int, str] = {}
    if colors:
        extra = {r.position for r in extra_rows(list(frame.columns), frame.values.tolist()) if r.is_sure}
        records = [n for i, n in enumerate(numbers) if i not in extra]
        row_colors = meaningful_colors({i + 1: c for i, c in colors.items()}, records)
    return LoadedTable(
        frame=frame,
        source=path,
        sheet=used_sheet,
        sheet_names=sheet_names,
        blank_rows_ignored=blank,
        header_row=index + 1,
        row_numbers=numbers,
        row_colors=row_colors,
    )
