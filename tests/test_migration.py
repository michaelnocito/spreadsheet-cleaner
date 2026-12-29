"""Tests for the migration features added in v0.5.0."""

from __future__ import annotations

import csv
from datetime import datetime
from pathlib import Path

import pandas as pd
import pytest
from openpyxl import Workbook
from typer.testing import CliRunner

from spreadsheet_cleaner import load_recipe, load_schema, prepare, profile, suggest_mapping
from spreadsheet_cleaner.clean import change_log_frame, clean_table, contact
from spreadsheet_cleaner.clean.recipe import Recipe, Step
from spreadsheet_cleaner.cli import app
from spreadsheet_cleaner.core import text, types
from spreadsheet_cleaner.core.io import LoadError, LoadedTable, load
from spreadsheet_cleaner.core.similar import group_similar
from spreadsheet_cleaner.mapping import prepare_table

SAMPLES = Path(__file__).resolve().parent.parent / "sample_data"
CONTACTS = SAMPLES / "client_contacts.csv"


def table(columns: dict[str, list[str]]) -> LoadedTable:
    return LoadedTable(frame=pd.DataFrame(columns, dtype=object), source=Path("made_up.csv"))


def run_step(columns: dict[str, list[str]], step_type: str, on="all", **params):
    return clean_table(table(columns), Recipe([Step(step_type, on, params)]))


def write_rows(path: Path, rows: list[list[str]], **kw) -> Path:
    with path.open("w", newline="", encoding="utf-8") as fh:
        csv.writer(fh, **kw).writerows(rows)
    return path


# ---- ingest ------------------------------------------------------------------

def test_title_rows_are_skipped_and_reported():
    loaded = load(CONTACTS)
    assert loaded.header_row == 4
    assert list(loaded.frame.columns)[0] == "Client ID"
    assert loaded.row_numbers[0] == 5
    assert any(i.code == "header_row" for i in profile(CONTACTS).issues)


def test_header_row_can_be_set(tmp_path: Path):
    path = write_rows(tmp_path / "t.csv", [["x", "y", "z"], ["a", "b", "c"], ["1", "2", "3"]])
    assert list(load(path).frame.columns) == ["x", "y", "z"]
    assert list(load(path, header_row=2).frame.columns) == ["a", "b", "c"]
    with pytest.raises(LoadError):
        load(path, header_row=9)


def test_uneven_rows_keep_every_value(tmp_path: Path):
    path = write_rows(tmp_path / "t.csv", [["a", "b"], ["1", "2", "3"], ["4"]])
    frame = load(path).frame
    assert list(frame.columns) == ["a", "b", "(unnamed column 3)"]
    assert frame.values.tolist() == [["1", "2", "3"], ["4", "", ""]]


@pytest.mark.parametrize("delimiter", [",", ";", "\t", "|"])
def test_delimiters(tmp_path: Path, delimiter: str):
    path = write_rows(tmp_path / "t.txt", [["id", "name"], ["1", "Rome"], ["2", "Oslo"]],
                      delimiter=delimiter)
    assert load(path).frame["name"].tolist() == ["Rome", "Oslo"]


def test_excel_keeps_padded_ids_and_plain_dates(tmp_path: Path):
    book = Workbook()
    sheet = book.active
    sheet.append(["zip", "started", "big"])
    sheet.append([8102, datetime(2024, 3, 4), 12345678901234])
    sheet["A2"].number_format = "00000"
    path = tmp_path / "t.xlsx"
    book.save(path)
    assert load(path).frame.values.tolist() == [["08102", "2024-03-04", "12345678901234"]]


def test_old_or_locked_excel_says_so(tmp_path: Path):
    path = tmp_path / "old.xls"
    path.write_bytes(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 64)
    with pytest.raises(LoadError, match="password protected or saved in the old"):
        load(path)


# ---- values that quietly go wrong -------------------------------------------

def test_decimal_comma_is_not_a_thousands_separator():
    assert types.clean_number("12,50") == "12.50"
    assert types.clean_number("1.234,56") == "1234.56"
    assert types.clean_number("$1,234,567") == "1234567"
    assert types.clean_number("(1,250.00)") == "-1250.00"


def test_date_order_comes_from_the_column():
    assert types.date_order(["03/04/2024", "25/12/2024"]) == "day_first"
    assert types.date_order(["03/04/2024", "12/25/2024"]) == "month_first"
    assert types.date_order(["25/12/2024", "12/25/2024"]) == "mixed"
    assert types.date_order(["03/04/2024"]) == "unknown"


def test_default_clean_reads_day_first_columns_day_first():
    out = clean_table(table({"when": ["03/04/2024", "25/12/2024", "13/01/2024"]}))
    assert out.frame["when"].tolist() == ["2024-04-03", "2024-12-25", "2024-01-13"]


def test_default_clean_leaves_mixed_order_dates_alone():
    out = clean_table(table({"when": ["03/04/2024", "25/12/2024", "12/25/2024"], "id": ["1", "2", "3"]}))
    assert out.frame["when"].tolist() == ["03/04/2024", "2024-12-25", "2024-12-25"]


