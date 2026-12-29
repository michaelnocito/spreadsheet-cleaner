"""Shared text helpers: hidden characters, broken encoding, similarity keys.

Used by both the checks (to find a problem) and the cleaning steps (to repair
it), so a finding and its fix can never disagree about what counts.
"""

from __future__ import annotations

import re
import unicodedata

# Zero-width marks, direction marks, soft hyphen, BOM, and control characters
# other than tab and line breaks. Invisible on screen, fatal to a lookup.
_HIDDEN_RE = re.compile(
    "[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0080-\u0084\u0086-\u009f"
    "\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]"
)
# UTF-8 text that was opened as Windows-1252: "JosÃ©", "Oâ€™Brien".
_MOJIBAKE_RE = re.compile("[\u00c2-\u00c5\u00e2][\u0080-\u00bf\u0152-\u0192\u02c6-\u02dc\u2013-\u2122]")


def _cp1252_bytes() -> dict[str, int]:
    table: dict[str, int] = {}
    for code in range(256):
        try:
            table[bytes([code]).decode("cp1252")] = code
        except UnicodeDecodeError:
            table[chr(code)] = code
    return table


_CP1252 = _cp1252_bytes()


# What Excel shows when a formula fails. Never real data.
EXCEL_ERRORS = ("#N/A", "#DIV/0!", "#REF!", "#VALUE!", "#NAME?", "#NULL!", "#NUM!", "#SPILL!", "#CALC!")

# Safe after a sign: a plain number, dashes, or a phone with a space after its country
# code. "+1-856-555-0105" is not: a spreadsheet does the subtraction.
_SAFE_SIGNED = r"[+-](?:[0-9.,:$%()]*|-*|[0-9]{1,3}\s+\(?[0-9][0-9\s().-]*)$"
_FORMULA_RE = re.compile(rf"'*[=@\t\r]|'+[+-]|(?!{_SAFE_SIGNED})[+-]")
_GUARDED_RE = re.compile(r"'+[=@+\t\r-]")


def is_excel_error(value: str) -> bool:
    return value.strip().upper() in EXCEL_ERRORS


def guard_formula(value: str) -> str:
    """Stop a spreadsheet from running a client's cell as a formula.

    Only for files a person opens to review. Plain numbers and phone numbers
    such as -75.00 and +1 856 555 0105 are left as they are. A value that already
    starts that way gets one more apostrophe, so unguard_formula gives it back.
    """
    return "'" + value if _FORMULA_RE.match(value) else value


def unguard_formula(value: str) -> str:
    return value[1:] if _GUARDED_RE.match(value) else value


def has_hidden(value: str) -> bool:
    return bool(_HIDDEN_RE.search(value))


def strip_hidden(value: str) -> str:
    return _HIDDEN_RE.sub("", value)


def repair_encoding(value: str) -> str:
    """Undo one round of UTF-8 read as Windows-1252; leave anything else alone."""
    if not _MOJIBAKE_RE.search(value):
        return value
    try:
        return bytes(_CP1252[c] for c in value).decode("utf-8")
    except (KeyError, UnicodeDecodeError):
        return value


def has_broken_encoding(value: str) -> bool:
    return repair_encoding(value) != value


def fold(value: str) -> str:
    """Lowercase with accents removed."""
    decomposed = unicodedata.normalize("NFKD", value)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold()


def fingerprint(value: str) -> str:
    """Key-collision fingerprint: same words, any order, case, accent, or punctuation."""
    words = re.sub(r"[^a-z0-9]+", " ", fold(value).replace("'", "").replace("\u2019", ""))
    return " ".join(sorted(set(words.split())))


def title_case(value: str) -> str:
    """Title case that keeps names intact: O'Brien, McDonald, Smith-Jones, It's."""

    def word(m: re.Match[str]) -> str:
        w = m.group(0).lower()
        if len(w) > 2 and w[1] in "'\u2019":
            return w[0].upper() + w[1] + w[2:].capitalize()
        if len(w) > 3 and w.startswith("mc"):
            return "Mc" + w[2:].capitalize()
        return w[0].upper() + w[1:]

    return re.sub(r"[^\W\d_]+(?:['\u2019][^\W\d_]+)*", word, value)


_PHONE_NAME_RE = re.compile(r"\b(phone|mobile|cell|fax|tel|telephone)\b")


def name_words(name: str) -> str:
    """A column name as plain lowercase words: "HomePhone_1" -> "home phone 1"."""
    spaced = re.sub(r"([a-z])([A-Z])", r"\1 \2", name)
    return re.sub(r"[^a-z0-9]+", " ", spaced.lower()).strip()


def is_phone_name(name: str) -> bool:
    return bool(_PHONE_NAME_RE.search(name_words(name)))
