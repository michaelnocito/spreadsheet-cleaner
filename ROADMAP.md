# Spreadsheet Cleaner Roadmap

Spreadsheet Cleaner profiles, cleans, and validates messy CSV and Excel files
before a data migration, and exports a defensible, per-dimension data-quality
report your client can sign off. It runs on your machine. No cloud, no upload,
no account. Use the browser app, the `pip` package, the CLI, or the desktop app.

Spreadsheet Cleaner is, and will stay, **open source.**

---

## What guides the roadmap

Five pillars. If a feature serves none of them, it does not ship.

1. **Private by construction** - the data you clean never leaves your machine.
   No network in the cleaning path, no telemetry, no account, air-gappable. The
   only outward request is an opt-in update check you trigger yourself.
2. **Defensible and auditable** - every check is documented and every change is
   logged before and after with counts. The output is a dated, per-dimension,
   pass/fail report. Non-destructive by default: the source file is never
   overwritten.
3. **Deterministic and reproducible** - cleaning and validation are a recipe (a
   small text file). Same recipe plus same file gives the same result. Commit the
   recipe and re-run it on next month's delivery. Data-quality QA as code,
   without a pipeline.
4. **One set of rules, wherever you run it** - a browser app for the one-off
   client file, and a `pip` library plus CLI for automation and CI, held to the
   same answers by a parity test. Reads CSV and
   Excel; writes cleaned CSV, Excel, and JSON; reports as HTML, Markdown, and JSON.
5. **Migration-aware** - not just generic cleaning, but the checks a migration
   actually needs: required-field completeness, key uniqueness, allowed values,
   format conformity, referential and lookup validation against target data,
   exact and fuzzy duplicate detection, and row-count reconciliation.

Every check maps to a recognized data-quality dimension (DAMA-UK 2013 /
DMBOK2): completeness, uniqueness, validity, consistency, conformity, and
integrity. The report reads as a standard data-quality scorecard.

---

## Who it is for

Anyone handed a messy spreadsheet who has to make it trustworthy before it
goes anywhere, and who cannot upload a client's real records to a cloud tool.

- **Data migration analysts** - profile and clean source data, validate it
  against the target's rules, and hand the client a signed-off quality report
  before the load runs.
- **Data analysts and junior analysts** - audit an inherited file, understand its
  shape, and clean it without a data-engineering stack.
- **Business analysts** - check a delivery for missing fields, duplicates, and
  format problems before it feeds a report.
- **Data-quality and ETL engineers** - a fast, offline first pass on ad-hoc files
  that do not justify a full pipeline.

**Spreadsheet Cleaner is not** a cloud data-prep service, an enterprise
record-matching suite, a pipeline framework that needs a warehouse connection
and code, or a BI visualization tool. It is a lightweight, offline workbench.

---

## Shipping order

### Shipped

**Phase B - Profiler and quality report (v0.1.0)**
- **Profiling engine** across the data-quality dimensions: per-column fill rate,
  distinct and unique counts, min/max, value lengths, top values.
- **Column-type inference** - integers, decimals, dates, emails, phones,
  booleans, categoricals, and free text, with per-cell violations flagged.
- **Robust ingest** - CSV with encoding and delimiter sniffing, Excel with sheet
  selection, blank-row handling, and the OneDrive placeholder guard.
- **The quality report** - dated, per-dimension, pass/fail, with error counts and
  sample offending values, as a self-contained HTML file (Zinc & Sky, works
  offline), Markdown, and JSON.
- **CLI** (`spreadsheet-cleaner profile`) with a CI-friendly exit code, and a
  **Python API** (`from spreadsheet_cleaner import profile`).

**Phase C - The cleaning engine (v0.2.0)**
- **A-la-carte cleaning steps** - trim whitespace, standardize casing and
  spelling, parse dates to one target format, strip currency and thousands
  separators, map values, fill blanks, remove exact duplicate rows, and drop
  empty columns.
- **Smart default recipe** - `clean` with no recipe builds a safe one from the
  profile; or write your own.
- **Change log** - every edit is recorded before and after with counts and
  samples; the cleaned output is a copy and the source is never touched.
- **Recipe files** (YAML/JSON) - an ordered, deterministic pipeline you save,
  commit, and re-run on the next delivery.
- **Cleaning report** with before/after grades, plus the `clean` CLI command and
  a `clean()` Python API.

