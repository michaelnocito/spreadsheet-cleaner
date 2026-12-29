"""Cleaning steps: the individual, deterministic transforms.

Every step takes the all-string frame plus the columns it applies to, returns
the modified frame and a list of ``ChangeRecord``. Empty cells (missing) are
left untouched unless the step is specifically about them. No randomness, no
network, no mutation of the caller's original frame beyond the returned copy.
"""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path
from typing import Any, Callable

import pandas as pd

from spreadsheet_cleaner.clean import contact
from spreadsheet_cleaner.clean.changelog import ChangeRecord, RemovedRow
from spreadsheet_cleaner.clean.recipe import ALL
from spreadsheet_cleaner.core import text, types
from spreadsheet_cleaner.core.io import is_placeholder_null
from spreadsheet_cleaner.core.rows import describe, extra_rows

_MAX_SAMPLES = 5

# A step: (frame, columns, params) -> (frame, [ChangeRecord])
StepFn = Callable[[pd.DataFrame, list[str], dict], "tuple[pd.DataFrame, list[ChangeRecord]]"]

STEP_REGISTRY: dict[str, StepFn] = {}


def step(name: str) -> Callable[[StepFn], StepFn]:
    def register(fn: StepFn) -> StepFn:
        STEP_REGISTRY[name] = fn
        return fn
    return register


def resolve_columns(frame: pd.DataFrame, columns: list[str] | str) -> list[str]:
    if columns == ALL:
        return list(frame.columns)
    return [c for c in columns if c in frame.columns]


def _map_column(
    series: pd.Series, transform: Callable[[str], str]
) -> tuple[pd.Series, int, list[tuple[str, str]]]:
    """Apply transform to non-empty cells; return (new, changed, samples)."""
    new = series.map(lambda v: v if v == "" else transform(v))
    changed_mask = new != series
    changed = int(changed_mask.sum())
    samples = list(zip(series[changed_mask].tolist(), new[changed_mask].tolist()))[:_MAX_SAMPLES]
    return new, changed, samples


# ---- column steps ------------------------------------------------------------

@step("trim_whitespace")
def trim_whitespace(frame, columns, params):
    records: list[ChangeRecord] = []
    for col in columns:
        new, changed, samples = _map_column(frame[col], lambda v: re.sub(r"\s+", " ", v).strip())
        if changed:
            frame[col] = new
            records.append(ChangeRecord("trim_whitespace", col, changed,
                                        "Trimmed and collapsed whitespace.", samples))
    return frame, records


@step("normalize_case")
def normalize_case(frame, columns, params):
    mode = params.get("mode", "consistent")
    records: list[ChangeRecord] = []
    for col in columns:
        series = frame[col]
        if mode == "consistent":
            transform = _consistent_case_map(series)
            detail = "Matched capital letters to the style the column uses."
        elif mode in ("upper", "lower", "title"):
            transform = {"upper": str.upper, "lower": str.lower, "title": text.title_case}[mode]
            detail = f"Set case to {mode}."
        else:
            raise ValueError(f"normalize_case: unknown mode '{mode}'.")
        new, changed, samples = _map_column(series, transform)
        if changed:
            frame[col] = new
            records.append(ChangeRecord("normalize_case", col, changed, detail, samples))
    return frame, records


def _case_style(value: str) -> str:
    if value.upper() == value.lower():
        return ""
    return "upper" if value == value.upper() else "lower" if value == value.lower() else "mixed"


