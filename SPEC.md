# Spreadsheet Cleaner - Architecture Spec

## Overview

Spreadsheet Cleaner is an offline workbench for pre-migration data quality. It
profiles, cleans, and validates messy CSV / Excel files and exports a
per-dimension quality report. Fully offline: no network calls in the analysis
or cleaning path. Delivered as a `pip` library, a CLI, a desktop app, and a
one-page browser app whose JavaScript engine must match the Python one.

**Phase B (shipped, v0.1.0):** the profiling engine, robust ingest, type
inference, the data-quality checks, and the HTML / Markdown / JSON report, plus
the CLI and Python API.

**Phase C (shipped, v0.2.0):** the cleaning engine - deterministic a-la-carte
steps, a change log, recipe files (YAML/JSON), a smart default recipe built from
the profile, non-destructive output, a before/after cleaning report, and the
`clean` CLI command / `clean()` API.

**Phase E (shipped, v0.4.0):** the desktop app - a pywebview bridge (`ui/app.py`)
over the same engine, a three-step Zinc & Sky wizard (`ui/ui.html`, no CDN),
starter-schema drafting, an opt-in update check, and a PyInstaller + Inno Setup
Windows installer. The bridge contract is
`run(payload) -> {"success", "files", "folder", "summary"}` or
`{"success": False, "error", "files": []}`; it never raises into the window.

**Phase F (shipped, v0.5.0):** migration prep - column matching against an
import template, load-ready and rows-to-fix files, value crosswalks, contact and
shape steps, key-based record merging, a cell-level change log, safer reading of
dates, numbers, headers, and padded IDs, and the browser app.

**Phase D (shipped, v0.3.0):** migration validation - target schema files
(YAML/JSON) describing the destination's contract, the rule engine (required /
type / length / allowed / pattern / range / unique / lookup, each mapped to a
dimension including INTEGRITY), near-duplicate detection (difflib similarity
with signature blocking, hard row cap), source-vs-cleaned reconciliation
(row counts, key coverage, control totals), a PASS/FAIL validation report, and
the `validate` / `init-schema` / `reconcile` CLI commands.

---

## Repo / Package

- Repo name: `spreadsheet-cleaner`
- Python package: `spreadsheet_cleaner`
- Entry points: CLI (`spreadsheet-cleaner`) and `python -m spreadsheet_cleaner`
- Python: 3.10+

---

## Package Structure

```
spreadsheet_cleaner/
├── __init__.py            # public API: profile(); __version__
├── __main__.py            # python -m spreadsheet_cleaner → CLI (GUI in Phase E)
├── cli.py                 # Typer CLI: `profile`
├── core/
│   ├── __init__.py
│   ├── models.py          # Dimension, Severity, Issue, ColumnProfile,
│   │                      #   DimensionStat, QualityReport (+ scoring)
│   ├── io.py              # LoadedTable, load() - CSV/Excel ingest, blank rows,
│   │                      #   encoding/delimiter sniff, OneDrive guard
│   ├── types.py           # column type inference + per-value violations + formats
│   ├── text.py            # hidden characters, encoding repair, fingerprints, names
│   ├── similar.py         # groups of look-alike values (fingerprint, typo, short forms)
│   ├── rows.py            # rows that are not records: headings, totals, notes
│   └── colors.py          # row colors that no column explains
├── profiling/
│   ├── __init__.py        # profile_table(), profile_file() - orchestrators
│   ├── columns.py         # profile_column() - per-column stats
│   └── checks.py          # run_checks() - dimension checks → Issues + stats
├── clean/
│   ├── __init__.py        # clean_table/clean_file/write_clean, CleanResult
│   ├── steps.py           # the cleaning transforms + STEP_REGISTRY
│   ├── contact.py         # phones, US states, people's names, city lines
│   ├── recipe.py          # Recipe/Step, load/save YAML+JSON, default_recipe()
│   └── changelog.py       # ChangeLog, ChangeRecord
├── validate/
│   ├── __init__.py        # validate_table/validate_file, starter_schema_yaml()
│   ├── schema.py          # TargetSchema/FieldSpec/Lookup, load_schema()
│   ├── rules.py           # the rule engine → ValidationReport (PASS/FAIL)
│   ├── dedupe.py          # near-duplicate rows (difflib + blocking, row cap)
│   └── reconcile.py       # counts / key coverage / control totals
├── mapping/
│   ├── suggest.py         # match target fields to source columns, with reasons
│   └── prepare.py         # load-ready rows vs rows to fix, + writers
└── report/
    ├── __init__.py        # render(), write() dispatch
    ├── html.py            # self-contained Zinc & Sky quality report (no CDN)
    ├── markdown.py        # Markdown quality report
    ├── json_report.py     # machine-readable JSON report
    ├── clean_report.py    # before/after + change-log report (HTML/Markdown)
│   └── validate_report.py # PASS/FAIL "will it load?" report (HTML/Markdown)
└── ui/
    ├── __init__.py
    ├── app.py             # pywebview bridge: API.run/draft_schema/pickers/update
    └── ui.html            # 3-step desktop wizard (Zinc & Sky, no CDN)
```

