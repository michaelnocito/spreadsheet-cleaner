# Spreadsheet Cleaner

### Messy file in. Load-ready file out.

Open a client's CSV or Excel file and see what would break the import. Fix it,
match its columns to the new system, and get a file that is ready to load, a
list of the rows that still need work, and a record of every change.

**[Open the app](https://michaelnocito.github.io/spreadsheet-cleaner/app/)** &nbsp;·&nbsp; [Website](https://michaelnocito.github.io/spreadsheet-cleaner/) &nbsp;·&nbsp; [Roadmap](ROADMAP.md) &nbsp;·&nbsp; [Changes](CHANGELOG.md)

An open-source tool by [Michael Nocito](https://www.linkedin.com/in/michaelnocito).

---

## Two ways to use it

| | Browser app | Python app |
|---|---|---|
| **For** | One file, right now | Scripts, repeat jobs, CI |
| **Start** | [Open the page](https://michaelnocito.github.io/spreadsheet-cleaner/app/), or save it and open it offline | `pip install -e .` from a clone |
| **Your data** | Stays in the page. The page blocks its own network access | Stays on your machine |
| **Setup file** | Saves one as JSON | Reads that same file as `--recipe` and `--schema` |

Both run the same checks and steps. A test runs them side by side on the same
files and fails if a single cell differs.

---

## Make It My Own

Fit the browser app to the system you are loading into, with the AI chat you already use.

1. Press **Make It My Own** and say what the new system expects.
2. Copy the request into your AI chat. You can read it first.
3. Paste the whole reply back. The app checks it and shows what it would do to your file. Then use it, or don't.

The app never contacts an AI. The request holds what you typed and, if you leave the box ticked,
your column names. The values used in a column go in only when you pick that column, and rows never do.
A reply can add fields, rules, value matches, and a few cleaning steps. It cannot remove data or run code.

Using Claude? The skill in `web/claude-skill/make-it-my-own/` gives the same reply format.

---

## Why it exists

Before a data migration, someone has to look at the source file the client sent
and answer one question: *will this load, and can I prove it?* The tools that do
this well are cloud services (you cannot upload a client's real records), or
enterprise suites, or pipeline frameworks that take weeks to set up for a file
you only touch once.

Spreadsheet Cleaner is the missing piece: **a fast, offline workbench for one
file at a time, with a report you can hand over.** Nothing you open ever leaves
your machine.

Every check maps to a recognized data-quality dimension (DAMA-UK 2013 /
DMBOK2), so the report reads as a standard scorecard, not ad-hoc warnings.

---

## Install the Python app

```bash
git clone https://github.com/michaelnocito/spreadsheet-cleaner.git
cd spreadsheet-cleaner
pip install -e .
```

This puts the `spreadsheet-cleaner` command on your path. You can also run it
from the repo with `python -m spreadsheet_cleaner`.

Prefer a window? `pip install -e ".[gui]"` and then `python -m spreadsheet_cleaner`
opens a three-step desktop version. There is no packaged installer yet;
[INSTALL.md](INSTALL.md) shows how to build one.

---

## From client file to load file

The repo ships a made-up client export and a CRM import template to try it on:

```bash
cd sample_data
spreadsheet-cleaner init-schema client_contacts.csv --template crm_template.csv
spreadsheet-cleaner prepare client_contacts.csv --schema contacts_target.yml --recipe contacts_recipe.yml
```

```
  client_contacts.csv -> 'CRM Contacts'
  14 row(s) ready to load, 3 to fix
  row check: 19 in = 14 ready + 3 to fix + 2 duplicates removed
         1  Email is not a valid email
         1  Email is required but blank
         1  Status is not an allowed value
```

- `init-schema --template` reads the new system's import template and matches
  your columns to its fields, with the reason beside each match for you to check.
- `prepare` writes `*_load_ready.csv` with the target's names in the target's
  order, and `*_rows_to_fix.csv` with each row's number in the original file and
  what is wrong with it. No row is ever dropped without being listed.
- `values --column Status` lists a column's values as a `from, to` file. Send it
  to whoever knows the codes, then use it as `map_file` in the schema.

---

## Quickstart

Profile a file and open the report:

```bash
spreadsheet-cleaner profile clients.xlsx --open
```

Write all three report formats into a folder:

```bash
spreadsheet-cleaner profile clients.csv --format html,md,json --out reports
```

The terminal prints a scorecard; the report files are the deliverable:

```
  clients.xlsx  -  grade B (86/100)
  11 rows x 8 columns
  5 error(s), 9 warning(s)

    Completeness  #################---    83
    Validity      ###################-    93
    Conformity    ##################--    89
    Consistency   ############--------    61
    Uniqueness    ###################-    97
    Structure     ##################--    90
```

The CLI exits non-zero when the file has hard errors, so you can gate a
migration step on it in CI.

### From Python

```python
from spreadsheet_cleaner import profile
from spreadsheet_cleaner.report import write

report = profile("clients.xlsx")
print(report.grade, report.score)        # 'B' 85.5
write(report, "reports", formats=("html", "md", "json"))
```

Try it on the included sample:

```bash
python sample_data/create_sample.py
spreadsheet-cleaner profile sample_data/messy_employees.xlsx --open
```

---

## Clean it

Profiling tells you what's wrong; `clean` fixes it, **non-destructively**. With no
recipe it builds a safe one from the profile: trim whitespace, standardize dates
to ISO, strip currency and thousands separators, make casing consistent, remove
exact duplicate rows, and drop empty columns.

```bash
spreadsheet-cleaner clean messy_employees.xlsx --save-recipe recipe.yml --open
```

```
  messy_employees.xlsx  -  cleaned
  grade B (86) -> A (98)
  19 cell change(s); 0 row(s), 1 column(s) removed
```

Your source file is never touched. You get a `*_cleaned` copy, a `*_change_log.csv`
listing every cell before and after with its original row number, a **cleaning
report** with before/after grades, and the recipe as a
small YAML/JSON file you can commit and re-run on the next delivery:

```bash
spreadsheet-cleaner clean next_delivery.xlsx --recipe recipe.yml
```

### Steps you can put in a recipe

| Step | What it does |
|---|---|
| `split_column` | Full names, "City, ST ZIP" lines, or any delimiter |
| `merge_columns` | Several columns into one |
| `map_values` | Old values to new ones, inline or from a `from, to` file |
| `dedupe_rows` | Exact copies, or rows that share `keys`; keep the first, last, or fullest, and fill its blanks from the rest |
| `normalize_dates` | One format; `day_first` settles 03/04/2024, `ambiguous: keep` leaves it alone |
| `normalize_phone` | `+18565550101`, `(856) 555-0101`, or digits; extensions kept |
| `normalize_state` | US states as codes or names |
| `normalize_case` | Title, upper, lower, or the style the column uses |
| `normalize_numbers` | Currency signs, codes, and thousands separators out; `12,50` becomes `12.50`, `48k` becomes `48000` |
| `remove_extra_rows` | Repeated headers, totals, section headings, and notes out. `lone: true` also takes rows that hold one value |
| `add_row_colors` | Writes each colored row's color into a column, `row_color` unless you name one |
| `pad_zeros` | ZIP codes and IDs that lost their leading zeros |
| `find_replace` | Text or a pattern, in one column or all |
| `fill_down`, `fill_missing` | Blanks from the row above, or with one value |
| `blank_placeholders` | N/A, null, and dashes to real blanks |
| `blank_excel_errors` | Failed formulas such as `#REF!` to blanks |
| `trim_whitespace`, `remove_hidden_characters`, `fix_encoding` | Spaces, zero-width characters, and text like `JosÃ©` |
| `drop_columns`, `drop_empty_columns` | Columns the target does not need |

A step that is not sure leaves the value alone and counts it.

Row numbers are the ones Excel shows when it opens the file, so a cell with line
breaks counts as one row. In the files meant for people (rows to fix, change log,
value list), text that Excel would run as a formula starts with an apostrophe.
The load-ready file is always exact.

Use `--dry-run` to preview the changes without writing anything. From Python:

```python
from spreadsheet_cleaner import clean, write_clean
result = clean("messy_employees.xlsx")   # or clean(path, recipe=my_recipe)
write_clean(result, "cleaned.csv")
print(result.changelog.total_changes)
```

---

## Validate it: will it load?

Cleaning fixes the format problems; `validate` answers the migration question.
Describe the **target system's contract** in a small schema file - field names,
source-column mapping, types, required/unique flags, lengths, allowed values,
patterns, ranges, and lookups against reference files - then run the file
against it:

```bash
spreadsheet-cleaner init-schema clients.xlsx          # drafts a schema to edit
spreadsheet-cleaner validate clients.xlsx --schema clients_target.yml --open
```

```
  clients.xlsx vs target 'HR System - Employees'  -  FAIL (92/100)
  9 error(s), 0 warning(s)

    employee_id   <- employee_id   1 error(s)     # duplicate key
    department    <- department    2 error(s)     # value not in lookup file
    email         <- email         2 error(s)     # blank + malformed
```

Every rule maps to a data-quality dimension (including **integrity** for
lookups), the verdict is a hard PASS/FAIL, and the exit code is non-zero on
failure so a load pipeline can gate on it. The report also scans for
**near-duplicate rows** - the same record re-entered with a typo - which exact
dedupe cannot catch.

The loop in practice: `validate` the raw file (fails), `clean` it, `validate`
the cleaned copy. What remains is the list of genuine data problems that need a
human or the source system, with proof.

### Reconcile it

Before sign-off, prove nothing was lost or invented between source and
load-ready file - row counts, key coverage both directions, and control totals:

```bash
spreadsheet-cleaner reconcile clients.xlsx clients_cleaned.xlsx --key client_id --totals amount
```

```
  rows: 11 -> 11  (match)
  keys [client_id]: all present in both files
  total [amount]: 776000 -> 776000  (match)

  RECONCILED
```

---

## What it checks

| Dimension | What it looks for |
|---|---|
| **Completeness** | Missing required values, and placeholder text (`N/A`, `-`) that really means blank. |
| **Validity** | Values that do not match the column's intended type, long numbers Excel rounded, and broken accents. |
| **Conformity** | Format drift: several date or phone formats in one column, dates that read two ways, lost leading zeros, stray spaces, hidden characters. |
| **Consistency** | The same value cased or spelled more than one way (`Active` / `ACTIVE`, `Vale & Harbor LLC` / `Harbor & Vale LLC`). |
| **Uniqueness** | Duplicate rows, and duplicate values in a column that looks like a primary key. |
| **Structure** | Blank rows, empty columns, and unlabeled headers. |

For every column it also infers the type (integer, decimal, date, email, phone,
boolean, categorical, or text), reports fill rate and distinct counts, and flags
which columns are unique-key candidates.

The report is a single, self-contained HTML file, plus Markdown and JSON for
pipelines.

---

## Who it is for

- **Data migration analysts** - audit and sign off a source file before the load.
- **Data and business analysts** - understand and vet an inherited spreadsheet
  without a data-engineering stack.
- **Data-quality and ETL engineers** - a fast offline first pass on ad-hoc files.

Spreadsheet Cleaner is **not** a cloud data-prep service, an enterprise
record-matching suite, or a pipeline framework. It is a lightweight, offline
workbench.

---

## Pairs with RecordForge

[RecordForge](https://michaelnocito.github.io/recordforge/) generates realistic,
deliberately-messy test data; Spreadsheet Cleaner is the inverse - it detects and
reports exactly the problems RecordForge can inject. Because RecordForge is
seeded, the loop is reproducible, which also makes it a data-cleaning drill with
a known answer key.

See [`examples/recordforge_roundtrip.md`](examples/recordforge_roundtrip.md) for
the full round-trip, including which injected problem maps to which dimension.

---

## More from Michael Nocito

**[RecordForge](https://michaelnocito.github.io/recordforge/)** - generate
realistic, clearly-synthetic test data and documents, offline. The mirror image
of this tool.

**[Skill by Skill](https://michaelnocito.github.io/analyst-prep-kit/)** - Excel and
SQL for everyday business work, one skill at a time.

**[LinkedIn](https://www.linkedin.com/in/michaelnocito)** - implementation analyst · 8 years enterprise implementation

---

## Contributing

Found a bug or have an idea? Open an issue or a pull request. See
[`CONTRIBUTING.md`](CONTRIBUTING.md).

If this saved you time, a [star](https://github.com/michaelnocito/spreadsheet-cleaner)
helps others find it.

---

Built with Python · MIT licensed · Maintained by [Michael Nocito](https://github.com/michaelnocito)
