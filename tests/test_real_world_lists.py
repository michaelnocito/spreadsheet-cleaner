"""Lists the way people keep them: headings, totals, notes, colors, and habits."""

from __future__ import annotations

import csv
import json
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml
from openpyxl import Workbook
from openpyxl.styles import Color, PatternFill

from spreadsheet_cleaner.clean import change_log_frame, clean_table
from spreadsheet_cleaner.clean.recipe import Recipe
from spreadsheet_cleaner.core import types
from spreadsheet_cleaner.core.io import load
from spreadsheet_cleaner.core.similar import group_similar, is_short_form
from spreadsheet_cleaner.mapping import prepare_table
from spreadsheet_cleaner.profiling import profile_table
from spreadsheet_cleaner.validate import load_schema

HERE = Path(__file__).resolve().parent
HEAD = ["Deal ID", "Company ID", "Deal Name", "Stage", "Amount", "Account Owner", "Email Opt-In"]


def _deals(n: int = 20) -> list[list[str]]:
    stages = ["Closed Won", "Closed Lost", "Negotiation"]
    return [[f"D-{1000 + i}", f"C-{i % 6}", f"Hollis Foods - Renewal {i}", stages[i % 3], str(1000 + i),
             ["Dana Reyes", "Sam Ortiz"][i % 2], ["Yes", "No"][i % 2]] for i in range(n)]


def _csv(path: Path, rows: list[list[str]]) -> Path:
    with path.open("w", newline="", encoding="utf-8") as fh:
        csv.writer(fh).writerows(rows)
    return path


def _codes(table) -> dict[str, object]:
    return {i.code: i for i in profile_table(table).issues}


def test_rows_that_are_not_records_come_out_and_are_logged(tmp_path: Path):
    deals = _deals()
    rows = [HEAD, ["East region"] + [""] * 6, *deals[:10], HEAD, ["Subtotal", "", "", "", "10045", "", ""],
            ["West region"] + [""] * 6, *deals[10:], ["Grand total", "", "", "", "20190", "", ""],
            ["Prepared by the sales team"] + [""] * 6]
    table = load(_csv(tmp_path / "d.csv", rows))
    assert _codes(table)["extra_rows"].count == 6
    result = clean_table(table)
    assert result.frame["Deal ID"].tolist() == [d[0] for d in deals]
    log = change_log_frame(result)
    assert set(log[log["column_name"] == "(whole row)"]["after"]) == {
        "removed, repeated header", "removed, total", "removed, section heading", "removed, note"}
    assert result.changelog.duplicates_removed == 0


def test_sparse_real_records_are_kept(tmp_path: Path):
    rows = [HEAD, *_deals(), ["D-2000"] + [""] * 6, ["", "", "Total Wine - Renewal", "", "900", "Sam Ortiz", ""],
            ["D-2001", "C-1", "Subtotal", "", "", "", ""], ["D-2002", "", "Grand total", "", "900", "", ""]]
    assert len(clean_table(load(_csv(tmp_path / "d.csv", rows))).frame) == 24


def test_one_value_rows_without_an_id_column_wait_for_a_person(tmp_path: Path):
    people = [["Dana Reyes", "Trenton", "Sales"], ["Sam Ortiz", "Camden", "Support"], ["Lee Park", "Newark", "Sales"]]
    table = load(_csv(tmp_path / "p.csv", [["Name", "City", "Team"], *people, ["Ana Silva", "", ""]]))
    issue = _codes(table)["lone_values"]
    assert not issue.fix_is_safe and len(clean_table(table).frame) == 4


def test_capitals_follow_the_column_not_the_loudest_value(tmp_path: Path):
    stages = ["NEGOTIATION"] * 9 + ["Negotiation"] * 4 + ["Closed Won"] * 8 + ["Closed Lost"] * 7 + ["closed lost"]
    rows = [["Deal", "Stage", "State"], *[[f"D-{i}", s, "NJ" if i % 9 else "Nj"] for i, s in enumerate(stages)]]
    out = clean_table(load(_csv(tmp_path / "s.csv", rows))).frame
    assert set(out["Stage"]) == {"Negotiation", "Closed Won", "Closed Lost"} and set(out["State"]) == {"NJ"}


