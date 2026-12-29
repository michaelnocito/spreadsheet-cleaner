"""Data-quality checks.

Each check inspects the loaded table and emits ``Issue`` records tagged with a
``Dimension``, while accumulating the affected/applicable counts that drive the
per-dimension scorecard. Nothing here mutates the data; this is read-only
assessment.
"""

from __future__ import annotations

import re

import pandas as pd

from spreadsheet_cleaner.core import text, types
from spreadsheet_cleaner.core.io import LoadedTable, is_missing, is_placeholder_null
from spreadsheet_cleaner.core.models import (
    ColumnProfile,
    Dimension,
    DimensionStat,
    Issue,
    Severity,
)
from spreadsheet_cleaner.core.rows import ExtraRow, describe
from spreadsheet_cleaner.core.similar import group_similar

SPECIFIC_TYPES = {"integer", "decimal", "date", "email", "phone", "boolean"}
_KEY_WORDS = {"id", "ids", "key", "code", "uuid", "guid", "pk", "ssn"}
_KEY_NAME_RE = re.compile(r"\b(?:account|acct|record|rec|customer|client|employee|member|invoice|order|case|deal|contact|vendor) "
                          r"(?:no|num|number)$|^(?:account|acct)$")
# Words that end in "id" and are not IDs.
_NOT_ID_RE = re.compile(r"(?:paid|valid|void|grid|bid|mid|raid|said|solid|liquid|hybrid|covid|kid|lid|rapid|android|aid|fluid)$")
_PERSON_COLUMN_RE = re.compile(r"\b(?:first|last|middle|given|family) ?names?\b|\b(?:fname|lname|surname|forename)\b")
_KEY_RATE = 0.9  # a column that repeats more than this is a link to another list
_FIRST_RATE = 0.5
_LINK_RATE = 0.97
_EMAIL_KEY_RATE = 0.85
_NAME_PART = r"(?:[^\W\d_a-z][^\W\d_]*(?:['\u2019-][^\W\d_]+)*\.?|(?:de|la|le|van|von|der|den|di|da|del|dos|bin|al|el|y|ten|ter)\b)"
_PERSON_RE = re.compile(rf"{_NAME_PART}(?:,?\s+{_NAME_PART}){{1,4}}")
_COMPANY_RE = re.compile(r"\b(?:llc|inc|corp|co|ltd|llp|plc|gmbh|company|group)\b", re.IGNORECASE)
_MAX_SAMPLES = 6
_CONSISTENCY_MAX_DISTINCT = 60
_ZIP_RE = re.compile(r"\b(zip|zipcode|postal|postcode)\b")
_NAME_RE = re.compile(r"\b(fullname|name)\b")


def is_phone_column(profile: ColumnProfile) -> bool:
    return profile.inferred_type == "phone" or text.is_phone_name(profile.name)


def _looks_like_key(name: str) -> bool:
    words = text.name_words(name)
    if _KEY_WORDS & set(words.split()) or _KEY_NAME_RE.search(words):
        return True
    return words.endswith("id") and not _NOT_ID_RE.search(words)


def _is_person(value: str) -> bool:
    """``Hollis, Dana M`` reads as a person, ``Osterlund Foods - Site visit`` does not."""
    known = value.title() if value.upper() == value or value.lower() == value else value
    return bool(_PERSON_RE.fullmatch(known)) and not _COMPANY_RE.search(value)


def _raw_present(series: pd.Series) -> list[str]:
    return [str(v) for v in series if not is_missing(v)]


def _has_stray_whitespace(value: str) -> bool:
    return value != value.strip() or "  " in value


