"""Contact-field rules: phone numbers, US states, people's names, city lines.

Every function returns ``None`` (or the input) when it is not sure, so a step
can leave the value alone and count it instead of guessing.
"""

from __future__ import annotations

import re

SPLIT_NAMES: dict[str, list[str]] = {
    "full_name": ["first_name", "middle_name", "last_name", "suffix"],
    "city_state_zip": ["city", "state", "postal_code"],
}

STATES: dict[str, str] = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California",
    "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia",
    "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois",
    "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana",
    "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan",
    "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri", "MT": "Montana",
    "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey",
    "NM": "New Mexico", "NY": "New York", "NC": "North Carolina", "ND": "North Dakota",
    "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania",
    "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota", "TN": "Tennessee",
    "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington",
    "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming", "PR": "Puerto Rico",
    "GU": "Guam", "VI": "US Virgin Islands", "AS": "American Samoa",
    "MP": "Northern Mariana Islands",
}
_STATE_ALIASES = {
    "calif": "CA", "cali": "CA", "colo": "CO", "conn": "CT", "fla": "FL", "ill": "IL",
    "ind": "IN", "mass": "MA", "mich": "MI", "minn": "MN", "penn": "PA", "penna": "PA",
    "tenn": "TN", "tex": "TX", "wash": "WA", "wis": "WI", "wisc": "WI", "ariz": "AZ",
    "washington dc": "DC", "virgin islands": "VI", "n jersey": "NJ", "n carolina": "NC",
    "s carolina": "SC", "n dakota": "ND", "s dakota": "SD", "w virginia": "WV",
}
_STATE_LOOKUP = {
    **{code.lower(): code for code in STATES},
    **{name.lower(): code for code, name in STATES.items()},
    **_STATE_ALIASES,
}

_EXTENSION_RE = re.compile(r"[\s,;]*(?:extension|ext|x|#)[\s.:#]*([0-9]{1,6})$", re.IGNORECASE)
_SUFFIXES = {"jr", "sr", "ii", "iii", "iv", "v", "md", "phd", "esq", "dds", "rn", "cpa"}
_TITLES = {"mr", "mrs", "ms", "miss", "dr", "prof", "rev", "mx"}
_PARTICLES = {"de", "da", "del", "della", "der", "den", "di", "du", "la", "le", "van", "von",
              "st", "bin", "al", "el", "dos", "das"}


def format_phone(value: str, style: str = "e164", country: str = "1") -> str | None:
    """One phone number in one format, or ``None`` when it is not a full number."""
    raw = value.strip()
    extension = ""
    m = _EXTENSION_RE.search(raw)
    if m:
        extension, raw = m.group(1), raw[: m.start()]
    if not re.fullmatch(r"[0-9\s()+\-./]+", raw):
        return None
    digits = re.sub(r"[^0-9]", "", raw)
    international = raw.strip().startswith("+") or digits.startswith("00")
    if digits.startswith("00"):
        digits = digits[2:]
    if country == "1":
        if len(digits) == 10 and not raw.strip().startswith("+"):
            code, local = "1", digits
        elif len(digits) == 11 and digits[0] == "1":
            code, local = "1", digits[1:]
        elif international and 8 <= len(digits) <= 15:
            code, local = "", digits
        else:
            return None
        if code == "1" and local[0] in "01":
            return None  # no US or Canadian area code starts with 0 or 1
    elif international and 8 <= len(digits) <= 15:
        same = digits.startswith(country)
        code, local = (country, digits[len(country):]) if same else ("", digits)
    elif 6 <= len(digits) <= 13:
        code, local = country, digits.lstrip("0")
    else:
        return None
    if style == "digits":
        out = local if code == country else code + local
    elif style == "national" and code == "1":
        out = f"({local[:3]}) {local[3:6]}-{local[6:]}"
    else:
        out = f"+{code}{local}"
    return f"{out} x{extension}" if extension else out


def format_state(value: str, style: str = "code") -> str | None:
    key = re.sub(r"[^a-z ]+", "", value.casefold().replace(".", ""))
    code = _STATE_LOOKUP.get(re.sub(r" +", " ", key).strip())
    if code is None:
        return None
    return code if style == "code" else STATES[code]


def _bare(word: str) -> str:
    return word.replace(".", "").replace(",", "").casefold()


def split_full_name(value: str) -> list[str]:
    """[first, middle, last, suffix] from "First M Last" or "Last, First M"."""
    text = " ".join(value.split())
    suffix = ""
    pieces = [p.strip() for p in text.split(",") if p.strip()]
    if len(pieces) > 1 and _bare(pieces[-1]) in _SUFFIXES:
        suffix = pieces.pop()
    if len(pieces) > 1:
        last, given = pieces[0], " ".join(pieces[1:]).split(" ")
        words = last.split(" ")
        if not suffix and len(words) > 1 and _bare(words[-1]) in _SUFFIXES:
            suffix, last = words[-1], " ".join(words[:-1])
        if len(given) > 1 and _bare(given[0]) in _TITLES:
            given = given[1:]
        if not suffix and len(given) > 1 and _bare(given[-1]) in _SUFFIXES - {"v"}:
            suffix = given.pop()
        return [given[0], " ".join(given[1:]), last, suffix]

    words = pieces[0].split(" ") if pieces else []
    if len(words) > 1 and _bare(words[0]) in _TITLES:
        words = words[1:]
    if not suffix and len(words) > 2 and _bare(words[-1]) in _SUFFIXES:
        suffix = words.pop()
    if len(words) < 2:
        return [words[0] if words else "", "", "", suffix]
    start = len(words) - 1
    while start > 1 and _bare(words[start - 1]) in _PARTICLES:
        start -= 1  # "Maria de la Cruz" keeps "de la Cruz" together
    return [words[0], " ".join(words[1:start]), " ".join(words[start:]), suffix]


def split_city_state_zip(value: str) -> list[str]:
    """[city, state, ZIP] from "Trenton, NJ 08601". Unclear input stays in city."""
    text = " ".join(value.split())
    m = re.fullmatch(r"(.+?),?\s+([A-Za-z][A-Za-z. ]*?),?\s*([0-9]{5}(?:-[0-9]{4})?)?", text)
    if m:
        # Try the shortest state first, then let it grow leftwards ("New Jersey").
        zip_code = m.group(3) or ""
        front = text[: len(text) - len(zip_code)].rstrip(" ,") if zip_code else text
        words = front.replace(",", " , ").split()
        for take in (1, 2, 3, 4):
            tail = words[-take:]
            if len(words) <= take or "," in tail:
                break
            code = format_state(" ".join(tail))
            if code:
                longer = words[-take - 1: -take]
                wider = format_state(" ".join(longer + tail)) if longer and longer[0] != "," else None
                if wider and wider != code and len(words) > take + 1:
                    code, take = wider, take + 1
                city = " ".join(words[:-take]).replace(" ,", ",").rstrip(" ,")
                return [city, code, zip_code]
    return [text, "", ""]