@pytest.mark.parametrize("short,long,want", [
    ("MQL", "Marketing Qualified Lead", True), ("Office Mgr", "Office Manager", True),
    ("VP Sales", "Vice President of Sales", True), ("D. Reyes", "Dana Reyes", True),
    ("Qualified", "Not Qualified", False), ("Region 1", "Region 10", False), ("Sales", "Support", False)])
def test_short_forms(short: str, long: str, want: bool):
    assert is_short_form(short, long) is want


def test_a_short_form_that_fits_two_values_is_not_guessed():
    values = ["Customer Success"] * 9 + ["Client Services"] * 8 + ["CS"] * 2
    assert group_similar(values) == []


def test_amounts_with_codes_and_k(tmp_path: Path):
    values = ["48k", "48000 USD", "USD 1,250.50", "$1.5K", "900", "1200", "75", "80"]
    table = load(_csv(tmp_path / "m.csv", [["Deal", "Amount"], *[[f"D-{i}", v] for i, v in enumerate(values)]]))
    assert "wrong_type" not in _codes(table)
    assert clean_table(table).frame["Amount"].tolist() == ["48000", "48000", "1250.50", "1500", "900", "1200", "75", "80"]


def test_mixed_currencies_are_reported_and_left_alone(tmp_path: Path):
    values = ["$100", "\u20ac90", "$80", "70", "48k"]
    table = load(_csv(tmp_path / "m.csv", [["Deal", "Amount"], *[[f"D-{i}", v] for i, v in enumerate(values)]]))
    codes = _codes(table)
    assert "mixed_currency" in codes and not codes["short_amounts"].fix_is_safe
    assert clean_table(table).frame["Amount"].tolist() == values


def test_row_colors_are_reported_and_can_be_kept(tmp_path: Path):
    book = Workbook()
    sheet = book.active
    sheet.append(HEAD)
    for i, deal in enumerate(_deals(), start=2):
        sheet.append(deal)
        for cell in sheet[i]:
            if i in (4, 9):
                cell.fill = PatternFill("solid", fgColor="FFFF00")
    for cell in sheet[1]:
        cell.fill = PatternFill("solid", fgColor="4472C4")  # a styled header says nothing
    book.save(tmp_path / "c.xlsx")
    table = load(tmp_path / "c.xlsx")
    assert table.row_colors == {4: "yellow", 9: "yellow"}
    fix = _codes(table)["row_colors"].fix
    out = clean_table(table, Recipe.from_dict({"steps": [fix]}))
    assert [n for n, c in zip(out.row_numbers, out.frame["row_color"]) if c == "yellow"] == [4, 9]
    assert "row_colors" not in {i.code for i in profile_table(out.as_table()).issues}


def test_banded_rows_are_only_styling(tmp_path: Path):
    book = Workbook()
    sheet = book.active
    sheet.append(HEAD)
    for i, deal in enumerate(_deals(), start=2):
        sheet.append(deal)
        if i % 2:
            for cell in sheet[i]:
                cell.fill = PatternFill("solid", fgColor="DDEBF7")
    book.save(tmp_path / "b.xlsx")
    assert load(tmp_path / "b.xlsx").row_colors == {}


