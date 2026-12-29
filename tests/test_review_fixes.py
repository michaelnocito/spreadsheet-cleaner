"""Regression tests for the data-handling fixes in v0.5.1."""

from __future__ import annotations

import csv
import json
import subprocess
import zipfile
from datetime import datetime
from pathlib import Path

import pandas as pd
import pytest
from openpyxl import Workbook, load_workbook
from typer.testing import CliRunner

from spreadsheet_cleaner import load_schema, profile
from spreadsheet_cleaner.clean import clean_table, write_frame
from spreadsheet_cleaner.clean.recipe import Recipe
from spreadsheet_cleaner.clean.steps import load_crosswalk
from spreadsheet_cleaner.cli import app
from spreadsheet_cleaner.core import text, types
from spreadsheet_cleaner.core.io import load
from tests.test_migration import CONTACTS, SAMPLES, run_step, write_rows
from tests.test_web_parity import HERE, _python, pytestmark as needs_node


@pytest.mark.parametrize("rows, header, first", [
    ([["Name", "", ""], ["a@example.com", "Bob", "Carol"]], 1, "a@example.com"),
    ([["ID", "", ""], ["1001", "Bob", "3/4/2024"], ["1002", "Al", "3/5/2024"]], 1, "1001"),
    ([["Client export"], ["Region", "2023", "2024"], ["East", "5", "6"]], 2, "East"),
    ([["Weekly hours"], ["Name", "1/1/2024", "1/8/2024"], ["Dana", "5", "6"]], 2, "Dana"),
    ([["Report"], ["Name", "2024-01-01", "Amount"], ["Dana", "5", "6"]], 2, "Dana"),
    ([["Name", "", ""], ["Dana", "3/4/2024", "x"], ["Al", "3/5/2024", "y"]], 1, "Dana"),
    ([["Client export"], ["Name", "City", "State"], ["Dana", "Camden", "NJ"]], 2, "Dana"),
])
def test_header_detection_never_eats_a_data_row(tmp_path: Path, rows: list[list[str]], header: int, first: str):
    loaded = load(write_rows(tmp_path / "t.csv", rows))
    assert loaded.header_row == header
    assert loaded.frame.iloc[0, 0] == first


def _patch(path: Path, member: str, old: bytes, new: bytes) -> Path:
    """Edit one file inside an .xlsx, for content openpyxl will not write itself."""
    with zipfile.ZipFile(path) as src:
        parts = {name: src.read(name) for name in src.namelist()}
    assert old in parts[member]
    parts[member] = parts[member].replace(old, new)
    with zipfile.ZipFile(path, "w") as out:
        for name, data in parts.items():
            out.writestr(name, data)
    return path


def _book(path: Path) -> Path:
    book = Workbook()
    sheet = book.active
    sheet.append(["id", "amount", "note"])
    for i in range(5):
        sheet.append([777000 + i, 10 + i, "ok"])
    sheet["B3"] = "#REF!"
    sheet["C4"] = "#N/A"
    book.save(path)
    return _patch(path, "xl/worksheets/sheet1.xml", b">777000<", b">12345678901234567<")


def test_excel_errors_are_reported_and_never_load(tmp_path: Path):
    path = _book(tmp_path / "b.xlsx")
    table = load(path)
    assert table.frame.loc[1, "amount"] == "#REF!"
    report = profile(path)
    issue = next(i for i in report.issues if i.code == "excel_errors")
    assert issue.count == 2 and issue.severity.value == "error"
    assert [c.inferred_type for c in report.columns][1] == "integer"
    schema = tmp_path / "s.json"
    schema.write_text(json.dumps({"target": "T", "fields": [{"name": "note"}, {"name": "amount"}]}))
    from spreadsheet_cleaner.mapping import prepare_table
    made = prepare_table(table, load_schema(schema))
    assert list(made.rejected["source_row"]) == ["3", "4"]
    assert "holds an Excel error" in made.rejected["problems"][0]
    fixed = clean_table(table, Recipe.from_dict({"steps": [issue.fix]}))
    assert fixed.frame.loc[1, "amount"] == "" and len(fixed.changelog.cells) == 2


def test_long_ids_survive_excel(tmp_path: Path):
    assert load(_book(tmp_path / "b.xlsx")).frame.loc[0, "id"] == "12345678901234567"


