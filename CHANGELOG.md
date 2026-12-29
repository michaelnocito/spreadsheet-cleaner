# Changes

## 0.6.0 (2026-12-29)

**New**
- Make It My Own, in the browser app: copy a request to the AI chat you already use, paste the
  reply back, and get your new system's fields, rules, and column matches. The app never contacts
  an AI. It checks the reply, shows what it would do to your file, and keeps what you had.
- A Claude skill with the same reply format, in `web/claude-skill/make-it-my-own/`.

## 0.5.2 (2026-12-28)

**New**
- Rows that are not records are found: repeated headers, totals, section headings, and notes. The
  sure ones are removed with the safe fixes, logged, and counted apart from duplicates. Rows that
  might be real records are only pointed out.
- Row colors in Excel files that no column explains are reported, and `add_row_colors` keeps them.
- Short forms are offered as matches: MQL and Marketing Qualified Lead, Mgr and Manager.
- A field can be checked against another file in the browser app, such as a company ID on a deal.
- Amounts such as `48000 USD` read as numbers, and `48k` becomes 48000 in a number column.
- A column that mixes currencies is reported and left as it is.

**Fixed**
- Matching capital letters could spread NEGOTIATION over Negotiation when it was typed more often.
  Values now follow the style the column uses.
- False alarms: a company ID that repeats across deals, account owners, email opt-in flags, and
  deal names read as people.

## 0.5.1 (2026-12-28)

**Fixed**
- Failed Excel formulas (`#N/A`, `#REF!`) loaded as blanks without a word. They are now
  reported, kept out of the load-ready file, and can be cleared with `blank_excel_errors`.
- The browser app rounded whole numbers longer than about 15 digits in Excel files.
- A header with only a few names filled in could be skipped as a title, along with the first record.
- Value matching that ignores capitals could blank a value that was already a new code.
- Fractions of a second and a UTC "Z" were dropped when dates were standardized.
- Values made by a join or a split were missing from the change log.
- Client text starting with `=`, `+`, `-`, or `@` could run as a formula in review files and `.xlsx` output.
- Patterns such as `\w+` refused accented letters in the browser app and accepted them in Python.
- Some workbooks with the 1904 date setting read four years early in the browser app.
- `prepare` checks the schema and recipe before it reads the file, and `init-schema --template` suggests `prepare`.

## 0.5.0 (2026-12-28)

**New**
- Browser app at `/app/`: the whole job on one page, with no install and no network access.
- `prepare`: a load-ready file in the target's layout, and a file of rows to fix with reasons.
- `init-schema --template`: matches your columns to a target's import template.
- `values`: a column's values as a crosswalk to fill in.
- Schema fields can carry `map`, `map_file`, and `default`.
- Steps: split, join, merge records by key, phones, US states, padding, fill down, find and
  replace, placeholders, hidden characters, broken accents, drop columns.
- Findings for dates that read two ways, lost zeros, numbers Excel rounded, look-alike values,
  hidden characters, broken accents, phone formats, and names in one column.
- A change log of every cell, with original row numbers.
- Reads `.tsv` and `.txt`, title rows above the header, and uneven rows.

**Fixed**
- `12,50` was read as 1250. It is now 12.50.
- Day-first columns were read month first when a date fit both.
- A time of day was dropped when dates were standardized, and "March 2024" gained a day.
- ZIP codes and IDs formatted `00000` in Excel lost their zeros.
- A title row above the header stopped a CSV from opening.
- Title case turned "O'Brien's" into "O'Brien'S".
- Links to a packaged installer that was never published.

**Changed**
- The desktop window and the website have a cleaner look.
- Reading and checking large columns is several times faster.
