"""Normalisation helpers used for matching, dedupe and search vocabulary."""

from __future__ import annotations

import re
import unicodedata

LEADING_ARTICLES = ("the ", "a ", "an ", "le ", "la ", "les ", "el ", "los ", "las ", "der ", "die ", "das ", "il ", "lo ")
_PUNCT = re.compile(r"[^\w\s]", re.UNICODE)
_WS = re.compile(r"\s+")
_ISBN_CHARS = re.compile(r"[^0-9Xx]")


def fold(text: str) -> str:
    """Lowercase, strip diacritics, drop punctuation, collapse whitespace."""
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = text.replace("&", " and ").replace("’", "'").replace("'", "")
    text = _PUNCT.sub(" ", text.lower())
    return _WS.sub(" ", text).strip()


def normalize_title(title: str) -> str:
    t = fold(title)
    for art in LEADING_ARTICLES:
        if t.startswith(art) and len(t) > len(art):
            t = t[len(art):]
            break
    return t


def normalize_author(name: str) -> str:
    """'Tolkien, J. R. R.' -> 'j r r tolkien'; 'J.R.R. Tolkien' -> 'j r r tolkien'."""
    name = (name or "").strip()
    if name.count(",") == 1:
        last, first = (p.strip() for p in name.split(","))
        # Only flip when the part after the comma looks like given names, not a suffix.
        if first and first.lower().rstrip(".") not in {"jr", "sr", "ii", "iii", "iv", "md", "phd"}:
            name = f"{first} {last}"
    name = re.sub(r"\.(?=\S)", ". ", name)  # J.R.R. -> J. R. R.
    return fold(name)


def clean_isbn(raw: str | None) -> str | None:
    if not raw:
        return None
    s = _ISBN_CHARS.sub("", raw).upper()
    if len(s) == 13 and s.isdigit() and isbn13_valid(s):
        return s
    if len(s) == 10 and s[:9].isdigit() and isbn10_valid(s):
        return s
    return None


def isbn10_valid(s: str) -> bool:
    total = sum((10 - i) * (10 if c == "X" else int(c)) for i, c in enumerate(s))
    return total % 11 == 0


def isbn13_valid(s: str) -> bool:
    total = sum((1 if i % 2 == 0 else 3) * int(c) for i, c in enumerate(s[:12]))
    return (10 - total % 10) % 10 == int(s[12])


def isbn10_to_13(s: str) -> str:
    core = "978" + s[:9]
    total = sum((1 if i % 2 == 0 else 3) * int(c) for i, c in enumerate(core))
    return core + str((10 - total % 10) % 10)


def parse_year(raw: str | int | None) -> int | None:
    if raw is None:
        return None
    if isinstance(raw, int):
        return raw if 0 < raw < 2100 else None
    m = re.search(r"\b(1[0-9]{3}|20[0-9]{2})\b", str(raw))
    return int(m.group(1)) if m else None


def text_value(v) -> str | None:
    """Open Library stores descriptions/bios either as a string or {'type','value'}."""
    if v is None:
        return None
    if isinstance(v, dict):
        v = v.get("value")
    if not isinstance(v, str):
        return None
    v = v.strip()
    return v or None


def clean_description(text: str | None) -> str | None:
    """Trim source-citation tails and markdown link noise common in OL descriptions."""
    if not text:
        return None
    text = text.replace("\r\n", "\n")
    # Drop trailing "----------\nAlso contained in: ..." sections.
    text = re.split(r"\n-{3,}\s*\n", text)[0]
    text = re.sub(r"\(\[source\]\[\d+\]\)", "", text)
    text = re.sub(r"^\s*\[\d+\]:\s*\S+\s*$", "", text, flags=re.M)
    text = re.sub(r"\[([^\]]+)\]\[\d+\]", r"\1", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return text or None


def tokens(text: str) -> list[str]:
    return [t for t in fold(text).split() if len(t) >= 3 and not t.isdigit()]