def _consistent_case_map(series: pd.Series) -> Callable[[str], str]:
    counts = Counter(v for v in series if v != "")
    groups: dict[str, list[tuple[str, int]]] = {}
    for value, count in counts.items():
        groups.setdefault(value.casefold(), []).append((value, count))
    # Each value votes once for how the column is written, so one value that was
    # often typed in capitals cannot outvote a column of names like "Closed Won".
    votes: dict[str, Counter[int]] = {"mixed": Counter(), "upper": Counter(), "lower": Counter()}
    for variants in groups.values():
        total = sum(n for _, n in variants)
        for value, n in variants:
            style = _case_style(value)
            if style:
                votes[style][total] += n
    # Added in a fixed order, so the browser app gets the same sum.
    share = {s: sum(votes[s][t] / t for t in sorted(votes[s])) for s in votes}
    house = max(share, key=lambda s: share[s])
    if house == "lower" and share["lower"] <= share["mixed"] + share["upper"]:
        house = "mixed" if share["mixed"] >= share["upper"] else "upper"
    canonical: dict[str, str] = {}
    for variants in groups.values():
        pool = [vc for vc in variants if _case_style(vc[0]) == house]
        first = variants[0][0]
        if house == "mixed" and sum(c.isalpha() for c in first) <= 3 and not types.is_boolean(first):
            # "NJ" and "USA" may be right in a column of names
            pool = [vc for vc in variants if _case_style(vc[0]) != "lower"]
        pool = pool or variants
        best = sorted(pool, key=lambda vc: (-vc[1], vc[0]))[0][0]
        for value, _ in variants:
            canonical[value] = best
    return lambda v: canonical.get(v, v)


@step("normalize_dates")
def normalize_dates(frame, columns, params):
    """Dates to one format.

    ``day_first`` settles 03/04/2024. ``ambiguous: keep`` leaves such dates alone.
    Nothing is invented or dropped: "March 2024" has no day, so it stays, and a
    time of day is kept even when the target format has none.
    """
    fmt = params.get("format", "%Y-%m-%d")
    day_first = bool(params.get("day_first", False))
    keep_ambiguous = params.get("ambiguous", "convert") == "keep"
    records: list[ChangeRecord] = []
    for col in columns:
        unparsed = left = 0

        def transform(v: str) -> str:
            nonlocal unparsed, left
            if keep_ambiguous and types.is_ambiguous_date(v):
                left += 1
                return v
            if types.date_format_of(v) == "Month YYYY":
                unparsed += 1
                return v
            dt = types.parse_date(v, day_first=day_first)
            if dt is None:
                unparsed += 1
                return v
            out = dt.strftime(fmt)
            tail = types.time_tail(v)
            if "%H" in fmt or "%I" in fmt:
                return out + tail if fmt.endswith("%S") else out
            if dt.hour or dt.minute or dt.second or "." in tail:
                out += dt.strftime(" %H:%M:%S") + tail
            return out

        new, changed, samples = _map_column(frame[col], transform)
        if changed or unparsed or left:
            frame[col] = new
            detail = f"Standardized dates to {fmt}."
            if unparsed:
                detail += f" {unparsed} value(s) could not be parsed and were left as-is."
            if left:
                detail += f" {left} date(s) that read two ways were left as-is."
            records.append(ChangeRecord("normalize_dates", col, changed, detail, samples))
    return frame, records


@step("normalize_numbers")
def normalize_numbers(frame, columns, params):
    records: list[ChangeRecord] = []
    for col in columns:
        def transform(v: str) -> str:
            if types.is_thousands(v):
                return types.expand_thousands(v)
            return types.clean_number(v) if types.is_number(v) else v

        new, changed, samples = _map_column(frame[col], transform)
        if changed:
            frame[col] = new
            records.append(ChangeRecord("normalize_numbers", col, changed,
                                        "Plain numbers: no currency signs or commas, and 48k as 48000.", samples))
    return frame, records


