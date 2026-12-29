"""Group values that look like the same thing spelled differently.

Three passes, all deterministic and offline. First the key-collision
fingerprint popularized by OpenRefine (same words in any order, case, accent,
or punctuation). Then a similarity pass that catches typos. Last, short
forms: "MQL" beside "Marketing Qualified Lead". Groups are suggestions: a person confirms them before anything changes.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass
from difflib import SequenceMatcher

from spreadsheet_cleaner.core.text import fingerprint, fold

MAX_DISTINCT = 600
TYPO_THRESHOLD = 0.88
MAX_SHORT_FORMS = 80
_MIN_TYPO_LENGTH = 5


@dataclass
class ValueGroup:
    canonical: str  # the most common spelling of the full form
    values: list[str]  # every spelling, the full form's first


def _digits(key: str) -> str:
    return "".join(c for c in key if c.isdigit())


def _is_typo_pair(a: str, b: str) -> bool:
    if min(len(a), len(b)) < _MIN_TYPO_LENGTH or _digits(a) != _digits(b):
        return False  # "Region 1" and "Region 2" are different things
    if 2 * min(len(a), len(b)) / (len(a) + len(b)) < TYPO_THRESHOLD:
        return False
    return SequenceMatcher(None, a, b, autojunk=False).ratio() >= TYPO_THRESHOLD


_SMALL_WORDS = {"of", "the", "and", "for", "a", "an"}


def _words(value: str) -> list[str]:
    """``V.P., Sales`` -> ``["vp", "sales"]``, with single letters joined up."""
    flat = re.sub(r"[.'\u2019]", "", re.sub(r"^\d+\s*[-.)]\s*(?=\D)", "", value))
    out: list[str] = []
    run = ""
    for word in re.findall(r"[a-z0-9]+", fold(flat)) + [""]:
        if len(word) == 1:
            run += word
            continue
        if run:
            out.append(run)
        run = ""
        if word:
            out.append(word)
    return out


def _shortens(short: str, word: str) -> bool:
    """``mgr`` and ``manag`` shorten ``manager``; one letter is an initial."""
    if short == word:
        return True
    if len(short) >= len(word) or short[0] != word[0]:
        return False
    if len(short) == 1 or (len(short) >= 3 and word.startswith(short)):
        return True
    rest = iter(word)
    return len(short) >= 3 and short[-1] == word[-1] and all(c in rest for c in short)


def _fits(short: list[str], long: list[str]) -> bool:
    """Every short word stands for the next long word, or for a run of initials."""
    if not short:
        return True
    if not long:
        return False
    head = short[0]
    if _shortens(head, long[0]) and _fits(short[1:], long[1:]):
        return True
    big = [i for i, w in enumerate(long) if w not in _SMALL_WORDS]
    size = len(head)
    if 2 <= size <= 5 and len(big) >= size and head == "".join(long[i][0] for i in big[:size]):
        return _fits(short[1:], long[big[size - 1] + 1:])
    return long[0] in _SMALL_WORDS and _fits(short, long[1:])


def is_short_form(short: str, long: str) -> bool:
    """True when one value reads as an abbreviation of the other."""
    a, b = _words(short), _words(long)
    if not a or not b or _digits("".join(a)) != _digits("".join(b)):
        return False
    if "".join(a) == "".join(b):
        return True
    is_initials_only = all(len(w) == 1 for w in a)
    return len("".join(a)) < len("".join(b)) and not is_initials_only and _fits(a, b)


def _is_plain_start(short: str, long: str) -> bool:
    """``Customer`` and ``Customer Success``: whole words, so often two real values."""
    a, b = _words(short), _words(long)
    return a == b[:len(a)] and len(a) < len(b)


def _link_short_forms(groups: list[list[str]], counts: Counter[str], order) -> list[list[str]]:
    """Fold a group into the one bigger group it abbreviates. Two fits mean no fit."""
    size = [sum(counts[v] for v in g) for g in groups]
    parent = list(range(len(groups)))
    for i, group in enumerate(groups):
        fits = [j for j, other in enumerate(groups) if size[j] > size[i] and any(
            is_short_form(s, w) and (size[i] * 4 <= size[j] or not _is_plain_start(s, w))
            for s in group for w in other)]
        if len(fits) == 1:
            parent[i] = fits[0]
    out: dict[int, list[str]] = {}
    for i in range(len(groups)):  # a group always points at a bigger one, so this ends
        root = i
        while parent[root] != root:
            root = parent[root]
        out.setdefault(root, [])
    for i in sorted(range(len(groups)), key=lambda i: (-size[i], i)):
        root = i
        while parent[root] != root:
            root = parent[root]
        out[root].extend(sorted(groups[i], key=order))
    return list(out.values())


def group_similar(values: list[str], *, typos: bool = True) -> list[ValueGroup]:
    """Groups of two or more spellings, biggest first. Casing-only pairs are skipped."""
    counts = Counter(v.strip() for v in values if v.strip())
    if len(counts) < 2 or len(counts) > MAX_DISTINCT:
        return []
    by_key: dict[str, list[str]] = {}
    for value in counts:
        key = fingerprint(value)
        if key:
            by_key.setdefault(key, []).append(value)

    # Chain keys that differ by a typo onto the first key they match.
    keys = sorted(by_key, key=lambda k: (-sum(counts[v] for v in by_key[k]), k))
    home: dict[str, str] = {}
    for i, key in enumerate(keys):
        if key in home:
            continue
        home[key] = key
        if not typos:
            continue
        for other in keys[i + 1:]:
            if other not in home and _is_typo_pair(key, other):
                home[other] = key

    merged: dict[str, list[str]] = {}
    for key in keys:
        merged.setdefault(home[key], []).extend(by_key[key])

    def order(v: str) -> tuple[bool, int, str]:  # "Won" before "WON!!", then the most common
        return bool(re.search(r"[!?*#]", v)), -counts[v], v

    groups: list[ValueGroup] = []
    members_of = list(merged.values())
    if typos and len(counts) <= MAX_SHORT_FORMS:
        members_of = _link_short_forms(members_of, counts, order)
        linked = {id(m) for m in members_of}
    else:
        linked = set()
    for members in members_of:
        if len({m.casefold() for m in members}) < 2:
            continue  # normalize_case already handles casing-only differences
        # A linked group is already in order, with the full form's spellings first.
        ordered = members if id(members) in linked else sorted(members, key=order)
        groups.append(ValueGroup(ordered[0], ordered))
    groups.sort(key=lambda g: (-sum(counts[v] for v in g.values), g.canonical))
    return groups