def test_a_value_already_in_the_new_codes_is_not_blanked():
    made = run_step({"s": ["a", "b", "zzz"]}, "map_values", ["s"], map={"a": "B"},
                    unmapped="blank", ignore_case=True)
    assert list(made.frame["s"]) == ["B", "B", ""]
    assert "1 value(s) had no match" in made.changelog.records[0].detail


def test_change_log_lists_joined_and_split_values():
    made = run_step({"f": ["Dana", ""], "l": ["Hollis", ""]}, "merge_columns", ["f", "l"], into="who")
    assert [(c.source_row, c.column, c.before, c.after) for c in made.changelog.cells] == [
        (2, "who", "", "Dana Hollis")]


@pytest.mark.parametrize("raw, expected", [
    ("2024-01-01 12:34:56.789", "2024-01-01 12:34:56.789"),
    ("2024-01-01 12:34:56.1234567", "2024-01-01 12:34:56.1234567"),
    ("2024-01-01T12:34:56Z", "2024-01-01 12:34:56Z"),
    ("2024-01-01 00:00:00.5", "2024-01-01 00:00:00.5"),
    ("2024-01-01 12:34:56.000", "2024-01-01 12:34:56"),
    ("2024-01-01 00:00:00.000", "2024-01-01"),
])
def test_dates_keep_every_part_of_the_time(raw: str, expected: str):
    assert list(run_step({"d": [raw]}, "normalize_dates", ["d"]).frame["d"]) == [expected]
    assert types.is_date(raw)


@pytest.mark.parametrize("value, safe", [
    ("=1+1", False), ("@SUM(A1)", False), ("+cmd|x", False), ("-2+cmd", False), ("\tx", False),
    ("+1+2", False), ("+1-856-555-0105", False), ("+1 -2", False), ("'=1", False), ("'-1", False),
    ("-75.00", True), ("+1 (856) 555-0105", True), ("+18565550105", True), ("--", True),
    ("'Smith'-Jones", True), ("O'Brien", True), ("-", True), ("Dana", True), ("", True),
])
def test_review_files_never_run_client_text(value: str, safe: bool):
    assert (text.guard_formula(value) == value) is safe
    assert text.unguard_formula(text.guard_formula(value)) == value


def test_guard_is_only_in_files_people_open(tmp_path: Path):
    frame = pd.DataFrame({"from": ["=1+1"], "to": ["-5"]}, dtype=object)
    assert "\n=1+1,-5" in write_frame(frame, tmp_path / "load.csv").read_text(encoding="utf-8")
    review = write_frame(frame, tmp_path / "review.csv", for_excel=True)
    assert "\n'=1+1,-5" in review.read_text(encoding="utf-8-sig")
    assert load_crosswalk(review) == {"=1+1": "-5"}
    book = load_workbook(write_frame(frame, tmp_path / "t.xlsx"))
    assert book.active["A2"].data_type == "s" and book.active["A2"].value == "=1+1"


def test_cli_checks_options_before_the_file_and_suggests_prepare(tmp_path: Path):
    run = CliRunner().invoke(app, ["prepare", str(tmp_path / "gone.csv"), "--schema", str(tmp_path / "no.yml")])
    assert run.exit_code == 2 and "no.yml" in run.output and "gone.csv" not in run.output
    run = CliRunner().invoke(app, ["prepare", str(CONTACTS), "--schema", str(SAMPLES / "contacts_target.yml"),
                                   "--no-clean", "--recipe", str(tmp_path / "no.yml"), "--out", str(tmp_path)])
    assert run.exit_code == 1 and "ready to load" in run.output
    run = CliRunner().invoke(app, ["init-schema", str(CONTACTS), "--template", str(SAMPLES / "crm_template.csv"),
                                   "--recipe", str(SAMPLES / "contacts_recipe.yml"), "--out", str(tmp_path / "o.yml")])
    assert run.exit_code == 0, run.output
    assert "prepare client_contacts.csv --schema o.yml --recipe contacts_recipe.yml" in run.output


