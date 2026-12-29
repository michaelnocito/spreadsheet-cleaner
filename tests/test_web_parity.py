"""The browser engine must agree with the Python engine, cell for cell.

Both run on the shipped samples and on generated messy tables.
Skipped when Node is not installed.
"""

from __future__ import annotations

import csv
import json
import os
import random
import shutil
import subprocess
from datetime import datetime
from pathlib import Path

import pytest
import yaml
from openpyxl import Workbook
from openpyxl.styles import Color, PatternFill

from spreadsheet_cleaner.clean import clean_table
from spreadsheet_cleaner.clean.recipe import Recipe, default_recipe
from spreadsheet_cleaner.core.io import load
from spreadsheet_cleaner.mapping import prepare_table, suggest_mapping, template_fields
from spreadsheet_cleaner.profiling import profile_table
from spreadsheet_cleaner.validate import find_near_duplicates, load_schema

HERE = Path(__file__).resolve().parent
SAMPLES = HERE.parent / "sample_data"
FUZZ_FILES = int(os.environ.get("PARITY_FILES", "30"))  # raise it for a deeper run
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")

POOL = {
    "date": ["03/14/2021", "2021-04-02", "14/03/2021", "4/5/21", "June 3, 2021", "3 Jun 2021",
             "05-Mar-2021", "2021-03-14 08:30:00", "3/4/2021 9:05", "March 2020", "15.06.2019",
             "02/30/2021", "1/13/2021", "3/4/55", "soon", "", "2024-01-05 08:30:00.250", "2024-01-05T08:30:00Z", "2021/7/9", "Sept 4 2020"],
    "amount": ["$1,250.00", "12,50", "1.234,56", "(75.00)", "980.5", "0", "-3", "\u20ac40", "n/a",
               "1.23457E+11", "5%", "1 200", "abc", "", "#N/A", "#DIV/0!", "48k", "$1.5K", "USD 1,200", "900 usd", "(EUR 75.00)"],
    "code": ["08102", "8102", "00007", "19103", "7", "K1A 0B1", ""],
    "company": ["Harbor & Vale LLC", "HARBOR & VALE LLC", "Vale & Harbor LLC", "Harbor & Vale, LLC",
                "Cedar Loop Clinic", "Cedar Loop Clinc", "Caf\u00e9 Luna", "Cafe Luna",
                "Caf\u00c3\u00a9 Luna", " Northgate  Dental", "Northgate Dental\u200b", "Region 1", "Region 2", "-"],
    "Contact Name": ["Hollis, Dana M", "Dr. Maria de la Cruz", "Owen Petrakis Jr.", "Cher", "O'BRIEN, pat",
                     "Vincent van Gogh", "Lee, Mary, III", "ann mcdonald", ""],
    "Home Phone": ["(856) 555-0101", "856.555.0102 x12", "+44 20 7946 0958", "555-0107", "1-856-555-0100",
                   "8565550104", "856 555 0106", "ask Dana", "0044 20 7946 0958", ""],
    "place": ["Trenton, NJ 08601", "New York, New York 10001", "Charleston West Virginia 25301",
              "Paris", "Wichita, Kansas 67202-1234", "Camden, N.J.", "Little Rock Arkansas", ""],
    "E-mail": ["a@example.com", "A@Example.com", "b@example.com", "bad@x", "c@example.com", ""],
    "flag": ["yes", "No", "YES", "y", "TRUE", "", "N/A"],
    "id": ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"],
}
STEPS = [
    {"type": "fix_encoding", "columns": "all"},
    {"type": "remove_hidden_characters", "columns": "all"},
    {"type": "trim_whitespace", "columns": "all"},
    {"type": "blank_placeholders", "columns": "all", "values": ["soon"]},
    {"type": "normalize_dates", "columns": ["date"], "format": "%d %b %Y", "day_first": True},
    {"type": "normalize_numbers", "columns": ["amount"]},
    {"type": "normalize_phone", "columns": ["Home Phone"], "format": "national", "country_code": "1"},
    {"type": "split_column", "columns": ["Contact Name"], "mode": "full_name", "into": ["f", "m", "l", "s"]},
    {"type": "split_column", "columns": ["place"], "mode": "city_state_zip", "into": ["city", "st", "zip"]},
    {"type": "split_column", "columns": ["company"], "delimiter": " ", "into": ["c1", "c2"], "keep_original": True},
    {"type": "normalize_case", "columns": ["Contact Name"], "mode": "title"},
    {"type": "normalize_state", "columns": ["st"], "format": "name"},
    {"type": "pad_zeros", "columns": ["code"], "width": 5},
    {"type": "map_values", "columns": ["flag"], "map": {"yes": "Y", "No": "N"}, "unmapped": "blank", "ignore_case": True},
    {"type": "find_replace", "columns": ["company"], "find": "(\\w+) & (\\w+)", "replace": "\\2 + \\1", "regex": True},
    {"type": "find_replace", "columns": ["city"], "find": "o", "replace": "$1.", "match_case": True},
    {"type": "merge_columns", "columns": ["f", "l"], "into": "who", "separator": " / ", "keep_original": True},
    {"type": "fill_down", "columns": ["zip"]},
    {"type": "fill_missing", "columns": ["amount"], "value": "0"},
    {"type": "dedupe_rows", "columns": "all", "keys": ["E-mail"], "keep": "most_complete", "merge": True},
    {"type": "drop_columns", "columns": ["m"]},
    {"type": "drop_empty_columns", "columns": "all"},
]
SCHEMA = {
    "target": "T", "key": "id",
    "fields": [
        {"name": "id"},
        {"name": "mail", "source": "E-mail", "type": "email", "required": True},
        {"name": "amt", "source": "amount", "type": "decimal", "min": 1, "max": 1000},
        {"name": "zip", "source": "code", "pattern": "[0-9]{5}", "max_length": 5},
        {"name": "kind", "source": "flag", "map": {"Y": "Yes", "N": "No"}, "allowed": ["Yes", "No"], "default": "No"},
        {"name": "team", "default": "Import"},
        {"name": "nothing", "source": ""},
    ],
}