@step("map_values")
def map_values(frame, columns, params):
    """Old code to new code. ``unmapped`` decides what happens to the rest."""
    mapping = {str(k): str(v) for k, v in (params.get("map") or {}).items()}
    if params.get("file"):
        mapping = {**load_crosswalk(params["file"]), **mapping}
    unmapped = params.get("unmapped", "keep")
    if unmapped not in ("keep", "blank"):
        raise ValueError(f"map_values: unmapped must be keep or blank, not '{unmapped}'.")
    records: list[ChangeRecord] = []
    if not mapping:
        return frame, records
    if params.get("ignore_case"):
        folded = {k.strip().casefold(): v for k, v in mapping.items()}

        def find(v: str) -> str | None:
            return folded.get(v.strip().casefold())
    else:
        find = mapping.get
    # A value that is already one of the new codes counts as matched.
    targets = {v: v for v in mapping.values()}
    if params.get("ignore_case"):
        for v in mapping.values():
            targets.setdefault(v.strip().casefold(), v)

    def settle(v: str) -> str | None:
        hit = find(v)
        if hit is None:
            hit = targets.get(v)
        if hit is None and params.get("ignore_case"):
            hit = targets.get(v.strip().casefold())
        return hit

    for col in columns:
        def transform(v: str) -> str:
            hit = settle(v)
            if hit is not None:
                return hit
            return v if unmapped == "keep" else ""

        missed = sum(1 for v in frame[col] if v != "" and settle(v) is None)
        new, changed, samples = _map_column(frame[col], transform)
        if changed:
            frame[col] = new
            detail = "Applied value mapping."
            if missed:
                verb = "kept" if unmapped == "keep" else "blanked"
                detail += f" {missed} value(s) had no match and were {verb}."
            records.append(ChangeRecord("map_values", col, changed, detail, samples))
    return frame, records


def load_crosswalk(path: str | Path) -> dict[str, str]:
    """Read a two-column value map: ``from`` and ``to`` (or the first two columns)."""
    from spreadsheet_cleaner.core.io import load

    frame = load(path).frame
    names = {str(c).strip().casefold(): c for c in frame.columns}
    if frame.shape[1] < 2 and not {"from", "to"} <= set(names):
        raise ValueError(f"{Path(path).name} needs two columns: from and to.")
    source = names.get("from", frame.columns[0])
    target = names.get("to", frame.columns[1])
    return {text.unguard_formula(a): text.unguard_formula(b)
            for a, b in zip(frame[source], frame[target]) if a != "" and b != ""}


@step("fill_missing")
def fill_missing(frame, columns, params):
    value = str(params.get("value", ""))
    records: list[ChangeRecord] = []
    if value == "":
        return frame, records
    for col in columns:
        mask = frame[col] == ""
        changed = int(mask.sum())
        if changed:
            frame.loc[mask, col] = value
            records.append(ChangeRecord("fill_missing", col, changed,
                                        f"Filled blanks with '{value}'.", [("", value)]))
    return frame, records


@step("remove_hidden_characters")
def remove_hidden_characters(frame, columns, params):
    return _simple(frame, columns, "remove_hidden_characters", text.strip_hidden,
                   "Removed zero-width and control characters.")


@step("fix_encoding")
def fix_encoding(frame, columns, params):
    return _simple(frame, columns, "fix_encoding", text.repair_encoding,
                   "Repaired accents and quotes broken by a wrong file encoding.")


@step("blank_placeholders")
def blank_placeholders(frame, columns, params):
    extra = {str(v).strip().casefold() for v in params.get("values", [])}

    def transform(v: str) -> str:
        return "" if is_placeholder_null(v) or v.strip().casefold() in extra else v

    return _simple(frame, columns, "blank_placeholders", transform,
                   "Turned placeholder text such as N/A into real blanks.")


@step("remove_extra_rows")
def remove_extra_rows(
    frame: pd.DataFrame, columns: list[str], params: dict[str, Any]
) -> tuple[pd.DataFrame, list[ChangeRecord]]:
    """Take out rows that are not records: repeated headers, totals, headings, notes.

    ``lone: true`` also takes rows that hold one value and may be real records.
    """
    names = list(frame.columns)
    rows = frame.values.tolist()
    extra = [r for r in extra_rows(names, rows) if r.is_sure or params.get("lone")]
    if not extra:
        return frame, []
    removed = [RemovedRow(source_row=int(frame.index[r.position]), kept_row=None,
                          values=dict(zip(names, rows[r.position])), reason=r.kind) for r in extra]
    gone = {r.position for r in extra}
    out = frame[[i not in gone for i in range(len(frame))]]
    return out.copy(), [ChangeRecord("remove_extra_rows", None, len(extra),
                                     f"Removed {len(extra)} row(s) that are not records: {describe(extra)}.",
                                     removed=removed)]


