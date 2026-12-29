"""The profiling engine: turn a loaded table into a QualityReport."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path

from spreadsheet_cleaner.core.io import LoadedTable, load
from spreadsheet_cleaner.core.models import QualityReport
from spreadsheet_cleaner.core.rows import extra_rows
from spreadsheet_cleaner.profiling.checks import check_extra_rows, run_checks
from spreadsheet_cleaner.profiling.columns import profile_column


def profile_table(table: LoadedTable, *, version: str = "0.0.0") -> QualityReport:
    """Profile an already-loaded table and assess its quality."""
    # Repeated headers and totals are reported, then left out, so they do not count
    # as blanks, duplicates, or wrong types in every column.
    extra = extra_rows(list(table.frame.columns), table.frame.values.tolist())
    gone = {r.position for r in extra if r.is_sure}
    records = table
    if gone:
        keep = [i for i in range(table.rows) if i not in gone]
        records = replace(table, frame=table.frame.iloc[keep].reset_index(drop=True),
                          row_numbers=[table.row_numbers[i] for i in keep])
    profiles = [profile_column(name, records.frame[name]) for name in records.frame.columns]
    issues, stats = run_checks(records, profiles)
    issues = check_extra_rows(table, extra, stats) + issues
    return QualityReport(
        source=str(table.source),
        sheet=table.sheet,
        generated_at=datetime.now(timezone.utc),
        tool_version=version,
        rows=table.rows,
        cols=table.cols,
        blank_rows_ignored=table.blank_rows_ignored,
        columns=profiles,
        issues=issues,
        dimension_stats=stats,
    )


def profile_file(
    path: str | Path, *, sheet: str | None = None, version: str = "0.0.0"
) -> QualityReport:
    """Load a CSV/Excel file and profile it in one call."""
    return profile_table(load(path, sheet=sheet), version=version)


__all__ = ["profile_table", "profile_file"]