def test_dates_never_lose_a_time_or_gain_a_day():
    out = run_step({"when": ["2024-03-04 09:30:00", "March 2024"]}, "normalize_dates")
    assert out.frame["when"].tolist() == ["2024-03-04 09:30:00", "March 2024"]


def test_lost_zeros_and_rounded_numbers_are_found():
    report = profile_of({"Zip": ["08102", "8360", "19103"], "Card": ["1.23457E+11", "4", "5"]})
    codes = {i.code for i in report.issues}
    assert {"lost_zeros", "rounded_numbers"} <= codes


def profile_of(columns):
    from spreadsheet_cleaner.profiling import profile_table

    return profile_table(table(columns))


def test_hidden_characters_and_broken_encoding():
    assert text.strip_hidden("Acme\u200b") == "Acme"
    assert text.repair_encoding("Jos\u00c3\u00a9") == "Jos\u00e9"
    assert text.repair_encoding("O\u00e2\u20ac\u2122Brien") == "O\u2019Brien"
    assert text.repair_encoding("Jos\u00e9") == "Jos\u00e9"


# ---- steps -------------------------------------------------------------------

@pytest.mark.parametrize("raw, expected", [
    ("Hollis, Dana M", ["Dana", "M", "Hollis", ""]),
    ("Dr. Maria de la Cruz", ["Maria", "", "de la Cruz", ""]),
    ("Owen Petrakis Jr.", ["Owen", "", "Petrakis", "Jr."]),
    ("Cher", ["Cher", "", "", ""]),
])
def test_split_full_name(raw, expected):
    assert contact.split_full_name(raw) == expected


@pytest.mark.parametrize("raw, expected", [
    ("Trenton, NJ 08601", ["Trenton", "NJ", "08601"]),
    ("Vineland, New Jersey 08360", ["Vineland", "NJ", "08360"]),
    ("Charleston West Virginia 25301", ["Charleston", "WV", "25301"]),
    ("Paris", ["Paris", "", ""]),
])
def test_split_city_state_zip(raw, expected):
    assert contact.split_city_state_zip(raw) == expected


@pytest.mark.parametrize("raw, expected", [
    ("(856) 555-0101", "+18565550101"),
    ("856.555.0102 x12", "+18565550102 x12"),
    ("+44 20 7946 0958", "+442079460958"),
    ("555-0107", None),
    ("ask Dana", None),
])
def test_format_phone(raw, expected):
    assert contact.format_phone(raw) == expected


def test_split_and_merge_columns():
    out = run_step({"code": ["A-1-x", "B", ""]}, "split_column", ["code"],
                   delimiter="-", into=["p", "q"], keep_original=False)
    assert out.frame.to_dict("list") == {"p": ["A", "B", ""], "q": ["1-x", "", ""]}
    out = run_step({"a": ["1", ""], "b": ["2", "3"], "c": ["", "4"]}, "merge_columns",
                   ["a", "b", "c"], into="all", separator="/", keep_original=False)
    assert out.frame["all"].tolist() == ["1/2", "3/4"]


def test_small_steps():
    assert run_step({"a": ["N/A", "x", "TBD"]}, "blank_placeholders", values=["tbd"]).frame["a"].tolist() == ["", "x", ""]
    assert run_step({"a": ["x", "", "y", ""]}, "fill_down").frame["a"].tolist() == ["x", "x", "y", "y"]
    assert run_step({"a": ["8102", "19103", "K1A"]}, "pad_zeros", width=5).frame["a"].tolist() == ["08102", "19103", "K1A"]
    assert run_step({"a": ["a.b", "ab"]}, "find_replace", find=".", replace="-").frame["a"].tolist() == ["a-b", "ab"]
    assert run_step({"a": ["n. jersey", "Texas", "??"]}, "normalize_state").frame["a"].tolist() == ["NJ", "TX", "??"]
    assert run_step({"a": ["O'BRIEN mcdonald"]}, "normalize_case", mode="title").frame["a"].tolist() == ["O'Brien McDonald"]


def test_value_map_counts_what_it_could_not_match(tmp_path: Path):
    walk = write_rows(tmp_path / "w.csv", [["from", "to", "rows"], ["A", "Active", "3"], ["I", "Inactive", "1"]])
    kept = run_step({"s": ["A", "I", "X"]}, "map_values", file=str(walk))
    assert kept.frame["s"].tolist() == ["Active", "Inactive", "X"]
    assert "1 value(s) had no match" in kept.changelog.records[0].detail
    blanked = run_step({"s": ["A", "X"]}, "map_values", map={"A": "Active"}, unmapped="blank")
    assert blanked.frame["s"].tolist() == ["Active", ""]


def test_similar_values_group_but_numbers_do_not():
    groups = group_similar(["Vale & Harbor LLC", "Harbor & Vale LLC", "Harbor & Vale LLC",
                            "Cedar Loop Clinic", "Cedar Loop Clinc", "Region 1", "Region 2"])
    assert [g.canonical for g in groups] == ["Harbor & Vale LLC", "Cedar Loop Clinc"] or \
           [g.canonical for g in groups] == ["Harbor & Vale LLC", "Cedar Loop Clinic"]
    assert not any("Region 1" in g.values for g in groups)