@step("add_row_colors")
def add_row_colors(
    frame: pd.DataFrame, columns: list[str], params: dict[str, Any]
) -> tuple[pd.DataFrame, list[ChangeRecord]]:
    """Keep what a row's color says, in a column a load file can carry."""
    colors = params.get("row_colors") or {}
    values = [colors.get(int(i), "") for i in frame.index]
    if not any(values):
        return frame, []
    name = _free_name(frame, str(params.get("into") or "row_color"))
    frame.insert(len(frame.columns), name, pd.Series(values, index=frame.index, dtype=object))
    return frame, [ChangeRecord("add_row_colors", name, sum(1 for v in values if v),
                                f"Wrote each colored row's color into {name}.",
                                [("", v) for v in values if v][:_MAX_SAMPLES])]


@step("blank_excel_errors")
def blank_excel_errors(frame, columns, params):
    return _simple(frame, columns, "blank_excel_errors",
                   lambda v: "" if text.is_excel_error(v) else v,
                   "Cleared failed formulas such as #N/A.")


@step("find_replace")
def find_replace(frame, columns, params):
    find, replace = str(params.get("find", "")), str(params.get("replace", ""))
    if find == "":
        return frame, []
    flags = 0 if params.get("match_case") else re.IGNORECASE
    if params.get("regex"):
        try:
            pattern = re.compile(find, flags)
        except re.error as exc:
            raise ValueError(f"find_replace: invalid pattern: {exc}") from exc
        template: str | Callable[[re.Match[str]], str] = replace
    else:
        pattern = re.compile(re.escape(find), flags)

        def template(_m: re.Match[str]) -> str:
            return replace

    def transform(v: str) -> str:
        if params.get("whole_cell"):
            m = pattern.fullmatch(v)
            return (m.expand(replace) if isinstance(template, str) else replace) if m else v
        return pattern.sub(template, v)

    return _simple(frame, columns, "find_replace", transform,
                   f"Replaced '{find}' with '{replace}'.")


@step("pad_zeros")
def pad_zeros(frame, columns, params):
    width = int(params.get("width", 5))

    def transform(v: str) -> str:
        return v.zfill(width) if v.isascii() and v.isdigit() else v

    return _simple(frame, columns, "pad_zeros", transform,
                   f"Restored leading zeros to {width} digits.")


@step("fill_down")
def fill_down(frame, columns, params):
    records: list[ChangeRecord] = []
    for col in columns:
        new: list[str] = []
        last, samples, changed = "", [], 0
        for v in frame[col]:
            if v == "" and last != "":
                changed += 1
                if len(samples) < _MAX_SAMPLES:
                    samples.append(("", last))
                new.append(last)
            else:
                last = v or last
                new.append(v)
        if changed:
            frame[col] = pd.Series(new, index=frame.index, dtype=object)
            records.append(ChangeRecord("fill_down", col, changed,
                                        "Filled blanks with the value above.", samples))
    return frame, records


@step("normalize_phone")
def normalize_phone(frame, columns, params):
    """Phone numbers to one format. Extensions are kept; anything unclear is left alone."""
    style = params.get("format", "e164")
    if style not in ("e164", "national", "digits"):
        raise ValueError(f"normalize_phone: unknown format '{style}'.")
    country = re.sub(r"\D", "", str(params.get("country_code", "1"))) or "1"
    records: list[ChangeRecord] = []
    for col in columns:
        new, changed, samples = _map_column(
            frame[col], lambda v: contact.format_phone(v, style, country) or v
        )
        failed = sum(1 for v in frame[col]
                     if v != "" and contact.format_phone(v, style, country) is None)
        if changed or failed:
            frame[col] = new
            detail = f"Standardized phone numbers ({style})."
            if failed:
                detail += f" {failed} value(s) did not look like a full number and were left as-is."
            records.append(ChangeRecord("normalize_phone", col, changed, detail, samples))
    return frame, records


