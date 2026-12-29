"""Match a messy file's columns to the target's field names.

Deterministic: the same two header rows always give the same matches. A match
is a suggestion with a stated reason; the schema file is where a person
confirms or changes it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path

from spreadsheet_cleaner.core.io import load
from spreadsheet_cleaner.core.models import QualityReport
from spreadsheet_cleaner.core.text import name_words
from spreadsheet_cleaner.validate.schema import FieldSpec, TargetSchema

MIN_SCORE = 0.70

# Different names for one field. The first name in each line stands for the rest.
_SYNONYMS = [
    "first name|firstname|fname|given name|forename|first",
    "last name|lastname|lname|surname|family name|last",
    "middle name|middlename|mname|middle initial|mi|middle",
    "full name|fullname|name|contact name|display name",
    "email|e mail|email address|emailaddress|e mail address|mail",
    "phone|phone number|phonenumber|telephone|telephone number|tel|phone no",
    "mobile|mobile phone|mobile number|cell|cell phone|cell number|cellphone",
    "address|street|street address|address 1|address line 1|address1|addr|addr1|mailing address",
    "address 2|address line 2|address2|addr2|suite|unit|apt",
    "city|town",
    "state|state province|province|region|st|state code",
    "postal code|postalcode|zip|zip code|zipcode|postcode|zip postal code",
    "country|country code|nation",
    "birth date|birthdate|date of birth|dob|birthday",
    "start date|startdate|hire date|hiredate|date hired|effective date|date started|"
    "signup|signup date|sign up date|join date|joined|created date|date created|customer since",
    "end date|enddate|termination date|term date|expiration date|expiry date|date ended",
    "company|company name|organization|organisation|account name|employer|business name|vendor name",
    "job title|title|position|role",
    "department|dept|department name",
    "status|account status|record status|active status",
    "amount|total|total amount|value|contract value|price",
    "notes|note|comments|comment|description|remarks",
    "id|record id|external id|legacy id|unique id",
    "gender|sex",
    "manager|supervisor|reports to|manager name",
]
_CANONICAL = {
    name: line.split("|")[0] for line in _SYNONYMS for name in line.split("|")
}
_FILLER = {"the", "of", "a", "no", "num", "number", "field", "col", "column", "value"}


@dataclass
class Match:
    field: str
    source: str  # "" when nothing in the file fits
    score: float
    reason: str


def _score(field: str, source: str) -> tuple[float, str]:
    a, b = name_words(field), name_words(source)
    if not a or not b:
        return 0.0, ""
    if a == b or a.replace(" ", "") == b.replace(" ", ""):
        return 1.0, "same name"
    ca, cb = _CANONICAL.get(a), _CANONICAL.get(b)
    if ca is not None and ca == cb:
        return 0.95, "same meaning"
    if ca == "id" and re.search(r"\bid$", b) or cb == "id" and re.search(r"\bid$", a):
        return 0.8, "both are IDs"
    ta = [t for t in a.split() if t not in _FILLER] or a.split()
    tb = [t for t in b.split() if t not in _FILLER] or b.split()
    if sorted(ta) == sorted(tb):
        return 0.9, "same words"
    small, big = sorted((set(ta), set(tb)), key=len)
    if small <= big and len(big) - len(small) == 1 and max(len(t) for t in small) > 2:
        return 0.78, "shared words"
    ratio = SequenceMatcher(None, " ".join(sorted(ta)), " ".join(sorted(tb)), autojunk=False).ratio()
    return (round(ratio * 0.9, 3), "similar name") if ratio >= 0.8 else (0.0, "")


def suggest_mapping(fields: list[str], columns: list[str]) -> list[Match]:
    """The best column for each target field. Each column is used at most once."""
    scored = []
    for i, field in enumerate(fields):
        for j, column in enumerate(columns):
            score, reason = _score(field, column)
            if score >= MIN_SCORE:
                scored.append((-score, i, j, reason))
    scored.sort()
    taken: set[int] = set()
    chosen: dict[int, Match] = {}
    for negative, i, j, reason in scored:
        if i not in chosen and j not in taken:
            chosen[i] = Match(fields[i], columns[j], -negative, reason)
            taken.add(j)
    return [chosen.get(i, Match(f, "", 0.0, "no match")) for i, f in enumerate(fields)]


def template_fields(path: str | Path) -> list[str]:
    """Field names from a target's import template: its header row."""
    return [c for c in load(path).frame.columns if not c.startswith("(unnamed column")]


def schema_from_template(
    template: str | Path, report: QualityReport
) -> tuple[TargetSchema, list[Match]]:
    """A target schema built from an import template and matched to a file."""
    fields = template_fields(template)
    matches = suggest_mapping(fields, [c.name for c in report.columns])
    schema = TargetSchema(
        target=Path(template).stem,
        fields=[FieldSpec(name=m.field, source=m.source) for m in matches],
        extra_columns="warn",
    )
    return schema, matches


def mapping_yaml(matches: list[Match], target: str, columns: list[str]) -> str:
    """The matches as an editable schema file, with the reason beside each one."""
    import json

    lines = [
        f"# How this file's columns feed {target}. Drafted by Spreadsheet Cleaner.",
        "# source is the column in YOUR file. Fix any match that is wrong, then add",
        "# the target's rules: required, type, max_length, allowed, map, default.",
        f"target: {json.dumps(target, ensure_ascii=False)}",
        "fields:",
    ]
    for m in matches:
        lines.append(f"  - name: {json.dumps(m.field, ensure_ascii=False)}")
        lines.append(f"    source: {json.dumps(m.source, ensure_ascii=False)}   # {m.reason}")
    used = {m.source for m in matches}
    unused = [c for c in columns if c not in used]
    if unused:
        lines.append(f"# Columns with no home yet: {', '.join(unused)}")
    lines += ["settings:", "  extra_columns: warn   # ignore | warn | error", ""]
    return "\n".join(lines)