def test_dedupe_by_key_keeps_the_fullest_and_fills_blanks():
    out = run_step({"email": ["A@x.com", "a@x.com", "", ""], "phone": ["", "1", "2", "3"],
                    "city": ["Rome", "", "", ""], "tag": ["p", "q", "", ""]},
                   "dedupe_rows", keys=["email"], keep="most_complete", merge=True)
    assert out.frame.values.tolist() == [["A@x.com", "1", "Rome", "p"], ["", "2", "", ""], ["", "3", "", ""]]
    removed = out.changelog.removed_rows
    assert [(r.source_row, r.kept_row) for r in removed] == [(3, 2)]
    assert "1 differing value(s)" in out.changelog.records[0].detail


def test_change_log_lists_every_cell_with_its_original_row():
    out = run_step({"a": [" x", "y ", "z"]}, "trim_whitespace")
    log = change_log_frame(out)
    assert log.values.tolist() == [["2", "a", " x", "x", "trim_whitespace"],
                                   ["3", "a", "y ", "y", "trim_whitespace"]] or \
           log.values.tolist() == [[2, "a", " x", "x", "trim_whitespace"],
                                   [3, "a", "y ", "y", "trim_whitespace"]]


# ---- mapping and load-ready files --------------------------------------------

def test_suggest_mapping_uses_meaning_and_never_reuses_a_column():
    matches = suggest_mapping(["Last Name", "Email", "Start Date", "Fax"],
                              ["surname", "E-mail", "HireDate", "Shoe Size"])
    assert [m.source for m in matches] == ["surname", "E-mail", "HireDate", ""]


def test_sample_contacts_split_into_ready_and_to_fix():
    result = prepare(CONTACTS, SAMPLES / "contacts_target.yml",
                     recipe=load_recipe(SAMPLES / "contacts_recipe.yml"))
    assert (len(result.ready), len(result.rejected)) == (14, 3)
    assert list(result.ready.columns)[:3] == ["External ID", "First Name", "Last Name"]
    assert result.rejected["source_row"].tolist() == ["10", "16", "19"]
    assert "Status is not an allowed value: X" in result.rejected["problems"][1]
    assert "08102" in result.ready["Postal Code"].tolist()


def test_repeated_keys_send_every_copy_to_the_fix_file(tmp_path: Path):
    schema = tmp_path / "s.yml"
    schema.write_text("target: T\nkey: id\nfields:\n  - {name: id}\n  - {name: city, default: Rome}\n",
                      encoding="utf-8")
    result = prepare_table(table({"id": ["1", "2", "1"]}), load_schema(schema))
    assert result.ready.values.tolist() == [["2", "Rome"]]
    assert result.rejected["source_row"].tolist() == ["2", "4"]
    assert result.rows == 3


def test_cli_prepare_init_schema_and_values(tmp_path: Path):
    run = CliRunner().invoke
    done = run(app, ["prepare", str(CONTACTS), "-t", str(SAMPLES / "contacts_target.yml"),
                     "-r", str(SAMPLES / "contacts_recipe.yml"), "-o", str(tmp_path)])
    assert done.exit_code == 1  # rows need fixing
    assert "19 in = 14 ready + 3 to fix + 2 duplicates removed" in done.output
    assert (tmp_path / "client_contacts_load_ready.csv").exists()
    assert (tmp_path / "client_contacts_rows_to_fix.csv").exists()

    drafted = tmp_path / "t.yml"
    assert run(app, ["init-schema", str(CONTACTS), "-T", str(SAMPLES / "crm_template.csv"),
                     "-o", str(drafted)]).exit_code == 0
    assert load_schema(drafted).field_by_name("Email").source == "E-mail"

    walk = tmp_path / "v.csv"
    assert run(app, ["values", str(CONTACTS), "-c", "Company", "-o", str(walk)]).exit_code == 0
    assert "Vale & Harbor LLC,Harbor & Vale LLC,1" in walk.read_text(encoding="utf-8-sig")


# ---- desktop bridge ----------------------------------------------------------

def test_bridge_writes_load_ready_files(tmp_path: Path):
    pytest.importorskip("webview")
    from spreadsheet_cleaner.ui.app import API

    api = API()
    drafted = api.draft_schema({"file": str(CONTACTS), "out": str(tmp_path),
                                "template": str(SAMPLES / "crm_template.csv")})
    assert drafted["success"] and load_schema(drafted["path"]).field_by_name("Email").source == "E-mail"
    res = api.run({"file": str(CONTACTS), "out": str(tmp_path), "clean": True, "validate": True,
                   "schema": drafted["path"]})
    assert res["success"], res.get("error")
    labels = [f["label"] for f in res["files"]]
    assert "Load-ready file" in labels and "Change log, cell by cell" in labels
    assert res["summary"]["validate"]["ready"] + res["summary"]["validate"]["to_fix"] == 18