@step("normalize_state")
def normalize_state(frame, columns, params):
    style = params.get("format", "code")
    if style not in ("code", "name"):
        raise ValueError(f"normalize_state: unknown format '{style}'.")
    return _simple(frame, columns, "normalize_state",
                   lambda v: contact.format_state(v, style) or v,
                   f"Standardized US states to the {style}.")


def _simple(frame, columns, name, transform, detail):
    records: list[ChangeRecord] = []
    for col in columns:
        new, changed, samples = _map_column(frame[col], transform)
        if changed:
            frame[col] = new
            records.append(ChangeRecord(name, col, changed, detail, samples))
    return frame, records


# ---- shape steps -------------------------------------------------------------

def _free_name(frame: pd.DataFrame, name: str) -> str:
    candidate, n = name, 2
    while candidate in frame.columns:
        candidate, n = f"{name}_{n}", n + 1
    return candidate


@step("split_column")
def split_column(frame, columns, params):
    """One column into several: by delimiter, or as a full name or city/state/ZIP."""
    mode = params.get("mode", "delimiter")
    into = [str(n) for n in params.get("into", [])] or contact.SPLIT_NAMES.get(mode, [])
    if mode not in ("delimiter", *contact.SPLIT_NAMES):
        raise ValueError(f"split_column: unknown mode '{mode}'.")
    if len(into) < 2:
        raise ValueError("split_column: 'into' needs at least two new column names.")
    delimiter = str(params.get("delimiter", ","))
    if delimiter == "":
        raise ValueError("split_column: 'delimiter' cannot be empty.")

    def parts(v: str) -> list[str]:
        if mode == "full_name":
            found = contact.split_full_name(v)
        elif mode == "city_state_zip":
            found = contact.split_city_state_zip(v)
        else:
            found = [p.strip() for p in v.split(delimiter, len(into) - 1)]
        return (found + [""] * len(into))[: len(into)]

    records: list[ChangeRecord] = []
    for col in columns:
        rows = [parts(v) if v != "" else [""] * len(into) for v in frame[col]]
        at = list(frame.columns).index(col) + 1
        made: list[str] = []
        samples = [(v, " | ".join(r)) for v, r in zip(frame[col], rows) if v != ""][:_MAX_SAMPLES]
        changed = sum(1 for r in rows if sum(1 for p in r if p) > 1)
        for i, name in enumerate(into):
            values = [r[i] for r in rows]
            if mode != "delimiter" and not any(values):
                continue  # no middle names or suffixes in this file
            name = _free_name(frame, name)
            frame.insert(at + len(made), name, pd.Series(values, index=frame.index, dtype=object))
            made.append(name)
        if not params.get("keep_original", True):
            frame = frame.drop(columns=[col])
        records.append(ChangeRecord("split_column", col, changed,
                                    f"Split into {', '.join(made)}.", samples))
    return frame, records


@step("merge_columns")
def merge_columns(frame, columns, params):
    if len(columns) < 2:
        return frame, []
    separator = str(params.get("separator", " "))
    values = [separator.join(v for v in row if v != "")
              for row in frame[columns].itertuples(index=False, name=None)]
    at = min(list(frame.columns).index(c) for c in columns)
    source = frame[columns]
    if not params.get("keep_original", True):
        frame = frame.drop(columns=columns)
    else:
        at = max(list(frame.columns).index(c) for c in columns) + 1
    name = _free_name(frame, str(params.get("into") or "_".join(columns)))
    frame.insert(at, name, pd.Series(values, index=frame.index, dtype=object))
    samples = [(" | ".join(r), v) for r, v in
               zip(source.itertuples(index=False, name=None), values) if v][:_MAX_SAMPLES]
    return frame, [ChangeRecord("merge_columns", name, sum(1 for v in values if v),
                                f"Joined {', '.join(columns)} into {name}.", samples)]