HAND_KEPT_STEPS = [
    {"type": "remove_extra_rows", "columns": "all", "lone": True},
    {"type": "add_row_colors", "columns": "all", "into": "row_color"},
    {"type": "normalize_case", "columns": "all", "mode": "consistent"},
    {"type": "normalize_numbers", "columns": ["Amount"]},
]


def _hand_kept(path: Path, rng: random.Random) -> Path:
    """A list the way people keep them: headings, totals, notes, colors, habits."""
    names = ["Deal ID", "Company ID", "Deal Name", "Stage", "Role", "Amount", "Account Owner"]
    stages = ["Closed Won", "Closed Lost", "Negotiation", "NEGOTIATION", "Marketing Qualified Lead", "MQL", "WON!!",
              "Won", "Qualified", "Not Qualified"]
    roles = ["VP of Sales", "VP, Sales", "V.P. Sales", "Office Manager", "Office Mgr", "Technology", "Tech", "NJ", "nj"]
    owners = ["Dana Reyes", "D. Reyes", "Sam Ortiz", "SAM ORTIZ", "Lee van Dorn"]
    fills = [PatternFill("solid", fgColor="FFFF00"), PatternFill("solid", fgColor=Color(theme=5, tint=0.4)),
             PatternFill("solid", fgColor=Color(indexed=11)), PatternFill("solid", fgColor=Color(theme=0, tint=-0.2)),
             PatternFill("solid", fgColor="C6E0B4")]
    book = Workbook()
    sheet = book.active
    sheet.append(["Pipeline"])
    sheet.append(names)
    for i in range(rng.randint(12, 60)):
        kind = rng.random()
        if kind < 0.06:
            sheet.append([rng.choice(["East region", "Q3 deals", "C-9", "2024"])])
        elif kind < 0.1:
            sheet.append([rng.choice([None, "Total"]), None, None, rng.choice(["Subtotal", "Total for East"]), None, 1200.5])
        elif kind < 0.14:
            sheet.append(names)
        else:
            sheet.append([f"D-{1000 + i}", f"C-{rng.randint(1, 9)}", rng.choice(["Hollis Foods - Renewal", "Dana Reyes"]),
                          rng.choice(stages), rng.choice(roles),
                          rng.choice([1200, 980.5, "48k", "USD 1,200", "$1.5K", "\u20ac40" if rng.random() < 0.1 else 7]),
                          rng.choice(owners)])
        if rng.random() < 0.15:
            fill = rng.choice(fills)
            for cell in sheet[sheet.max_row][:rng.randint(1, 7)]:
                cell.fill = fill
    sheet.append(["Prepared by the sales team, do not edit"])
    book.save(path)
    return path


def _write(path: Path, rows: list[list[str]]) -> str:
    with path.open("w", newline="", encoding="utf-8") as fh:
        csv.writer(fh).writerows(rows)
    return str(path)