def run_checks(
    table: LoadedTable, profiles: list[ColumnProfile]
) -> tuple[list[Issue], dict[Dimension, DimensionStat]]:
    frame = table.frame
    rows, cols = table.rows, table.cols
    issues: list[Issue] = []
    stats: dict[Dimension, DimensionStat] = {d: DimensionStat() for d in Dimension}

    _check_completeness(frame, profiles, rows, cols, issues, stats)

    own_key: str | None = None  # the first column that could be this list's own ID
    for profile in profiles:
        series = frame[profile.name]
        raw = _raw_present(series)
        stripped = [v.strip() for v in raw]
        inference = types.infer([v for v in stripped if not text.is_excel_error(v)])
        _check_validity(profile, inference, stripped, issues, stats)
        _check_conformity(profile, inference, raw, stripped, issues, stats)
        _check_consistency(profile, stripped, issues, stats)
        _check_hidden(profile, raw, issues)
        _check_dates(profile, stripped, issues)
        _check_lost_digits(profile, stripped, issues)
        _check_phones(profile, stripped, issues)
        _check_full_names(profile, stripped, frame.columns, issues)
        own_key = _check_key_uniqueness(profile, stripped, own_key, str(frame.columns[0]), issues, stats)

    _check_row_uniqueness(frame, rows, issues, stats)
    _check_structure(table, profiles, rows, cols, issues, stats)
    _check_colors(table, issues)

    return issues, stats


def check_extra_rows(
    table: LoadedTable, extra: list[ExtraRow], stats: dict[Dimension, DimensionStat]
) -> list[Issue]:
    """Rows counted as records that are not: headings, totals, notes, repeated headers."""
    issues: list[Issue] = []
    for is_sure in (True, False):
        rows = [r for r in extra if r.is_sure is is_sure]
        if not rows:
            continue
        samples = [
            f"Row {table.row_numbers[r.position]}: "
            + " | ".join(v for v in table.frame.iloc[r.position] if v != "")[:60]
            for r in rows[:_MAX_SAMPLES]
        ]
        if is_sure:
            stats[Dimension.STRUCTURE].add(len(rows), len(rows))
            issues.append(Issue(
                dimension=Dimension.STRUCTURE, severity=Severity.ERROR,
                title=f"{len(rows)} row(s) are not records",
                detail=f"Found {describe(rows)}. Counted as records, they would load as junk.",
                count=len(rows), samples=samples, code="extra_rows",
                fix={"type": "remove_extra_rows", "columns": "all"}, fix_is_safe=True,
            ))
        else:
            issues.append(Issue(
                dimension=Dimension.STRUCTURE, severity=Severity.WARNING,
                title=f"{len(rows)} row(s) may not be records",
                detail="They hold one value, or say Total. They may be headings, notes, or records that are missing the rest.",
                count=len(rows), samples=samples, code="lone_values",
                fix={"type": "remove_extra_rows", "columns": "all", "lone": True},
            ))
    return issues


def _check_colors(table: LoadedTable, issues: list[Issue]) -> None:
    colors = {n: table.row_colors[n] for n in table.row_numbers if n in table.row_colors}
    if not colors:
        return
    wanted = [colors.get(n, "") for n in table.row_numbers]
    if any([str(v) for v in table.frame[c]] == wanted for c in table.frame.columns):
        return  # a column already says it
    by_color: dict[str, list[int]] = {}
    for n in table.row_numbers:
        if n in colors:
            by_color.setdefault(colors[n], []).append(n)
    issues.append(
        Issue(
            dimension=Dimension.STRUCTURE,
            severity=Severity.WARNING,
            title=f"{len(colors)} row(s) are colored and no column says why",
            detail="A load file has no colors, so that meaning would be lost. Ask what it stands "
            "for, or keep the color in a column.",
            count=len(colors),
            samples=[f"{name}: row {', '.join(str(n) for n in rows[:8])}{' ...' if len(rows) > 8 else ''}"
                     for name, rows in by_color.items()][:_MAX_SAMPLES],
            code="row_colors",
            fix={"type": "add_row_colors", "columns": "all", "into": "row_color"},
        )
    )


