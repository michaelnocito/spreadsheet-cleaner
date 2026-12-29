"""Column type inference.

Given the present (non-missing) string values of a column, decide what the
column *intends* to be (integer, decimal, date, email, phone, boolean,
categorical, or free text), how confidently, which values violate that
intent, and - for dates and numbers - which surface formats appear (so the
conformity checks can catch format drift like six different date styles).
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from functools import lru_cache

# Date shapes this tool reads. A bare year is deliberately not one of them, so
# numeric IDs and years are not misread as dates. Each entry is (pattern, label
# for a month-first reading, label for a day-first reading); the named groups say
# what each part is, and "a" and "b" are the two parts whose order can vary.
_MONTHS = ("january", "february", "march", "april", "may", "june", "july", "august",
           "september", "october", "november", "december")
_MONTH_NUMBER = {name: i + 1 for i, name in enumerate(_MONTHS)}
_MONTH_NUMBER.update({name[:3]: i + 1 for i, name in enumerate(_MONTHS)})
_MONTH_NUMBER["sept"] = 9
_TIME = r"(?P<H>\d{1,2}):(?P<M>\d{2})(?::(?P<S>\d{2})(?:\.\d+)?)?"

_DATE_SHAPES: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(pattern), month_first, day_first)
    for pattern, month_first, day_first in [
        (r"(?P<Y>\d{4})-(?P<m>\d{1,2})-(?P<d>\d{1,2})", "YYYY-MM-DD", ""),
        (r"(?P<Y>\d{4})/(?P<m>\d{1,2})/(?P<d>\d{1,2})", "YYYY/MM/DD", ""),
        (r"(?P<a>\d{1,2})/(?P<b>\d{1,2})/(?P<Y>\d{4})", "MM/DD/YYYY", "DD/MM/YYYY"),
        (r"(?P<a>\d{1,2})-(?P<b>\d{1,2})-(?P<Y>\d{4})", "MM-DD-YYYY", "DD-MM-YYYY"),
        (r"(?P<a>\d{1,2})/(?P<b>\d{1,2})/(?P<y>\d{2})", "MM/DD/YY", "DD/MM/YY"),
        (r"(?P<d>\d{1,2})\.(?P<m>\d{1,2})\.(?P<Y>\d{4})", "DD.MM.YYYY", ""),
        (r"(?P<mon>[A-Za-z]{3,9})\.? +(?P<d>\d{1,2}), *(?P<Y>\d{4})", "Month DD, YYYY", ""),
        (r"(?P<mon>[A-Za-z]{3,9})\.? +(?P<d>\d{1,2}) +(?P<Y>\d{4})", "Month DD YYYY", ""),
        (r"(?P<d>\d{1,2}) +(?P<mon>[A-Za-z]{3,9})\.?,? +(?P<Y>\d{4})", "DD Month YYYY", ""),
        (r"(?P<d>\d{1,2})-(?P<mon>[A-Za-z]{3,9})-(?P<Y>\d{4})", "DD-Mon-YYYY", ""),
        (r"(?P<d>\d{1,2})-(?P<mon>[A-Za-z]{3,9})-(?P<y>\d{2})", "DD-Mon-YY", ""),
        (r"(?P<mon>[A-Za-z]{3,9})\.? +(?P<Y>\d{4})", "Month YYYY", ""),
        (r"(?P<Y>\d{4})-(?P<m>\d{1,2})-(?P<d>\d{1,2})[ T]" + _TIME + "Z?", "YYYY-MM-DD HH:MM:SS", ""),
        (r"(?P<a>\d{1,2})/(?P<b>\d{1,2})/(?P<Y>\d{4}) +" + _TIME, "MM/DD/YYYY HH:MM", "DD/MM/YYYY HH:MM"),
    ]
]

_TAIL_RE = re.compile(r":\d{2}(?:\.(\d+))?(Z)?$")
_NUMERIC_DATE_RE = re.compile(r"(\d{1,2})([/-])(\d{1,2})\2(?:\d{4}|\d{2})(?:\s+\d{1,2}:\d{2})?")
_SCI_RE = re.compile(r"-?\d(?:\.\d+)?[eE]\+\d{1,3}")
_COMMA_DECIMAL_RE = re.compile(r"-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{1,2}")

_INT_RE = re.compile(r"-?\d+")
_DECIMAL_RE = re.compile(r"-?\d*\.\d+")
_EMAIL_RE = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")
_PHONE_EXT_RE = re.compile(r"[\s,;]*(?:extension|ext|x|#)[\s.:#]*[0-9]{1,6}$", re.IGNORECASE)
_BOOL_TOKENS = {"true", "false", "yes", "no", "t", "f", "y", "n"}
_CURRENCY = str.maketrans("", "", "$\u20ac\u00a3\u00a5% \u00a0\u202f")


_CODES = "USD|CAD|AUD|NZD|EUR|GBP|JPY|CHF|INR|MXN|SEK|NOK|DKK|SGD|HKD|ZAR|BRL|PLN"
# "USD 75" and "US$75" are amounts. "US-1001", "US 66" and "CAD200" are more likely codes.
_CODE_RE = re.compile(rf"^(-?\(?)(?:(?:{_CODES})(?:\s+(?=[-$\u20ac\u00a3\u00a5\d.(])|(?=[$\u20ac\u00a3\u00a5]))|US(?=\$))|(?<=[\d.)])\s*(?:{_CODES})(?=\)?$)",
                      re.IGNORECASE)
_SHORT = r"[0-9][0-9,]*(?:\.[0-9]+)?[ \u00a0]*[kK]"
_THOUSANDS_RE = re.compile(rf"(?:-?[$\u20ac\u00a3\u00a5]?|[$\u20ac\u00a3\u00a5] ?-) ?{_SHORT}|\([$\u20ac\u00a3\u00a5]? ?{_SHORT}\)")
_SYMBOLS = {"$": "USD", "\u20ac": "EUR", "\u00a3": "GBP", "\u00a5": "JPY"}


def is_thousands(value: str) -> bool:
    """An amount written short, like 48k or $1.5K."""
    return bool(_THOUSANDS_RE.fullmatch(_CODE_RE.sub(r"\1", value.strip())))


def expand_thousands(value: str) -> str:
    """``48k`` -> ``48000``. Only for a column already known to hold numbers."""
    plain = _clean_number(re.sub("[kK]", "", _CODE_RE.sub(r"\1", value.strip())))
    return format((Decimal(plain) * 1000).normalize(), "f")


def currency_of(value: str) -> str:
    """The currency a value names, by code or symbol, or ""."""
    m = re.search(rf"(?<![A-Za-z])({_CODES})(?![A-Za-z])", value, re.IGNORECASE)
    if m:
        return m.group(1).upper()
    return next((code for symbol, code in _SYMBOLS.items() if symbol in value), "")


def _clean_number(value: str) -> str:
    """Strip currency symbols and codes, thousands separators, spaces, and () negatives."""
    v = _CODE_RE.sub(r"\1", value.strip()).strip()
    negative = v.startswith("(") and v.endswith(")")
    if negative:
        v = v[1:-1]
    v = v.translate(_CURRENCY)
    if _COMMA_DECIMAL_RE.fullmatch(v):
        # "1.234,56" and "12,50" use a decimal comma. Dropping the comma would
        # turn 12,50 into 1250, so convert it instead.
        v = v.replace(".", "").replace(",", ".")
    else:
        v = v.replace(",", "")
    return ("-" + v) if (negative and not v.startswith("-")) else v


def is_integer(value: str) -> bool:
    return bool(_INT_RE.fullmatch(_clean_number(value)))


def is_decimal(value: str) -> bool:
    return bool(_DECIMAL_RE.fullmatch(_clean_number(value)))


def is_number(value: str) -> bool:
    return is_decimal(value) or is_integer(value)


def time_tail(value: str) -> str:
    """What a date's clock carries past whole seconds: ".789", "Z", or both.

    Kept as written, because a datetime holds six digits and some databases
    export seven. All-zero fractions say nothing and are dropped.
    """
    m = _TAIL_RE.search(value.strip())
    if not m:
        return ""
    return ("." + m.group(1) if (m.group(1) or "").strip("0") else "") + (m.group(2) or "")


def is_boolean(value: str) -> bool:
    return value.strip().casefold() in _BOOL_TOKENS


def is_email(value: str) -> bool:
    return bool(_EMAIL_RE.fullmatch(value.strip()))


def is_phone(value: str) -> bool:
    value = _PHONE_EXT_RE.sub("", value.strip())
    digits = re.sub(r"\D", "", value)
    if not (7 <= len(digits) <= 15):
        return False
    # Reject values that carry letters beyond common separators.
    return bool(re.fullmatch(r"[\d\s()+\-.]+", value.strip()))


def _build_date(parts: dict[str, str | None], month: int, day: int) -> datetime | None:
    if parts.get("Y"):
        year = int(parts["Y"])
    else:
        short = int(parts["y"])
        year = 2000 + short if short < 69 else 1900 + short
    try:
        return datetime(year, month, day, int(parts.get("H") or 0),
                        int(parts.get("M") or 0), int(parts.get("S") or 0))
    except ValueError:
        return None


@lru_cache(maxsize=65536)
def _read_date(value: str, day_first: bool) -> tuple[datetime, str] | None:
    """(date, format label) for a value, trying the preferred order first."""
    v = value.strip()
    if not 6 <= len(v) <= 30 or not any(c.isdigit() for c in v[-8:]):
        return None
    for shape, month_label, day_label in _DATE_SHAPES:
        m = shape.fullmatch(v)
        if not m:
            continue
        parts = m.groupdict()
        if "a" in parts:
            a, b = int(parts["a"]), int(parts["b"])
            readings = [(a, b, month_label), (b, a, day_label)]
            if day_first:
                readings.reverse()
        else:
            month = _MONTH_NUMBER.get(parts["mon"].lower(), 0) if parts.get("mon") else int(parts["m"])
            readings = [(month, int(parts.get("d") or 1), month_label)]
        for month, day, label in readings:
            found = _build_date(parts, month, day)
            if found:
                return found, label
    return None


def date_format_of(value: str) -> str | None:
    """Return the human format label a value parses as, or ``None``."""
    found = _read_date(value, False)
    return found[1] if found else None


def is_date(value: str) -> bool:
    return date_format_of(value) is not None


def is_ambiguous_date(value: str) -> bool:
    """True for a numeric date that reads two ways, like 03/04/2024."""
    m = _NUMERIC_DATE_RE.fullmatch(value.strip())
    if not m:
        return False
    a, b = int(m.group(1)), int(m.group(3))
    return 1 <= a <= 12 and 1 <= b <= 12 and a != b


def date_order(values: list[str]) -> str:
    """What the column itself proves about its numeric dates.

    ``month_first`` or ``day_first`` when at least one value settles it (a part
    over 12) and none disagrees, ``mixed`` when values disagree, ``unknown``
    when nothing settles it.
    """
    month_first = day_first = False
    for v in values:
        m = _NUMERIC_DATE_RE.fullmatch(v.strip())
        if not m:
            continue
        a, b = int(m.group(1)), int(m.group(3))
        if a <= 12 < b <= 31:
            month_first = True
        elif b <= 12 < a <= 31:
            day_first = True
    if month_first and day_first:
        return "mixed"
    if month_first:
        return "month_first"
    return "day_first" if day_first else "unknown"


def is_scientific(value: str) -> bool:
    """A long number Excel rewrote, like 1.23457E+11. Its last digits are gone."""
    return bool(_SCI_RE.fullmatch(value.strip()))


def parse_date(value: str, *, day_first: bool = False) -> datetime | None:
    """Parse a value using the first matching known format, or return None."""
    found = _read_date(value, day_first)
    return found[0] if found else None


def clean_number(value: str) -> str:
    """Public wrapper: strip currency, separators, and () negatives."""
    return _clean_number(value)


# Specific types worth flagging violations for, in priority order. Boolean is
# first so flag columns don't get swallowed by "integer"; categorical/text are
# resolved separately (no violations flagged for them).
def _is_decimal_value(value: str) -> bool:
    """A whole number is a valid decimal.

    ``is_decimal`` needs a literal point, which is right when you are asking
    "does this have a fractional part". It is wrong as a validity test: a
    price column holding 9.99 and 10 would report 10 as invalid. Integer sits
    above decimal in this list and ties go to the first match, so a column of
    whole numbers is still typed integer.
    """
    return is_decimal(value) or is_integer(value)


_TYPE_TESTS: list[tuple[str, callable]] = [
    ("boolean", is_boolean),
    ("integer", is_integer),
    ("decimal", _is_decimal_value),
    ("date", is_date),
    ("email", is_email),
    ("phone", is_phone),
]

_CONFIDENCE_FLOOR = 0.60
_CATEGORICAL_MAX_DISTINCT = 40
_CATEGORICAL_MAX_RATE = 0.6
_CATEGORICAL_SMALL_SET = 6


@dataclass
class TypeInference:
    inferred_type: str
    confidence: float
    violations: list[str] = field(default_factory=list)
    formats: list[tuple[str, int]] = field(default_factory=list)


def infer(present_values: list[str]) -> TypeInference:
    """Infer the intended type of a column from its present values."""
    n = len(present_values)
    if n == 0:
        return TypeInference("empty", 0.0)

    # Test each distinct value once: real columns repeat themselves a lot.
    counts = Counter(present_values)

    # Pick the specific type with the highest match fraction.
    best_type = ""
    best_matches = 0
    misses: set[str] = set()
    for type_name, test in _TYPE_TESTS:
        failed = {v for v in counts if not test(v)}
        matches = n - sum(counts[v] for v in failed)
        if matches > best_matches:
            best_matches, best_type, misses = matches, type_name, failed

    confidence = best_matches / n
    if best_type and confidence >= _CONFIDENCE_FLOOR:
        violations = [v for v in present_values if v in misses]
        formats: list[tuple[str, int]] = []
        if best_type == "date":
            seen: Counter[str] = Counter()
            for v, count in counts.items():
                label = date_format_of(v)
                if label:
                    seen[label] += count
            formats = seen.most_common()
        return TypeInference(best_type, round(confidence, 3), violations, formats)

    # No dominant specific type: categorical vs. free text. A column is
    # categorical if it draws from a small, repeating set of values (bounded
    # distinct count, with repetition), otherwise it is free text.
    distinct = len(counts)
    rate = distinct / n
    is_categorical = (
        distinct <= _CATEGORICAL_MAX_DISTINCT
        and distinct < n
        and (rate <= _CATEGORICAL_MAX_RATE or distinct <= _CATEGORICAL_SMALL_SET)
    )
    if is_categorical:
        return TypeInference("categorical", round(1 - rate, 3))
    return TypeInference("text", round(rate, 3))
