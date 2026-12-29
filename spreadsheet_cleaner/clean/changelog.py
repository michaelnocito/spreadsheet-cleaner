"""The change log: an auditable record of every edit a cleaning run made.

Nothing is changed silently. Each step reports which column it touched, how
many cells (or rows/columns) changed, and a few before/after examples.
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class RemovedRow:
    """A row a step took out, and why."""

    source_row: int  # row number in the original file
    kept_row: int | None  # the row kept in its place, for a duplicate
    values: dict[str, str]
    reason: str = ""  # what it was, when it was not a duplicate

    @property
    def why(self) -> str:
        return self.reason or f"duplicate of row {self.kept_row}"


@dataclass
class CellChange:
    """One cell, before and after one step."""

    source_row: int
    column: str
    before: str
    after: str
    step: str


@dataclass
class ChangeRecord:
    """One step's effect on one column (or the whole table)."""

    step: str
    column: str | None
    changed: int
    detail: str = ""
    samples: list[tuple[str, str]] = field(default_factory=list)
    removed: list[RemovedRow] = field(default_factory=list)


@dataclass
class ChangeLog:
    records: list[ChangeRecord] = field(default_factory=list)
    rows_before: int = 0
    rows_after: int = 0
    cols_before: int = 0
    cols_after: int = 0
    cells: list[CellChange] = field(default_factory=list)

    def add(self, record: ChangeRecord) -> None:
        if record.changed > 0 or record.detail:
            self.records.append(record)

    @property
    def total_changes(self) -> int:
        return sum(r.changed for r in self.records)

    @property
    def removed_rows(self) -> list[RemovedRow]:
        return [row for record in self.records for row in record.removed]

    @property
    def duplicates_removed(self) -> int:
        return sum(1 for r in self.removed_rows if r.kept_row is not None)

    @property
    def rows_removed(self) -> int:
        return max(0, self.rows_before - self.rows_after)

    @property
    def cols_removed(self) -> int:
        return max(0, self.cols_before - self.cols_after)

    @property
    def is_empty(self) -> bool:
        return not self.records