**Phase D - Migration validation (v0.3.0)**
- **Target schemas** - describe the destination's contract in a small YAML/JSON
  file: field names, source-column mapping, types, required/unique, lengths,
  allowed values, regex patterns, numeric ranges, and lookups. `init-schema`
  drafts one from a file's profile.
- **The `validate` command** - runs the file against the schema, maps every rule
  to a data-quality dimension (including **integrity** for lookups), renders a
  PASS/FAIL report, and exits non-zero on failure so pipelines can gate on it.
- **Referential and lookup validation** against reference files.
- **Near-duplicate detection** - same record re-entered with a typo, found by
  similarity with cheap blocking; offline and deterministic.
- **The `reconcile` command** - row counts, key coverage both directions, and
  control totals between source and cleaned/load-ready file.

**Phase E - Desktop app and adoption (v0.4.0)**
- **Desktop app** (Zinc & Sky, offline, no CDN) - a three-step window: choose a
  file and sheet, tick what to run (profile, clean, validate against a target
  schema), and get the reports with a one-click Open. Drafts a starter schema
  for you if you do not have one yet.
- **Installer scripts** (PyInstaller and Inno Setup) and an opt-in Check for
  Updates that runs only when you click it. No packaged build is published yet.
- **RecordForge round-trip** - generate a dataset with known injected problems
  in RecordForge, prove Spreadsheet Cleaner detects each one, and use the pair
  as a gradable data-cleaning drill. See `examples/recordforge_roundtrip.md`.

**Phase F - Migration prep and the browser app (v0.5.0)**

Chosen from what import tools share, what data loaders reject, and what
migration guides tell people to do by hand:
- **Column matching** - a target's import template is matched to the file's
  columns by name and meaning, with the reason shown.
- **Load-ready and rows-to-fix files** - target names and order in one, original
  row numbers and plain reasons in the other, and a row count that adds up.
- **Value matching** - crosswalks from a file, with look-alike values grouped.
- **Split, join, and merge records** - names, city lines, any delimiter; records
  that share a key, keeping the fullest.
- **Contact fields** - phones, US states, ZIP codes that lost a zero.
- **Quiet data loss** - two-way dates, decimal commas, numbers Excel rounded,
  hidden characters, broken accents, title rows, uneven rows.
- **Cell-level change log** with original row numbers.
- **Lists people keep by hand** - headings, totals, and notes out of the records,
  row colors, short forms, `48k`, and links to another list.
- **Make It My Own** - the person's own AI chat drafts the setup, the app checks it.
- **Browser app** - one page, no install, no network access, same setup file.

### Later, if the need is there
- Join a second file (a lookup by key) and stack several files into one.
- Turn columns into rows and back.
- An Excel fix list with the problem cells marked, written by the Python app.
- Files past about 100,000 rows; connectors to load targets.
- Country names, provinces, and other locales.

---

*Have a use case that isn't covered? Open an issue.*

---

## Dev cockpit (not started)

**Every new app starts with one now.** This one does not have one yet, so it is owed.

The dev cockpit is the instrument panel that makes it possible to exercise one piece of the
app repeatedly without working through everything around it. The canon — the full control
list, the reasoning behind each control, and the app-applicable translation of each — is
`BUILD_PILLARS.md`, section **"A. The dev cockpit"**, in `C:\Users\Mike\Projects\play-area`.
The implementation is already written: `play-area/dev-cockpit.js` plus
`play-area/harness-lib.js` for the headless half. Copy them in; declare this app's own knobs.

What that means here:

- **Jump straight to one screen, one state, one record** — no clicking through a flow to
  reach the thing being worked on
- **Bypass auth, quotas, rate limits and paywalls** while testing (the no-fail toggle)
- **Freeze and single-step** any animation, timer, queue or polling loop
- **Slow-motion** on transitions and network timing, so what the eye missed becomes visible
- **A latency readout** — time to first paint, time to a response landing
- **Instant reset to a known seeded state**, in one keystroke
- **Layout, focus-order and hit-target overlays**
- **Every timing, threshold and limit the app's feel depends on, on a live slider**
- **A numbers dump** — one keypress writes a pasteable line plus a `<app>-tuning.txt` file.
  That file is the handoff to the next session; without it the tuning dies with the tab.
- **A headless harness** (`node <app>-harness.js`) so an agent can prove a change without
  asking a human to click

Gated behind `?dev=1` (auto-on for localhost), wrapped in `DEV:BEGIN` / `DEV:END` strip
markers, and nothing inside it load-bearing: delete the block and the app runs identically.