@needs_node
def test_browser_agrees_on_every_fix(tmp_path: Path):
    jobs = []
    for n, rows in enumerate([
        [["Name", "", ""], ["a@example.com", "Bob", "Carol"]],
        [["Client export"], ["Region", "2023", "2024"], ["East", "5", "6"]],
        [["Report"], ["Name", "2024-01-01", "Amount"], ["Dana", "5", "6"]],
        [["Name", "", ""], ["Dana", "3/4/2024", "x"], ["Al", "3/5/2024", "y"]],
        [["Weekly"], ["Name", "1/1/2024", "1/8/2024"], ["Dana", "5", "6"]],
        [["", ""], ["T"], [], ["1001", "x", "3/4/2024"], ["1002", "y", "3/5/2024"]],
    ]):
        jobs.append({"file": str(write_rows(tmp_path / f"h{n}.csv", rows))})
    values = [["id", "code", "who", "stamp", "n"],
              ["1", "a", "Jos\u00e9", "2024-01-01 12:34:56.789", "5"], ["2", "b", "Zo\u00eb-Ann", "2024-01-01T12:34:56Z", "#N/A"],
              ["3", "zz", "\u0661\u0662", "2024-01-01 00:00:00.000", "#DIV/0!"], ["4", "B", "a b", "3/4/2024 9:05", "7"]]
    path = str(write_rows(tmp_path / "v.csv", values))
    steps = [{"type": "map_values", "columns": ["code"], "map": {"a": "B"}, "unmapped": "blank", "ignore_case": True},
             {"type": "normalize_dates", "columns": ["stamp"]},
             {"type": "find_replace", "columns": ["who"], "find": r"\b(\w)(\w+)\b", "replace": r"\2\1", "regex": True}]
    for pattern in (r"\w+", r"[\w\-]+", r"\d+", r"\W*\w+\W*\w*", r"(?P<x>\w)\D+", r"\S+\s+\S+", r"[^\s]+"):
        jobs.append({"file": path, "steps": steps, "schema": {"target": "T", "fields": [
            {"name": "id"}, {"name": "who", "pattern": pattern}, {"name": "n"}, {"name": "code"}]}})
    jobs.append({"file": path, "steps": [{"type": "blank_excel_errors", "columns": "all"}]})
    jobs.append({"file": str(_book(tmp_path / "b.xlsx"))})
    old = Workbook()
    old.epoch = datetime(1904, 1, 1)
    old.active.append(["when", "x"])
    old.active.append([datetime(2024, 3, 4), "y"])
    old.save(tmp_path / "e.xlsx")
    old.save(tmp_path / "single.xlsx")
    _patch(tmp_path / "single.xlsx", "xl/workbook.xml", b'date1904="1"', b"date1904='1'")
    jobs += [{"file": str(tmp_path / "e.xlsx")}, {"file": str(tmp_path / "single.xlsx")}]
    request = tmp_path / "r.json"
    request.write_text(json.dumps(jobs), encoding="utf-8")
    run = subprocess.run(["node", str(HERE / "web_runner.mjs"), str(request)], capture_output=True, text=True, encoding="utf-8")
    assert run.returncode == 0, run.stderr[-2000:]
    webs = json.loads(run.stdout)
    for job, web in zip(jobs, webs, strict=True):
        ours = _python(job, tmp_path)
        web["clean"]["cells"].sort()
        web["issues"] = sorted([i[3], i[1], i[4]] for i in web["issues"])
        for key in ("header", "cols", "rows", "nums", "types", "issues", "clean", *(["prepare"] if "schema" in job else [])):
            assert web[key] == ours[key], f"{job}: {key}"
    assert webs[-1]["rows"][0][0] == "2024-03-04"


@needs_node
def test_browser_csv_guard_matches_python(tmp_path: Path):
    cells = ["=1+1", "@x", "+cmd", "-2+cmd", "\tx", "-75.00", "+1 (856) 555-0105", "-", "Dana", "a,b", "'=x",
             "+1+2", "+1-856-555-0105", "+1 -2", "'-1", "--", "'Smith'-Jones", "+18565550105", "-(5)", "-$5"]
    script = tmp_path / "g.mjs"
    web = HERE.parent / "web/src"
    script.write_text(
        "import { readFileSync } from 'node:fs';\n"
        f"const c = readFileSync({json.dumps(str(web / 'xlsx.js'))}, 'utf8') + readFileSync({json.dumps(str(web / 'engine.js'))}, 'utf8');\n"
        "const SC = new Function(c + '\\nreturn SC;')();\n"
        f"process.stdout.write(SC.toCsv(['h', 'k'], {json.dumps([[c, 'k'] for c in cells])}, true));", encoding="utf-8")
    out = subprocess.run(["node", str(script)], capture_output=True, check=True).stdout.decode("utf-8-sig")
    got = [r[0] for r in csv.reader(out.splitlines(keepends=True))][1:]
    assert got == [text.guard_formula(c) for c in cells]