def _jobs(tmp: Path, fuzz: int = FUZZ_FILES) -> list[dict]:
    recipe = yaml.safe_load((SAMPLES / "contacts_recipe.yml").read_text(encoding="utf-8"))["steps"]
    schema = yaml.safe_load((SAMPLES / "contacts_target.yml").read_text(encoding="utf-8"))
    fields = template_fields(SAMPLES / "crm_template.csv")
    contacts = str(SAMPLES / "client_contacts.csv")
    jobs = [{"file": contacts}, {"file": contacts, "steps": recipe, "schema": schema, "fields": fields}]

    book = Workbook()
    sheet = book.active
    sheet.append(["Report", None, None])
    sheet.append(["zip", "when", "stamp", "amount", "ok", "note"])
    for i in range(6):
        sheet.append([8100 + i, datetime(2024, 3, 4 + i), datetime(2024, 3, 4, 9, i), 12.5 * i, i % 2 == 0,
                      "Caf\u00e9 <b>&amp; \"x\"" if i else None])
        sheet.cell(row=i + 3, column=1).number_format = "00000"
    book.create_sheet("Other").append(["x"])
    book.save(tmp / "book.xlsx")
    jobs.append({"file": str(tmp / "book.xlsx"), "xlsx_out": str(tmp / "echo.xlsx")})

    jobs += [{"file": str(_hand_kept(tmp / f"list_{n}.xlsx", random.Random(n)))} for n in range(max(4, fuzz // 3))]
    jobs += [{"file": j["file"], "steps": HAND_KEPT_STEPS} for j in jobs[3:]]

    rng = random.Random(7)
    for n in range(fuzz):
        names = list(POOL)
        rows = [[rng.choice(POOL[c]) for c in names] for _ in range(rng.randint(3, 30))]
        path = _write(tmp / f"fuzz_{n}.csv", [names, *rows])
        jobs.append({"file": path})
        jobs.append({"file": path, "steps": STEPS, "schema": SCHEMA})
    return jobs


def _python(job: dict, tmp: Path) -> dict:
    table = load(job["file"], sheet=job.get("sheet"))
    report = profile_table(table)
    recipe = Recipe.from_dict({"steps": job["steps"]}) if "steps" in job else default_recipe(report)
    result = clean_table(table, recipe)
    out = {
        "colors": {str(k): v for k, v in table.row_colors.items()},
        "header": table.header_row, "cols": list(table.frame.columns), "rows": table.frame.values.tolist(),
        "nums": table.row_numbers, "blank": table.blank_rows_ignored, "grade": report.grade,
        "types": [c.inferred_type for c in report.columns],
        "issues": sorted([i.title, i.severity.value, i.count] for i in report.issues),
        "fixes": sorted(([i.code, i.fix] for i in report.issues if i.code and i.fix), key=json.dumps),
        "steps": [s.to_dict() for s in recipe.steps],
        "clean": {
            "cols": list(result.frame.columns), "rows": result.frame.values.tolist(), "nums": result.row_numbers,
            "cells": sorted([c.source_row, c.column, c.before, c.after, c.step] for c in result.changelog.cells),
            "records": [[r.step, r.column, r.changed, r.detail] for r in result.changelog.records],
            "removed": [[r.source_row, r.kept_row, r.reason] for r in result.changelog.removed_rows],
        },
        "near": sorted([table.row_numbers[p.row_a - 1], table.row_numbers[p.row_b - 1], p.similarity]
                       for p in find_near_duplicates(table.frame).pairs),
    }
    if "schema" in job:
        path = tmp / "schema.json"
        path.write_text(json.dumps(job["schema"]), encoding="utf-8")
        made = prepare_table(result.as_table(), load_schema(path))
        out["prepare"] = {
            "ready": made.ready.values.tolist(), "fix": made.rejected.iloc[:, 2:].values.tolist(),
            "fixNums": [int(v) for v in made.rejected.iloc[:, 0]], "problems": made.rejected.iloc[:, 1].tolist(),
            "reasons": [list(r) for r in made.reasons], "unused": made.unused_columns, "empty": made.empty_fields,
        }
    if "fields" in job:
        out["mapping"] = [[m.field, m.source, m.reason]
                          for m in suggest_mapping(job["fields"], list(result.frame.columns))]
    return out


def test_browser_engine_matches_python(tmp_path: Path):
    jobs = _jobs(tmp_path)
    request = tmp_path / "request.json"
    request.write_text(json.dumps(jobs), encoding="utf-8")
    run = subprocess.run(["node", str(HERE / "web_runner.mjs"), str(request)],
                         capture_output=True, text=True, encoding="utf-8")
    assert run.returncode == 0, run.stderr[-2000:]
    for job, web in zip(jobs, json.loads(run.stdout), strict=True):
        ours = _python(job, tmp_path)
        web["fixes"] = sorted(([i[0], i[5]] for i in web["issues"] if i[5] and i[0] != "date_formats"),
                              key=json.dumps)
        web["issues"] = sorted([i[3], i[1], i[4]] for i in web["issues"])
        web["clean"]["cells"].sort()
        web["near"].sort()
        ours["fixes"] = sorted(ours["fixes"], key=json.dumps)
        for key, value in ours.items():
            assert web[key] == value, f"{Path(job['file']).name}: {key}"


def test_excel_written_in_the_browser_opens_in_python(tmp_path: Path):
    jobs = [j for j in _jobs(tmp_path, 0) if j.get("xlsx_out")]
    request = tmp_path / "request.json"
    request.write_text(json.dumps(jobs), encoding="utf-8")
    subprocess.run(["node", str(HERE / "web_runner.mjs"), str(request)], check=True, capture_output=True)
    assert load(jobs[0]["xlsx_out"]).frame.equals(load(jobs[0]["file"]).frame)