def _check_completeness(frame, profiles, rows, cols, issues, stats):
    total_cells = rows * cols
    missing_cells = sum(p.missing for p in profiles)
    stats[Dimension.COMPLETENESS].add(missing_cells, total_cells)

    for profile in profiles:
        # Fully empty columns are reported by the structure check instead.
        if profile.missing <= 0 or profile.total == 0 or profile.present == 0:
            continue
        rate = profile.missing / profile.total
        is_key = _looks_like_key(profile.name) or profile.inferred_type == "email"
        severity = Severity.ERROR if is_key else Severity.WARNING
        issues.append(
            Issue(
                dimension=Dimension.COMPLETENESS,
                severity=severity,
                column=profile.name,
                title=f"{profile.missing} missing value(s) in '{profile.name}'",
                detail=(
                    f"{rate:.0%} of this column is blank."
                    + (" It looks like a required identifier." if is_key else "")
                ),
                count=profile.missing,
            )
        )

    placeholder = 0
    samples: list[str] = []
    for name in frame.columns:
        for v in frame[name]:
            if is_placeholder_null(v):
                placeholder += 1
                if str(v).strip() not in samples and len(samples) < _MAX_SAMPLES:
                    samples.append(str(v).strip())
    if placeholder:
        stats[Dimension.COMPLETENESS].affected += placeholder
        issues.append(
            Issue(
                dimension=Dimension.COMPLETENESS,
                severity=Severity.WARNING,
                title=f"{placeholder} cell(s) hold placeholder text that likely means missing",
                detail="Values like these read as present but are almost certainly blanks.",
                count=placeholder,
                samples=samples,
                code="placeholder",
                fix={"type": "blank_placeholders", "columns": "all"},
            )
        )

    errors = [v.strip() for name in frame.columns for v in frame[name] if text.is_excel_error(v)]
    if errors:
        stats[Dimension.VALIDITY].affected += len(errors)
        stats[Dimension.VALIDITY].applicable += len(errors)
        issues.append(
            Issue(
                dimension=Dimension.VALIDITY,
                severity=Severity.ERROR,
                title=f"{len(errors)} cell(s) hold an Excel error, not a value",
                detail="A formula failed in the original file. Ask for the real values, or make them blank.",
                count=len(errors),
                samples=list(dict.fromkeys(errors))[:_MAX_SAMPLES],
                code="excel_errors",
                fix={"type": "blank_excel_errors", "columns": "all"},
            )
        )


def _check_validity(profile, inference, stripped, issues, stats):
    if inference.inferred_type not in SPECIFIC_TYPES:
        return
    stats[Dimension.VALIDITY].applicable += len(stripped)
    violations = inference.violations
    if inference.inferred_type in ("integer", "decimal"):
        _check_amounts(profile, stripped, issues, stats)
        violations = [v for v in violations if not types.is_thousands(v)]
    if not violations:
        return
    affected = len(violations)
    stats[Dimension.VALIDITY].affected += affected
    issues.append(
        Issue(
            dimension=Dimension.VALIDITY,
            severity=Severity.ERROR if profile.type_confidence >= 0.8 else Severity.WARNING,
            column=profile.name,
            title=f"{affected} value(s) in '{profile.name}' are not a valid {inference.inferred_type}",
            detail=(
                f"The column reads as {inference.inferred_type} "
                f"({profile.type_confidence:.0%} of values), but these do not fit."
            ),
            count=affected,
            samples=violations[:_MAX_SAMPLES],
        )
    )


