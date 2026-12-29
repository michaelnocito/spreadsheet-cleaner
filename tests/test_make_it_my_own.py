"""A pasted AI reply is text from a stranger: only what the app offers may get through."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
sys.path.insert(0, str(REPO / "web"))
import build  # noqa: E402

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")
COLS = ["Client ID", "Full Name", "E-mail", "Status Cd", "Zip", "Signup"]
GOOD = {
    "spreadsheet_cleaner_setup": 1, "target": "Harbor CRM",
    "steps": [
        {"type": "split_column", "columns": ["Full Name"], "mode": "full_name", "into": ["first", "mid", "last", "suf"]},
        {"type": "pad_zeros", "columns": ["zip"], "width": 5},
    ],
    "fields": [
        {"name": "FirstName", "source": "first", "required": True, "max_length": 40},
        {"name": "Email", "source": "e-mail", "type": "email", "unique": True},
        {"name": "Status", "source": "Status Cd", "allowed": ["Active", "Inactive"], "map": {"A": "Active", "I": "Inactive"}},
        {"name": "Zip", "source": "Zip", "pattern": "[0-9]{5}"},
    ],
    "notes": ["I assumed Email is unique."],
}


def _run(*jobs: dict) -> list:
    run = subprocess.run(["node", str(HERE / "mine_runner.mjs")], input=json.dumps(jobs), capture_output=True,
                         text=True, encoding="utf-8", timeout=30)
    assert run.returncode == 0, run.stderr[-1500:]
    return json.loads(run.stdout)


def _check(setup: object, cols: list[str] | None = COLS) -> dict:
    return _run({"text": setup if isinstance(setup, str) else json.dumps(setup), "cols": cols})[0]


def _field(**rules: object) -> dict:
    return _check({"spreadsheet_cleaner_setup": 1, "fields": [{"name": "F", **rules}]})


def test_a_good_reply_gives_a_working_setup() -> None:
    csv = [COLS, ["1", "Hollis, Dana M", "d@example.com", "A", "8102", ""]]
    got = _run({"text": json.dumps(GOOD), "cols": COLS, "csv": csv})[0]
    assert got["left"] == [] and got["setup"]["target"] == "Harbor CRM" and got["notes"] == GOOD["notes"]
    assert got["ready"] == [["Dana", "d@example.com", "Active", "08102"]]


@pytest.mark.parametrize("wrap", [
    "Sure! Here is your setup:\n```json\n{}\n```\nLet me know {{if}} it's right.",
    "I used {{braces}} above. {} Want changes?", "\n\n{}"])
def test_chat_wording_around_the_answer_is_fine(wrap: str) -> None:
    text = wrap.replace("{{", "<<").replace("}}", ">>").replace("{}", json.dumps(GOOD, indent=2))
    assert len(_check(text.replace("<<", "{").replace(">>", "}"))["setup"]["fields"]) == 4


def test_curly_quotes_and_extra_commas_are_mended() -> None:
    text = json.dumps(GOOD).replace('"', "\u201c").replace("]}", ",]}", 1)
    assert _check(text)["setup"]["target"] == "Harbor CRM"


def test_the_last_setup_wins_and_the_request_is_not_a_reply() -> None:
    ask = _run({"request": {"system": "X", "columns": [{"name": "A"}]}})[0]
    assert "looks like the request" in _check(ask)["error"]
    assert _check(ask + json.dumps(GOOD))["setup"]["target"] == "Harbor CRM"
    later = {**GOOD, "target": "Second"}
    assert _check(json.dumps(GOOD) + "\nSorry, corrected:\n" + json.dumps(later))["setup"]["target"] == "Second"


@pytest.mark.parametrize("text,says", [
    ("", "Paste the reply"), ("I can't help with that.", "No setup was found"), (json.dumps(GOOD)[:300], "cut off"),
    (json.dumps(GOOD).replace('"required": true', '"required": yes'), "valid JSON"), ("[1, 2]", "No setup"), ("{" * 5000, "No setup"),
    ('{"fields": []}', "no fields"), ('{"fields": "all"}', "No setup"), ('{"spreadsheet_cleaner_setup": 1, "fields": {"a": 1}}', "no fields"),
    ("x" * 400001, "too long")], ids=[str(n) for n in range(10)])
def test_a_broken_reply_says_what_is_wrong(text: str, says: str) -> None:
    assert says in _check(text)["error"]


def test_steps_that_remove_or_make_up_data_are_refused() -> None:
    barred = ["dedupe_rows", "drop_columns", "remove_extra_rows", "find_replace", "fill_missing", "fill_down", "map_values",
              "blank_placeholders", "drop_empty_columns", "blank_excel_errors"]
    got = _check({**GOOD, "steps": [{"type": t, "columns": ["Zip"], "value": "x", "find": "a"} for t in barred]})
    assert got["setup"]["steps"] == [] and len(got["left"]) >= len(barred)


@pytest.mark.parametrize("step", [
    {"type": "run_script", "columns": ["Zip"]}, {"type": "constructor", "columns": ["Zip"]}, {"columns": ["Zip"]}, "trim",
    {"type": "pad_zeros", "columns": ["Nope"], "width": 5}, {"type": "pad_zeros", "columns": ["Zip"], "width": 9999},
    {"type": "pad_zeros", "columns": "all", "width": 5}, {"type": "normalize_dates", "columns": ["Signup"], "format": "%c"},
    {"type": "split_column", "columns": ["Zip"], "mode": "full_name", "into": ["a"]},
    {"type": "split_column", "columns": ["Zip"], "mode": "delimiter", "delimiter": "-", "into": ["a", "E-mail"]},
    {"type": "merge_columns", "columns": ["Zip", "Signup"], "into": "=1+1"}, {"type": "normalize_phone", "columns": []}])
def test_unknown_or_wrong_steps_are_left_out_with_a_reason(step: object) -> None:
    got = _check({**GOOD, "steps": [step]})
    assert got["setup"]["steps"] == [] and got["left"]


def test_original_columns_are_always_kept() -> None:
    step = {"type": "split_column", "columns": ["Full Name"], "mode": "full_name", "into": list("abcd"), "keep_original": False}
    assert _check({**GOOD, "steps": [step]})["setup"]["steps"][0]["keep_original"] is True


@pytest.mark.parametrize("bad", ["=HYPERLINK(\"x\")", "<img src=x onerror=alert(1)>", "@SUM(A1)", "a\u202eb", "n" * 101, "javascript:x"])
def test_code_and_formulas_in_text_are_refused(bad: str) -> None:
    got = _check({"spreadsheet_cleaner_setup": 1, "target": bad, "fields": [{"name": bad}, {"name": "S", "allowed": ["ok", bad], "default": bad, "map": {"a": bad}}]})
    assert got["setup"]["target"] == "New system" and [f["name"] for f in got["setup"]["fields"]] == ["S"]
    assert got["setup"]["fields"][0] == {"name": "S", "allowed": ["ok"]}


def test_wrong_rules_are_left_out_one_by_one() -> None:
    got = _field(type="uuid", required="yes", max_length=-1, min=9, max=1, allowed="A,B", source="Nope", color="red", map=["a"])
    assert got["setup"]["fields"] == [{"name": "F"}] and len(got["left"]) == 8


def test_a_match_or_default_must_be_an_allowed_value() -> None:
    got = _field(source="Status Cd", allowed=["Active"], map={"A": "Active", "I": "Gone"}, default="Maybe")
    assert got["setup"]["fields"] == [{"name": "F", "source": "Status Cd", "allowed": ["Active"], "map": {"A": "Active"}}]


@pytest.mark.parametrize("pattern,ok", [
    ("[0-9]{5}", True), ("C-[0-9]{4}(-[A-Z])?", True), ("[A-Z]+-[0-9]+", True), ("(a+)+", False), ("(a|a)*b", False), ("(a|a){2,}", False),
    (".*.*.*=", False), ("(a)\\1", False), ("(?=a)a", False), ("[", False), ("a{99999}", False), ("a{0,99999}", False), ("a?" * 30 + "a{30}", False), (".{0,200}" * 4 + "x", False), ("[A-Z]{2,3}-[0-9]{4,6}", True), ("a" * 121, False)])
def test_patterns_must_be_short_and_quick(pattern: str, ok: bool) -> None:
    assert ("pattern" in _field(pattern=pattern)["setup"]["fields"][0]) is ok


def test_a_match_for_blank_cells_cannot_override_the_value_for_blanks() -> None:
    csv = [COLS, ["1", "x", "e", "", "1", ""]]
    setup = {"fields": [{"name": "S", "source": "Status Cd", "map": {"": "Mapped", " ": "Mapped"}, "default": "Unknown"}]}
    got = _run({"text": json.dumps(setup), "cols": COLS, "csv": csv})[0]
    assert got["ready"] == [["Unknown"]] and "blank cells" in got["left"][0]


def test_odd_names_do_not_break_the_app() -> None:
    text = '{"fields": [{"name": "__proto__", "source": "Status Cd", "map": {"__proto__": "x", "constructor": "y"}}, {"name": "constructor"}]}'
    got = _check(text)
    assert [f["name"] for f in got["setup"]["fields"]] == ["__proto__", "constructor"]
    assert got["setup"]["fields"][0]["map"] == {"constructor": "y"}


def test_a_huge_reply_is_cut_down_quickly() -> None:
    start = time.time()
    got = _check({"fields": [{"name": f"F{i}", "allowed": [str(n) for n in range(210)]} for i in range(210)]})
    assert len(got["setup"]["fields"]) == 200 and len(got["setup"]["fields"][0]["allowed"]) == 200 and time.time() - start < 5


def test_with_no_file_open_only_fields_and_rules_are_used() -> None:
    got = _check(GOOD, None)
    assert got["setup"]["steps"] == [] and not any("source" in f or "map" in f for f in got["setup"]["fields"])


def test_the_request_holds_only_what_it_says() -> None:
    cols = [{"name": "Status Cd", "type": "set of values", "values": ["A", "I"]}, {"name": 'Odd "name"', "type": "text"}]
    ask = _run({"request": {"system": "Harbor CRM", "kind": "contacts", "notes": "Email is required", "columns": cols}})[0]
    assert '- "Status Cd": "A", "I"' in ask and '- "Odd \\"name\\"" (text)' in ask and "Email is required" in ask
    assert "Leave out \"source\"" in _run({"request": {"system": "X", "columns": None}})[0]


def test_the_claude_skill_uses_the_same_format() -> None:
    assert build.SKILL.read_text(encoding="utf-8") == build.build_skill(), "Run: python web/build.py"
    assert (REPO / "web/src/mine_format.txt").read_text(encoding="utf-8") in build.build_skill()


def test_a_real_reply_from_an_ai_chat_works_as_sent() -> None:
    """tests/data/ai_reply.txt is what Claude wrote for the made-up sample file, unedited."""
    cols = ["Client ID", "Contact Name", "Company", "E-mail", "Home Phone", "City State Zip", "Zip", "Status Cd", "Signup", "Balance", "Old Notes"]
    got = _check((HERE / "data/ai_reply.txt").read_text(encoding="utf-8"), cols)
    assert got["left"] == [] and len(got["setup"]["fields"]) == 5 and len(got["setup"]["steps"]) == 1
