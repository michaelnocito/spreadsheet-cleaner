"""Group values that look like the same thing spelled differently.

Two passes, both deterministic and offline. First the key-collision
fingerprint popularized by OpenRefine (same words in any order, case, accent,
or punctuation). Then a similarity pass that catches typos. Groups are
suggestions: a person confirms them before anything changes.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from difflib import SequenceMatcher

from spreadsheet_cleaner.core.text import fingerprint

MAX_DISTINCT = 600
TYPO_THRESHOLD = 0.88
_MIN_TYPO_LENGTH = 5


@dataclass
class ValueGroup:
    canonical: str  # the most common spelling
    values: list[str]  # every spelling, most common first


def _digits(key: str) -> str:
    return "".join(c for c in key if c.isdigit())


def _is_typo_pair(a: str, b: str) -> bool:
    if min(len(a), len(b)) < _MIN_TYPO_LENGTH or _digits(a) != _digits(b):
        return False  # "Region 1" and "Region 2" are different things
    if 2 * min(len(a), len(b)) / (len(a) + len(b)) < TYPO_THRESHOLD:
        return False
    return SequenceMatcher(None, a, b, autojunk=False).ratio() >= TYPO_THRESHOLD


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

    groups: list[ValueGroup] = []
    for members in merged.values():
        if len({m.casefold() for m in members}) < 2:
            continue  # normalize_case already handles casing-only differences
        ordered = sorted(members, key=lambda v: (-counts[v], v))
        groups.append(ValueGroup(ordered[0], ordered))
    groups.sort(key=lambda g: (-sum(counts[v] for v in g.values), g.canonical))
    return groups