def _check_amounts(
    profile: ColumnProfile, stripped: list[str], issues: list[Issue], stats: dict[Dimension, DimensionStat]
) -> None:
    """Amounts written short, and amounts in more than one currency."""
    short = [v for v in stripped if types.is_thousands(v)]
    named = [types.currency_of(v) for v in stripped]
    kinds = sorted({c for c in named if c})
    if short:
        is_one_currency = len(kinds) < 2
        stats[Dimension.CONFORMITY].affected += len(short)
        issues.append(
            Issue(
                dimension=Dimension.CONFORMITY,
                severity=Severity.WARNING,
                column=profile.name,
                title=f"{len(short)} amount(s) in '{profile.name}' are written short",
                detail="48k means 48000. A number field refuses it as written.",
                count=len(short),
                samples=short[:_MAX_SAMPLES],
                code="short_amounts",
                fix={"type": "normalize_numbers", "columns": [profile.name]} if is_one_currency else None,
                fix_is_safe=is_one_currency,
            )
        )
    if len(kinds) > 1:
        issues.append(
            Issue(
                dimension=Dimension.CONSISTENCY,
                severity=Severity.ERROR,
                column=profile.name,
                title=f"'{profile.name}' mixes {len(kinds)} currencies",
                detail=f"Found {', '.join(kinds)}. Taking the signs out would make them look the "
                "same, so this column is left as it is.",
                count=sum(1 for c in named if c),
                samples=[v for v, c in zip(stripped, named) if c][:_MAX_SAMPLES],
                code="mixed_currency",
            )
        )


def _check_conformity(profile, inference, raw, stripped, issues, stats):
    stats[Dimension.CONFORMITY].applicable += len(stripped)
    affected = 0

    if inference.inferred_type == "date" and len(inference.formats) > 1:
        drifted = sum(count for _, count in inference.formats[1:])
        affected += drifted
        breakdown = ", ".join(f"{label} ({count})" for label, count in inference.formats)
        issues.append(
            Issue(
                dimension=Dimension.CONFORMITY,
                severity=Severity.WARNING,
                column=profile.name,
                title=f"'{profile.name}' mixes {len(inference.formats)} date formats",
                detail=f"Formats found: {breakdown}. Pick one target format to standardize on.",
                count=drifted,
                samples=[v for v in stripped if types.date_format_of(v)][:_MAX_SAMPLES],
                code="date_formats",
            )
        )

    whitespace = [v for v in raw if _has_stray_whitespace(v)]
    if whitespace:
        affected += len(whitespace)
        issues.append(
            Issue(
                dimension=Dimension.CONFORMITY,
                severity=Severity.WARNING,
                column=profile.name,
                title=f"{len(whitespace)} value(s) in '{profile.name}' have stray whitespace",
                detail="Leading, trailing, or doubled spaces break joins, filters, and lookups.",
                count=len(whitespace),
                samples=[repr(v) for v in whitespace[:_MAX_SAMPLES]],
                code="whitespace",
                fix={"type": "trim_whitespace", "columns": "all"},
                fix_is_safe=True,
            )
        )

    stats[Dimension.CONFORMITY].affected += min(affected, len(stripped))


def _check_consistency(profile, stripped, issues, stats):
    if not stripped or profile.inferred_type in ("integer", "decimal", "date"):
        return
    if profile.inferred_type in ("categorical", "text"):
        _check_similar(profile, stripped, issues)
    if profile.distinct > _CONSISTENCY_MAX_DISTINCT:
        return
    stats[Dimension.CONSISTENCY].applicable += len(stripped)

    groups: dict[str, dict[str, int]] = {}
    for v in stripped:
        groups.setdefault(v.casefold(), {})
        groups[v.casefold()][v] = groups[v.casefold()].get(v, 0) + 1

    affected = 0
    examples: list[str] = []
    for variants in groups.values():
        if len(variants) > 1:
            affected += sum(variants.values())
            if len(examples) < _MAX_SAMPLES:
                examples.append(" / ".join(sorted(variants)))
    if affected:
        stats[Dimension.CONSISTENCY].affected += affected
        issues.append(
            Issue(
                dimension=Dimension.CONSISTENCY,
                severity=Severity.WARNING,
                column=profile.name,
                title=f"'{profile.name}' spells the same value more than one way",
                detail="A computer treats these as different categories, so counts and pivots split.",
                count=affected,
                samples=examples,
                code="casing",
                fix={"type": "normalize_case", "columns": [profile.name], "mode": "lower" if profile.inferred_type == "email" else "consistent"},
                fix_is_safe=True,
            )
        )