@step("drop_columns")
def drop_columns(frame, columns, params):
    if not columns:
        return frame, []
    return frame.drop(columns=columns), [
        ChangeRecord("drop_columns", None, len(columns), f"Dropped column(s): {', '.join(columns)}.")
    ]


# ---- table steps -------------------------------------------------------------

@step("dedupe_rows")
def dedupe_rows(frame, columns, params):
    """Remove duplicate rows: exact copies, or every row that shares ``keys``.

    ``keep`` picks the survivor (first, last, most_complete). ``merge`` fills the
    survivor's blanks from the rows being removed. Rows whose keys are all blank
    are never treated as duplicates of each other.
    """
    keys = [k for k in params.get("keys", []) or []]
    missing = [k for k in keys if k not in frame.columns]
    if missing:
        raise ValueError(f"dedupe_rows: key column(s) not found: {', '.join(missing)}.")
    keep = params.get("keep", "first")
    if keep not in ("first", "last", "most_complete"):
        raise ValueError(f"dedupe_rows: unknown keep '{keep}'.")

    rows = list(frame.itertuples(index=False, name=None))
    names = list(frame.columns)
    key_at = [names.index(k) for k in keys]
    groups: dict[tuple, list[int]] = {}
    for i, row in enumerate(rows):
        key = tuple(re.sub(r"\s+", " ", row[j]).strip().casefold() for j in key_at) if keys else row
        if keys and not any(key):
            continue
        groups.setdefault(key, []).append(i)

    removed: list[RemovedRow] = []
    filled = conflicts = 0
    new_rows = [list(r) for r in rows]
    for members in groups.values():
        if len(members) < 2:
            continue
        if keep == "last":
            winner = members[-1]
        elif keep == "most_complete":
            winner = max(members, key=lambda i: (sum(1 for v in rows[i] if v != ""), -i))
        else:
            winner = members[0]
        for i in members:
            if i == winner:
                continue
            for j, v in enumerate(rows[i]):
                if v == "" or v == new_rows[winner][j]:
                    continue
                if new_rows[winner][j] == "" and params.get("merge"):
                    new_rows[winner][j] = v
                    filled += 1
                elif keys and v.strip().casefold() != new_rows[winner][j].strip().casefold():
                    conflicts += 1
            removed.append(RemovedRow(
                source_row=int(frame.index[i]), kept_row=int(frame.index[winner]),
                values=dict(zip(names, rows[i])),
            ))
    if not removed:
        return frame, []
    removed.sort(key=lambda r: r.source_row)
    gone = {r.source_row for r in removed}
    out = pd.DataFrame(new_rows, columns=names, index=frame.index, dtype=object)
    out = out[[i not in gone for i in out.index]]
    if keys:
        detail = f"Removed {len(removed)} row(s) sharing {', '.join(keys)}, kept the {keep.replace('_', ' ')} of each."
        if filled:
            detail += f" Filled {filled} blank(s) from the removed rows."
        if conflicts:
            detail += f" {conflicts} differing value(s) in the removed rows were not used."
    else:
        detail = f"Removed {len(removed)} exact duplicate row(s), kept the {keep.replace('_', ' ')} of each."
    return out, [ChangeRecord("dedupe_rows", None, len(removed), detail, removed=removed)]


@step("drop_empty_columns")
def drop_empty_columns(frame, columns, params):
    empties = [c for c in frame.columns if (frame[c] == "").all()]
    records = []
    if empties:
        frame = frame.drop(columns=empties)
        records.append(ChangeRecord("drop_empty_columns", None, len(empties),
                                    f"Dropped empty column(s): {', '.join(empties)}."))
    return frame, records
