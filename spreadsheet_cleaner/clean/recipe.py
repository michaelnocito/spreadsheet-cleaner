"""Cleaning recipes.

A recipe is an ordered, declarative list of steps. It is a small text file
(YAML or JSON) you can save, commit, and re-run on the next delivery, so
cleaning is deterministic and reproducible rather than a pile of one-off edits.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from spreadsheet_cleaner.core.models import Dimension, QualityReport
from spreadsheet_cleaner.core.text import is_phone_name

# Column selector "all" means every column; otherwise an explicit list.
ALL = "all"


@dataclass
class Step:
    type: str
    columns: list[str] | str = ALL
    params: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        out: dict = {"type": self.type, "columns": self.columns}
        out.update(self.params)
        return out

    @classmethod
    def from_dict(cls, data: dict) -> "Step":
        data = dict(data)
        step_type = data.pop("type")
        columns = data.pop("columns", ALL)
        return cls(type=step_type, columns=columns, params=data)


@dataclass
class Recipe:
    steps: list[Step] = field(default_factory=list)
    version: int = 1

    def to_dict(self) -> dict:
        return {"version": self.version, "steps": [s.to_dict() for s in self.steps]}

    @classmethod
    def from_dict(cls, data: dict) -> "Recipe":
        steps = [Step.from_dict(s) for s in data.get("steps", [])]
        return cls(steps=steps, version=int(data.get("version", 1)))


def _dump_yaml(recipe: Recipe) -> str:
    try:
        import yaml
    except ImportError as exc:  # pragma: no cover - yaml is a declared dependency
        raise RuntimeError(
            "Writing YAML recipes needs PyYAML. Install it, or save as .json."
        ) from exc
    return yaml.safe_dump(recipe.to_dict(), sort_keys=False)


def save_recipe(recipe: Recipe, path: str | Path) -> Path:
    path = Path(path)
    if path.suffix.lower() in (".yml", ".yaml"):
        path.write_text(_dump_yaml(recipe), encoding="utf-8")
    else:
        path.write_text(json.dumps(recipe.to_dict(), indent=2), encoding="utf-8")
    return path


def load_recipe(path: str | Path) -> Recipe:
    path = Path(path)
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() in (".yml", ".yaml"):
        try:
            import yaml
        except ImportError as exc:
            raise RuntimeError(
                "Reading YAML recipes needs PyYAML. Install it, or use a .json recipe."
            ) from exc
        data = yaml.safe_load(text)
    else:
        data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError(f"Recipe {path.name} must be a mapping with a 'steps' list.")
    return Recipe.from_dict(data)


def default_recipe(report: QualityReport) -> Recipe:
    """Build a safe, sensible cleaning recipe from a profile.

    Takes out rows that are surely not records, such as repeated headers and
    totals. Repairs hidden characters and broken encoding where they were found, trims
    every column, standardizes dates and numbers on the columns that are those
    types, makes categorical casing consistent, removes exact duplicate rows, and
    drops empty columns. It never fills missing values, merges records, or
    guesses at a date that reads two ways in a column that mixes both orders:
    those are judgment calls left to an explicit recipe.
    """
    found = {i.code for i in report.issues}
    steps: list[Step] = []
    if "extra_rows" in found:
        steps.append(Step(type="remove_extra_rows", columns=ALL))
    if "broken_encoding" in found:
        steps.append(Step(type="fix_encoding", columns=ALL))
    if "hidden_characters" in found:
        steps.append(Step(type="remove_hidden_characters", columns=ALL))
    steps.append(Step(type="trim_whitespace", columns=ALL))

    date_cols = [c for c in report.columns if c.inferred_type == "date"]
    # "555 123 4567" also reads as a number, so phone columns are left out by name.
    number_cols = [c.name for c in report.columns
                   if c.inferred_type in ("integer", "decimal") and not is_phone_name(c.name)]
    mixed_money = {i.column for i in report.issues if i.code == "mixed_currency"}
    number_cols = [c for c in number_cols if c not in mixed_money]

    # Standardize casing/spelling on the columns the consistency check flagged,
    # plus any categorical/boolean columns (safe to canonicalize, never free text).
    case_cols = {c.name for c in report.columns if c.inferred_type in ("categorical", "boolean")}
    case_cols |= {i.column for i in report.issues_for(Dimension.CONSISTENCY)
                  if i.column and i.code == "casing"}

    for order in ("month_first", "day_first", "mixed"):
        names = [c.name for c in date_cols
                 if (c.date_order or "unknown").replace("unknown", "month_first") == order]
        if names:
            params: dict = {"format": "%Y-%m-%d"}
            if order == "day_first":
                params["day_first"] = True
            if order == "mixed":
                params["ambiguous"] = "keep"
            steps.append(Step(type="normalize_dates", columns=names, params=params))
    if number_cols:
        steps.append(Step(type="normalize_numbers", columns=number_cols))
    email_cols = [c.name for c in report.columns if c.inferred_type == "email"]
    case_cols -= set(email_cols)
    if email_cols:
        steps.append(Step(type="normalize_case", columns=email_cols, params={"mode": "lower"}))
    if case_cols:
        steps.append(Step(type="normalize_case", columns=sorted(case_cols), params={"mode": "consistent"}))

    steps.append(Step(type="dedupe_rows", columns=ALL))
    steps.append(Step(type="drop_empty_columns", columns=ALL))
    return Recipe(steps=steps)
