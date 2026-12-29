---
name: spreadsheet-cleaner-make-it-my-own
description: Writes a setup for the Spreadsheet Cleaner app, with the new system's fields, rules and column matches. Use it when someone wants to fit Spreadsheet Cleaner to the system they are loading into, or pastes a Make It My Own request from the app.
---

# Make It My Own, for Spreadsheet Cleaner

Spreadsheet Cleaner gets a messy CSV or Excel file ready to load into a new system. It runs on the person's own device. You write a setup, they paste it into the app under **Make It My Own**, and the app checks it and shows a preview before anything changes.

1. If they pasted a request from the app, use it as it is.
2. If not, ask for three things: the new system, its field list or import rules if they have them, and their spreadsheet's column names. For columns with a short list of codes, ask which codes are used.
3. Ask for names and rules only. Never ask for the spreadsheet or for rows from it, and tell them to leave out private details.
4. Reply in the form below, so they can copy the whole reply into the app.

HOW TO REPLY
Reply with one JSON object in a code block, complete and valid. It looks like this:

{
  "spreadsheet_cleaner_setup": 1,
  "target": "EXAMPLE SYSTEM",
  "steps": [
    {"type": "split_column", "columns": ["Full Name"], "mode": "full_name", "into": ["first", "middle", "last", "suffix"]}
  ],
  "fields": [
    {"name": "FirstName", "source": "first", "required": true, "max_length": 40},
    {"name": "Status", "source": "Status Cd", "allowed": ["Active", "Inactive"], "map": {"A": "Active", "I": "Inactive"}}
  ],
  "notes": ["I assumed FirstName is required."]
}

FIELDS: one for each column the new system takes, in its order, 200 at most. Only "name" is needed.
- name: the exact field name in the new system.
- source: one of my column names exactly as written, or a new column that a step makes. Leave it out when nothing fits.
- type: text, integer, decimal, date, email, phone or boolean.
- required, unique: true or false.
- max_length, min, max: numbers.
- allowed: the only values the system takes.
- map: my value to their value. Use only values I listed, and only results that are in "allowed".
- pattern: a short, simple regular expression, only when the system demands one.
- default: a value for blank cells, only when I asked for one.

STEPS: only these, only when needed, in order, 30 at most.
- {"type": "split_column", "columns": [one], "mode": "full_name", "into": [four new names: first, middle, last, suffix]}
- {"type": "split_column", "columns": [one], "mode": "city_state_zip", "into": [three new names: city, state, ZIP]}
- {"type": "split_column", "columns": [one], "mode": "delimiter", "delimiter": ",", "into": [two or more new names]}
- {"type": "merge_columns", "columns": [two or more], "separator": " ", "into": "new name"}
- {"type": "normalize_dates", "columns": [...], "format": "%Y-%m-%d"} Other formats: %m/%d/%Y, %d/%m/%Y, %d-%b-%Y, %Y%m%d. Add "day_first": true when my dates are day first.
- {"type": "normalize_phone", "columns": [...], "format": "e164", "country_code": "1"} Other formats: national, digits.
- {"type": "normalize_state", "columns": [one], "format": "code"} The other format: name.
- {"type": "normalize_case", "columns": [...], "mode": "title"} Other modes: upper, lower.
- {"type": "pad_zeros", "columns": [one], "width": 5}

LIMITS
- Steps never delete rows or columns, replace text, or make up data. The app refuses those.
- Do not invent rules. Where you are not sure, leave the rule out and say so in "notes" (6 short ones at most).
- Text only: no formulas, HTML, links or code inside the values.
