"""Turn a cleaned table into two files: rows ready to load, and rows to fix.

The load-ready file has the target's field names in the target's order. Every
other row goes to the fix file with its row number in the original file and the
reasons in plain words, the way a data loader's error file works, except that it
arrives before the load.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from pathlib import Path

import pandas as pd

from spreadsheet_cleaner.clean import write_frame
from spreadsheet_cleaner.core.io import LoadedTable
from spreadsheet_cleaner.validate.rules import (
    load_lookup_values,
    target_values,
    value_problems,
)
from spreadsheet_cleaner.validate.schema import TargetSchema


@dataclass
class PrepareResult:
    ready: pd.DataFrame
    rejected: pd.DataFrame  # source_row, problems, then the target's fields
    ready_rows: list[int]  # original row numbers
    reasons: list[tuple[str, int]]  # field and problem kind, most common first
    unused_columns: list[str]
    empty_fields: list[str]  # target fields nothing feeds
    source: str = ""

    @property
    def rows(self) -> int:
        return len(self.ready) + len(self.rejected)


def prepare_table(table: LoadedTable, schema: TargetSchema) -> PrepareResult:
    """Map, then sort every row into ready or to-fix. No row is ever dropped."""
    frame = table.frame
    columns: dict[str, list[str]] = {}
    lookups: dict[str, set[str]] = {}
    empty: list[str] = []
    for spec in schema.fields:
        values = target_values(frame, spec)
        if values is None:
            empty.append(spec.name)
            values = [""] * len(frame)
        columns[spec.name] = [v.strip() for v in values]
        if spec.lookup:
            lookups[spec.name] = load_lookup_values(spec, schema)

    where: dict[str, dict[str, list[int]]] = {}
    for spec in schema.fields:
        if spec.unique:
            seen = where.setdefault(spec.name, {})
            for number, v in zip(table.row_numbers, columns[spec.name]):
                if v != "":
                    seen.setdefault(v, []).append(number)

    ready: list[int] = []
    bad: list[int] = []
    problems: list[str] = []
    reasons: Counter[str] = Counter()
    for i in range(len(frame)):
        found: list[str] = []
        for spec in schema.fields:
            v = columns[spec.name][i]
            here = value_problems(v, spec, lookups.get(spec.name))
            if spec.unique and v != "" and len(where[spec.name][v]) > 1:
                rows = ", ".join(str(n) for n in where[spec.name][v][:5])
                here.append(f"{spec.name} is used more than once: {v} (rows {rows})")
            found.extend(here)
            for text in here:
                reasons[text.split(":")[0]] += 1
        if found:
            bad.append(i)
            problems.append("; ".join(found))
        else:
            ready.append(i)

    names = [f.name for f in schema.fields]
    mapped = pd.DataFrame(columns, columns=names, dtype=object)
    rejected = mapped.iloc[bad].reset_index(drop=True)
    rejected.insert(0, "problems", pd.Series(problems, dtype=object), allow_duplicates=True)
    rejected.insert(0, "source_row", pd.Series([str(table.row_numbers[i]) for i in bad], dtype=object),
                    allow_duplicates=True)
    used = {f.source for f in schema.fields}
    return PrepareResult(
        ready=mapped.iloc[ready].reset_index(drop=True),
        rejected=rejected,
        ready_rows=[table.row_numbers[i] for i in ready],
        reasons=sorted(reasons.items(), key=lambda kv: (-kv[1], kv[0])),
        unused_columns=[c for c in frame.columns if c not in used],
        empty_fields=empty,
        source=str(table.source),
    )


def write_prepared(
    result: PrepareResult, out_dir: str | Path, stem: str, *, extension: str = ".csv"
) -> list[Path]:
    """Write ``<stem>_load_ready`` and, when there are any, ``<stem>_rows_to_fix``."""
    out_dir = Path(out_dir)
    written = [write_frame(result.ready, out_dir / f"{stem}_load_ready{extension}",
                           source=result.source)]
    if len(result.rejected):
        written.append(write_frame(result.rejected, out_dir / f"{stem}_rows_to_fix{extension}",
                                   source=result.source, for_excel=True))
    return written