def test_a_clean_list_raises_no_alarm(tmp_path: Path):
    assert profile_table(load(_csv(tmp_path / "d.csv", [HEAD, *_deals(60)]))).issues == []


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")
def test_a_link_to_another_list_is_checked_the_same_in_both(tmp_path: Path):
    _csv(tmp_path / "companies.csv", [["company_id"], *[[f"C-{i}"] for i in range(5)]])  # no C-5
    deals = _csv(tmp_path / "d.csv", [HEAD, *_deals()])
    schema = {"fields": [{"name": "Company ID", "lookup": {"file": "companies.csv", "column": "company_id"}}]}
    (tmp_path / "s.yml").write_text(yaml.safe_dump(schema), encoding="utf-8")
    made = prepare_table(load(deals), load_schema(tmp_path / "s.yml"))
    assert set(made.rejected["problems"]) == {"Company ID is not in companies.csv: C-5"} and len(made.rejected) == 3
    job = {"file": str(deals), "steps": [], "schema": schema, "lists": {"Company ID": [f"C-{i}" for i in range(5)]}}
    (tmp_path / "r.json").write_text(json.dumps([job]), encoding="utf-8")
    run = subprocess.run(["node", str(HERE / "web_runner.mjs"), str(tmp_path / "r.json")],
                         capture_output=True, text=True, check=True, encoding="utf-8")
    assert json.loads(run.stdout)[0]["prepare"]["problems"] == made.rejected["problems"].tolist()


def test_codes_that_start_like_a_currency_stay_as_they_are(tmp_path: Path):
    codes = ["US-1001", "US 66", "CAD-200", "CAD200", "EUR-7", "INR.5"]
    table = load(_csv(tmp_path / "c.csv", [["Deal", "Drawing"], *[[f"D-{i}", c] for i, c in enumerate(codes)]]))
    assert clean_table(table).frame["Drawing"].tolist() == codes


@pytest.mark.parametrize("value", ["--1k", "(5k", "5k)", "$-$5k", "k", "1.2.3k"])
def test_a_malformed_short_amount_is_not_an_amount(value: str):
    assert not types.is_thousands(value)


@pytest.mark.parametrize("value,want", [("$ -5k", "-5000"), ("(1.5k)", "-1500"), ("-$2k", "-2000"), ("0.0005k", "0.5")])
def test_signed_short_amounts(value: str, want: str):
    assert types.is_thousands(value) and types.expand_thousands(value) == want


def test_a_row_emptied_by_a_step_does_not_stop_the_run(tmp_path: Path):
    table = load(_csv(tmp_path / "e.csv", [HEAD, *_deals(), ["#N/A"] * 7]))
    steps = [{"type": "blank_excel_errors", "columns": "all"}, {"type": "remove_extra_rows", "columns": "all"}]
    result = clean_table(table, Recipe.from_dict({"steps": steps}))
    assert profile_table(result.as_table()).rows == 21


def test_total_alone_needs_an_amount_that_adds_up(tmp_path: Path):
    deals = _deals()
    real = ["", "", "Total", "", "900", "", ""]
    total = ["", "", "Total", "", str(sum(int(d[4]) for d in deals) + 900), "", ""]
    table = load(_csv(tmp_path / "t.csv", [HEAD, *deals, real, total]))
    assert _codes(table)["extra_rows"].count == 1 and _codes(table)["lone_values"].count == 1
    assert "900" in clean_table(table).frame["Amount"].tolist()


def test_repeats_in_a_column_named_id_are_always_reported(tmp_path: Path):
    rows = [["Name", "ID"], *[[f"Person {i}", v] for i, v in enumerate("11112")]]
    assert "duplicate_key" in _codes(load(_csv(tmp_path / "i.csv", rows)))


def test_indexed_fills_use_the_palette(tmp_path: Path):
    book = Workbook()
    sheet = book.active
    sheet.append(HEAD)
    for i, deal in enumerate(_deals(), start=2):
        sheet.append(deal)
        index = {3: 9, 6: 10, 11: 64}.get(i)  # white, red, the system's own
        if index:
            sheet.cell(i, 1).fill = PatternFill("solid", fgColor=Color(indexed=index))
    book.save(tmp_path / "x.xlsx")
    assert load(tmp_path / "x.xlsx").row_colors == {6: "red"}