def _check_key_uniqueness(profile, stripped, own_key, first_column, issues, stats):
    """Flag repeats in an ID. A column that repeats a lot is a link to another list,
    such as a company ID on every deal, and repeats are right there."""
    is_email = profile.inferred_type == "email"
    if not stripped or not (_looks_like_key(profile.name) or is_email):
        return own_key
    if is_email:
        stripped = [v.casefold() for v in stripped]
    distinct = len(set(stripped))
    # The first column is nearly always the list's own ID. One named plainly "ID" always is.
    is_first = profile.name == first_column
    is_named_id = text.name_words(profile.name) == "id"
    needed = (0 if is_named_id else _EMAIL_KEY_RATE if is_email else _LINK_RATE if own_key
              else _FIRST_RATE if is_first else _KEY_RATE)
    if distinct < needed * len(stripped):
        return own_key
    if not is_email:
        own_key = own_key or profile.name
    duplicates = len(stripped) - distinct
    stats[Dimension.UNIQUENESS].add(duplicates, len(stripped))
    if duplicates <= 0:
        return own_key
    seen: dict[str, int] = {}
    for v in stripped:
        seen[v] = seen.get(v, 0) + 1
    dupes = [v for v, c in seen.items() if c > 1]
    issues.append(
        Issue(
            dimension=Dimension.UNIQUENESS,
            severity=Severity.ERROR,
            column=profile.name,
            title=(f"{duplicates} row(s) reuse an address already in '{profile.name}'" if is_email else
                   f"'{profile.name}' looks like an identifier but has {duplicates} duplicate value(s)"),
            detail="A key must be unique before it can load. Check that these are the same record before merging.",
            count=duplicates,
            samples=dupes[:_MAX_SAMPLES],
            code="duplicate_key",
            fix={"type": "dedupe_rows", "columns": "all", "keys": [profile.name],
                 "keep": "most_complete", "merge": True},
        )
    )
    return own_key


def _check_row_uniqueness(frame, rows, issues, stats):
    if rows == 0:
        return
    dup_rows = int(frame.duplicated(keep="first").sum())
    stats[Dimension.UNIQUENESS].add(dup_rows, rows)
    if dup_rows:
        issues.append(
            Issue(
                dimension=Dimension.UNIQUENESS,
                severity=Severity.WARNING,
                title=f"{dup_rows} fully duplicate row(s)",
                detail="These rows repeat another row exactly and should be reviewed for merge.",
                count=dup_rows,
                code="duplicate_rows",
                fix={"type": "dedupe_rows", "columns": "all"},
                fix_is_safe=True,
            )
        )


def _check_similar(profile, stripped, issues):
    """Near-miss spellings that casing alone does not explain."""
    if _looks_like_key(profile.name):
        return
    # Typo matching only where values repeat: in a free-text column, "Maria Lopez"
    # and "Mario Lopez" are two people.
    is_person = bool(_PERSON_COLUMN_RE.search(text.name_words(profile.name)))
    groups = group_similar(stripped, typos=profile.inferred_type == "categorical" and not is_person)
    if not groups:
        return
    mapping = {v: g.canonical for g in groups for v in g.values if v != g.canonical}
    counts: dict[str, int] = {}
    for v in stripped:
        counts[v] = counts.get(v, 0) + 1
    issues.append(
        Issue(
            dimension=Dimension.CONSISTENCY,
            severity=Severity.WARNING,
            column=profile.name,
            title=f"'{profile.name}' has {len(groups)} group(s) of values that look like the same thing",
            detail="Check each group, then merge the ones that really match.",
            count=sum(counts[v] for v in mapping),
            samples=[" / ".join(g.values) for g in groups[:_MAX_SAMPLES]],
            code="similar_values",
            fix={"type": "map_values", "columns": [profile.name], "map": mapping},
        )
    )


