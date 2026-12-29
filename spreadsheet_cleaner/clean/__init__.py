"""The cleaning engine: apply a recipe to a table, logging every change.

Non-destructive: the caller's source file is never modified. Cleaning produces a
new frame plus a change log; writing goes to a separate path (and refuses to
overwrite the source).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import pandas as pd

from spreadsheet_cleaner.clean.changelog import CellChange, ChangeLog
from spreadsheet_cleaner.clean.recipe import Recipe, default_recipe, load_recipe, save_recipe
from spreadsheet_cleaner.clean.steps import STEP_REGISTRY, resolve_columns
from spreadsheet_cleaner.core.io import LoadedTable, load
from spreadsheet_cleaner.core.text import guard_formula


@dataclass
class CleanResult:
    frame: pd.DataFrame
    changelog: ChangeLog
    recipe: Recipe
    source: str
    sheet: str | None = None
    row_numbers: list[int] = field(default_factory=list)  # original row of each row
    row_colors: dict[int, str] = field(default_factory=dict)

    def as_table(self) -> LoadedTable:
        return LoadedTable(frame=self.frame, source=Path(self.source), sheet=self.sheet,
                           row_numbers=self.row_numbers,
                           row_colors=self.row_colors)


def _cell_changes(before: pd.DataFrame, after: pd.DataFrame, step: str) -> list[CellChange]:
    """Every cell that differs, matched by original row and column name.

    A column the step made, by a split or a join, lists each value it was given.
    """
    kept = [i for i in after.index if i in before.index]
    out: list[CellChange] = []
    for col in after.columns:
        old = before.loc[kept, col] if col in before.columns else [""] * len(kept)
        new = after.loc[kept, col]
        for row, a, b in zip(kept, old, new):
            if a != b:
                out.append(CellChange(int(row), col, a, b, step))
    return out


def clean_table(table: LoadedTable, recipe: Recipe | None = None) -> CleanResult:
    """Apply a recipe (or a smart default) to a loaded table."""
    from spreadsheet_cleaner.profiling import profile_table

    if recipe is None:
        recipe = default_recipe(profile_table(table))

    # The index carries each row's number in the original file through every step.
    frame = table.frame.copy()
    frame.index = pd.Index(table.row_numbers)
    changelog = ChangeLog(rows_before=len(frame), cols_before=frame.shape[1])

    for step in recipe.steps:
        fn = STEP_REGISTRY.get(step.type)
        if fn is None:
            raise ValueError(
                f"Unknown cleaning step '{step.type}'. "
                f"Known steps: {', '.join(sorted(STEP_REGISTRY))}."
            )
        columns = resolve_columns(frame, step.columns)
        before = frame.copy()
        frame, records = fn(frame, columns, {**step.params, "row_colors": table.row_colors})
        changelog.cells.extend(_cell_changes(before, frame, step.type))
        for record in records:
            changelog.add(record)

    changelog.rows_after = len(frame)
    changelog.cols_after = frame.shape[1]
    row_numbers = [int(i) for i in frame.index]
    frame = frame.reset_index(drop=True)
    return CleanResult(frame, changelog, recipe, str(table.source), table.sheet, row_numbers,
                       table.row_colors)


def clean_file(
    path: str | Path, recipe: Recipe | None = None, *, sheet: str | None = None
) -> CleanResult:
    return clean_table(load(path, sheet=sheet), recipe=recipe)


def write_frame(
    frame: pd.DataFrame, out_path: str | Path, *, source: str = "", for_excel: bool = False
) -> Path:
    """Write a table to CSV or Excel. Refuses to overwrite the source file.

    ``for_excel`` marks a CSV that a person opens to review: a byte-order mark so
    Excel shows accents, and a leading apostrophe on any client text Excel would
    run as a formula. Files meant for a loader get neither, so values stay exact.
    """
    out_path = Path(out_path)
    if source and out_path.resolve() == Path(source).resolve():
        raise ValueError(
            "Refusing to overwrite the source file. Choose a different output path."
        )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    suffix = out_path.suffix.lower()
    if suffix == ".csv":
        if for_excel:
            each = frame.map if hasattr(frame, "map") else frame.applymap  # pandas 2.0
            frame = each(lambda v: guard_formula(v) if isinstance(v, str) else v)
        frame.to_csv(out_path, index=False, encoding="utf-8-sig" if for_excel else "utf-8")
    elif suffix in (".xlsx", ".xlsm"):
        with pd.ExcelWriter(out_path, engine="openpyxl") as writer:
            frame.to_excel(writer, index=False)
            for sheet in writer.sheets.values():
                for row in sheet.iter_rows():
                    for cell in row:
                        if cell.data_type in ("f", "e"):  # client text, never a live formula
                            cell.data_type = "s"
    else:
        raise ValueError(f"Unsupported output type '{suffix}'. Use .csv or .xlsx.")
    return out_path


def write_clean(result: CleanResult, out_path: str | Path) -> Path:
    """Write the cleaned data to CSV or Excel. Refuses to overwrite the source."""
    return write_frame(result.frame, out_path, source=result.source)


def change_log_frame(result: CleanResult) -> pd.DataFrame:
    """Every changed cell and removed row, with its row number in the original file."""
    rows = [[c.source_row, c.column, c.before, c.after, c.step] for c in result.changelog.cells]
    rows += [
        [r.source_row, "(whole row)", " | ".join(r.values.values()),
         f"removed, {r.why}", "remove_extra_rows" if r.reason else "dedupe_rows"]
        for r in result.changelog.removed_rows
    ]
    return pd.DataFrame(rows, columns=["source_row", "column_name", "before", "after", "step"])


__all__ = [
    "CleanResult",
    "clean_table",
    "clean_file",
    "write_clean",
    "write_frame",
    "change_log_frame",
    "Recipe",
    "default_recipe",
    "load_recipe",
    "save_recipe",
]
