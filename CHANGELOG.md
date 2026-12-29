# Changes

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