def _check_hidden(profile, raw, issues):
    # A broken accent can contain a control character of its own, so judge the
    # repaired text.
    hidden = [v for v in raw if text.has_hidden(text.repair_encoding(v))]
    if hidden:
        issues.append(
            Issue(
                dimension=Dimension.CONFORMITY,
                severity=Severity.WARNING,
                column=profile.name,
                title=f"{len(hidden)} value(s) in '{profile.name}' hold hidden characters",
                detail="They look right on screen but fail lookups, joins, and key matches.",
                count=len(hidden),
                samples=[ascii(v) for v in hidden[:_MAX_SAMPLES]],
                code="hidden_characters",
                fix={"type": "remove_hidden_characters", "columns": "all"},
                fix_is_safe=True,
            )
        )
    broken = [v for v in raw if text.has_broken_encoding(v)]
    if broken:
        issues.append(
            Issue(
                dimension=Dimension.VALIDITY,
                severity=Severity.WARNING,
                column=profile.name,
                title=f"{len(broken)} value(s) in '{profile.name}' have broken accents or quotes",
                detail="The file was saved in one encoding and opened in another.",
                count=len(broken),
                samples=[f"{v} -> {text.repair_encoding(v)}" for v in broken[:_MAX_SAMPLES]],
                code="broken_encoding",
                fix={"type": "fix_encoding", "columns": "all"},
                fix_is_safe=True,
            )
        )


def _check_dates(profile, stripped, issues):
    if profile.inferred_type != "date" or profile.date_order in ("month_first", "day_first"):
        return
    unclear = [v for v in stripped if types.is_ambiguous_date(v)]
    if not unclear:
        return
    mixed = profile.date_order == "mixed"
    issues.append(
        Issue(
            dimension=Dimension.CONFORMITY,
            severity=Severity.WARNING,
            column=profile.name,
            title=f"{len(unclear)} date(s) in '{profile.name}' could be read two ways",
            detail=(
                "This column holds both month-first and day-first dates, so these are left "
                "as they are. Ask whoever sent the file."
                if mixed
                else "Nothing in the column proves the order. They are read month first "
                "unless you say day first."
            ),
            count=len(unclear),
            samples=unclear[:_MAX_SAMPLES],
            code="ambiguous_dates",
            fix=None if mixed else {
                "type": "normalize_dates", "columns": [profile.name],
                "format": "%Y-%m-%d", "day_first": True,
            },
        )
    )


def _check_lost_digits(profile, stripped, issues):
    rounded = [v for v in stripped if types.is_scientific(v)]
    if rounded:
        issues.append(
            Issue(
                dimension=Dimension.VALIDITY,
                severity=Severity.ERROR,
                column=profile.name,
                title=f"{len(rounded)} long number(s) in '{profile.name}' were rounded by Excel",
                detail="Values like 1.23457E+11 have lost their last digits. Ask for a new export "
                "with this column formatted as text.",
                count=len(rounded),
                samples=rounded[:_MAX_SAMPLES],
                code="rounded_numbers",
            )
        )
    digits = [v for v in stripped if v.isascii() and v.isdigit()]
    if not digits or len(digits) < len(stripped) * 0.5:
        return
    longest = max(len(v) for v in digits)
    padded = [v for v in digits if v[0] == "0" and len(v) == longest]
    if _ZIP_RE.search(text.name_words(profile.name)):
        width, short = 5, [v for v in digits if len(v) in (3, 4)]
    elif padded and longest > 1:
        width, short = longest, [v for v in digits if len(v) < longest]
    else:
        return
    if short:
        issues.append(
            Issue(
                dimension=Dimension.CONFORMITY,
                severity=Severity.WARNING,
                column=profile.name,
                title=f"{len(short)} value(s) in '{profile.name}' lost their leading zeros",
                detail=f"The full codes here are {width} digits long, so 0s were dropped from the front.",
                count=len(short),
                samples=short[:_MAX_SAMPLES],
                code="lost_zeros",
                fix={"type": "pad_zeros", "columns": [profile.name], "width": width},
            )
        )