The browser app lives beside the package:

```
web/
├── build.py               # inlines everything into docs/app/index.html
└── src/
    ├── engine.js          # port of the Python engine (checks, steps, mapping)
    ├── mine.js            # Make It My Own: the request, and the checks on the reply
    ├── mine_format.txt    # the reply format, shared by the app and the Claude skill
    ├── xlsx.js            # small .xlsx reader and writer, no dependencies
    ├── core.js            # working state and heavy work, in a Web Worker
    ├── report.js          # the sign-off report
    ├── ui.js, style.css, page.html, header.txt
    └── fonts/
```

Contract: a rule changed in one engine is changed in both.
`tests/test_web_parity.py` runs the two on the samples and on generated messy
tables and compares findings, steps, cells, removed rows, and load files. The
page's Content-Security-Policy blocks all connections, and it stores nothing but
the color choice. Its setup file is one JSON object that `load_recipe` and
`load_schema` both read.

Repo root also holds the desktop build files: `main.py` (frozen entry script),
`SpreadsheetCleaner.spec` (PyInstaller), `installer.iss` (Inno Setup), and
`INSTALL.md`. See INSTALL.md for the build and the verification procedure.

---

## Data model (`core/models.py`)

- `Dimension` - the DAMA data-quality dimensions checked: `COMPLETENESS`,
  `UNIQUENESS`, `VALIDITY`, `CONSISTENCY`, `CONFORMITY`, `STRUCTURE`. Each carries
  a `label` and `description`. `DIMENSION_ORDER` fixes report order.
- `Severity` - `INFO`, `WARNING`, `ERROR`, with a `rank` for sorting.
- `Issue` - one finding: dimension, severity, optional `column`, title, detail,
  affected `count`, and up to a handful of sample values.
- `ColumnProfile` - name, inferred type and confidence, totals, fill/distinct
  rates, unique-key flag, top values, min/max, lengths, and format breakdown.
- `DimensionStat` - `affected` vs. `applicable` counts; `score` = `100 * (1 -
  affected/applicable)`.
- `QualityReport` - source, sheet, timestamp, version, row/col counts, the list
  of `ColumnProfile`, the list of `Issue`, and the per-dimension `DimensionStat`.
  Computes overall `score` (mean of dimension scores), `grade` (A-F), and error /
  warning counts.

## Scoring

Each dimension scores `100 * (1 - affected/applicable)`, where the denominator is
the number of values that check applied to (e.g. present cells for validity, rows
for uniqueness). Overall score is the mean of the six dimension scores; grade is
A (>=95), B (>=85), C (>=70), D (>=50), else F. The report shows the
affected/applicable basis for every dimension so the number is defensible.

## Ingest contract (`core/io.py`)

- Everything loads as **strings**; blanks are preserved as empty strings.
  Nothing is silently coerced or dropped - the profiler sees the raw file.
- Text files (`.csv`, `.tsv`, `.txt`): encoding sniff (`utf-8-sig`, `utf-8`,
  `cp1252`, `latin-1`); the delimiter is whichever of `, ; tab |` splits the most
  lines evenly. Uneven rows keep every value.
- Title lines above the table are skipped and reported; `header_row` overrides.
- `row_numbers` keeps each row's number in the original file through every step.
- Excel: `openpyxl`, sheet selectable by name (first sheet default), sheet list
  reported. Cells formatted `00000` keep their zeros. `zipfile.BadZipFile` is caught and explained (the OneDrive
  not-yet-downloaded trap).
- Fully-blank rows are dropped and counted; a cell is missing if it is
  null/NaN or whitespace-only. Placeholder nulls (`N/A`, `-`, ...) are detected
  as present-but-likely-missing.
- Errors raise `LoadError` with a human-readable message. No stack trace reaches
  the user.

---

## API and CLI contract

- `from spreadsheet_cleaner import profile; report = profile(path, sheet=None)`
  returns a `QualityReport`.
- `from spreadsheet_cleaner.report import render, write` renders a report to a
  string (`render(report, "html"|"md"|"json")`) or writes files (`write(report,
  out_dir, formats)`).
- `spreadsheet-cleaner profile FILE [--sheet] [--format html,md,json] [--out DIR]
  [--open] [--quiet]`; also `clean`, `init-schema [--template]`, `prepare`,
  `values`, `validate`, `reconcile`. Exit code is `1` when the file has hard errors (so CI can
  gate on it), `2` on load failure, `0` otherwise.

---

## Non-negotiables (see CLAUDE.md)

- No network calls in ingest, profiling, or reporting.
- Read-only: the profiler never modifies the source file. When cleaning lands
  (Phase C) it writes a copy and a change log; it never overwrites the source.
- Every finding maps to a `Dimension`. If a check does not fit a dimension, the
  dimension list grows deliberately, not the check.
- All output is portable and offline: the HTML report embeds its own CSS, no CDN.