def _check_phones(profile, stripped, issues):
    if not is_phone_column(profile):
        return
    shapes = {re.sub(r"\d", "9", v) for v in stripped if types.is_phone(v)}
    if len(shapes) < 2:
        return
    issues.append(
        Issue(
            dimension=Dimension.CONFORMITY,
            severity=Severity.WARNING,
            column=profile.name,
            title=f"'{profile.name}' writes phone numbers {len(shapes)} different ways",
            detail="Most systems want one format, such as +15551234567.",
            count=len(stripped),
            samples=stripped[:_MAX_SAMPLES],
            code="phone_formats",
            fix={"type": "normalize_phone", "columns": [profile.name],
                 "format": "e164", "country_code": "1"},
        )
    )


def _check_full_names(profile, stripped, columns, issues):
    words = text.name_words(profile.name)
    if not _NAME_RE.search(words) or re.search(r"\b(first|last|middle|company|account|product|user|file)\b", words):
        return
    others = [text.name_words(str(c)) for c in columns]
    if any(re.search(r"\b(last ?name|surname|lname)\b", o) for o in others):
        return
    people = [v for v in stripped if _is_person(v)]
    if len(people) < max(2, len(stripped) * 0.8) or profile.distinct_rate < 0.5:
        return
    prefix = "" if words in ("name", "full name", "fullname") else profile.name + " "
    into = [f"{prefix}{part}" for part in ("first_name", "middle_name", "last_name", "suffix")]
    issues.append(
        Issue(
            dimension=Dimension.STRUCTURE,
            severity=Severity.INFO,
            column=profile.name,
            title=f"'{profile.name}' holds first and last names together",
            detail="Most target systems store them in separate fields.",
            count=len(people),
            samples=people[:_MAX_SAMPLES],
            code="full_names",
            fix={"type": "split_column", "columns": [profile.name], "mode": "full_name", "into": into},
        )
    )


def _check_structure(table, profiles, rows, cols, issues, stats):
    blank_cols = [p.name for p in profiles if p.present == 0]
    unnamed = [p.name for p in profiles if p.name.startswith("(unnamed column")]
    stat = stats[Dimension.STRUCTURE]
    stat.applicable += rows + cols + table.blank_rows_ignored
    stat.affected += table.blank_rows_ignored + len(blank_cols)

    if table.header_row > 1:
        issues.append(
            Issue(
                dimension=Dimension.STRUCTURE,
                severity=Severity.INFO,
                title=f"Column names start on row {table.header_row}",
                detail="The line(s) above the table were read as a title and skipped.",
                count=table.header_row - 1,
                code="header_row",
            )
        )
    if table.blank_rows_ignored:
        issues.append(
            Issue(
                dimension=Dimension.STRUCTURE,
                severity=Severity.INFO,
                title=f"{table.blank_rows_ignored} fully blank row(s) ignored",
                detail="Blank rows were skipped so they do not distort the profile.",
                count=table.blank_rows_ignored,
            )
        )
    for name in blank_cols:
        issues.append(
            Issue(
                dimension=Dimension.STRUCTURE,
                severity=Severity.WARNING,
                column=name,
                title=f"Column '{name}' is completely empty",
                detail="Drop it, or confirm it is expected to arrive empty.",
                count=rows,
                code="empty_column",
                fix={"type": "drop_empty_columns", "columns": "all"},
                fix_is_safe=True,
            )
        )
    if unnamed:
        issues.append(
            Issue(
                dimension=Dimension.STRUCTURE,
                severity=Severity.INFO,
                title=f"{len(unnamed)} column(s) have no header",
                detail="Unlabeled columns are hard to map to a target field.",
                count=len(unnamed),
                samples=unnamed[:_MAX_SAMPLES],
            )
        )
