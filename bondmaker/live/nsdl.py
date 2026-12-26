"""NSDL's list of debt instruments: the master record of every bond by ISIN.

NSDL publishes "Download the entire list of Debt Instruments (including Redeemed)" on its page
https://nsdl.com/resources/data/detailed-list-debt-instruments. The file is named .xls but is tab-separated
text with one header row (checked on the 22 Dec 2026 file: 48,523 rows, 19 columns). Its file name carries
the date, so the link is read from the page each time rather than built.

This module only reads: the coupon, redemption date, interest frequency, face value, rating and the flags the
planner uses to leave a bond out (convertible, market-linked, perpetual, defaulted, call option).
"""
from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass, field
from datetime import date, datetime

PAGE_URL = "https://nsdl.com/resources/data/detailed-list-debt-instruments"
COLUMNS = ["COMPANY", "ISIN", "NAME_OF_THE_INSTRUMENT", "DESCRIPTION_IN_NSDL", "ISSUE_PRICE", "FACE_VALUE", "DATE_OF_ALLOTMENT",
           "REDEMPTION", "COUPON_RATE", "FREQUENCY_OF_THE_INTEREST_PAYMENT", "PUT_CALL_OPTION", "CERTIFICATE_NOS", "TOTAL_ISSUE_SIZE",
           "REGISTRAR_WITH_BP_ID_NO", "ADDRESS_WHERE_PHYSICAL_SECURITIES_IS_TO_BE_SENT", "DEFAULTED_IN_REDEMPTION", "NAME_OF_DEBENTURE",
           "CREDIT_RATING_CREDIT_RATING_AGENCY", "REMARKS"]
NEEDED = ["COMPANY", "ISIN", "NAME_OF_THE_INSTRUMENT", "FACE_VALUE", "REDEMPTION", "COUPON_RATE", "FREQUENCY_OF_THE_INTEREST_PAYMENT",
          "PUT_CALL_OPTION", "DEFAULTED_IN_REDEMPTION", "CREDIT_RATING_CREDIT_RATING_AGENCY"]

# the agency as NSDL spells it, and the name the engine's default tables use
AGENCIES = [("CRISIL", "CRISIL"), ("ICRA", "ICRA"), ("CARE", "CARE"), ("INDIA RATING", "India Ratings"), ("BRICKWORK", "Brickwork"),
            ("ACUITE", "Acuite"), ("INFOMERICS", "Infomerics")]
_GRADE = r"(AAA|AA\+|AA-|AA|A\+|A-|A|BBB\+|BBB-|BBB|BB\+|BB-|BB|B\+|B-|B|C|D)"
_RATING = re.compile(rf"^\s*(?P<mld>PP-MLD\s+)?{_GRADE}\s*(?P<ce>\(CE\)|\(SO\))?\s+(?P<agency>.+?)(?:\s+DT\s+(?P<on>\d\d-\d\d-\d{{4}}))?\s*$", re.I)


class NsdlError(Exception):
    """The page or file can't be read as NSDL's debt list."""


@dataclass
class Bond:
    isin: str
    company: str
    name: str
    face: float | None
    maturity: str | None            # ISO date
    coupon: float | None            # a yearly rate such as 0.0709, or None when not a fixed figure
    frequency: str | None           # monthly, quarterly, semiannual, annual, maturity
    rating: str | None = None       # "CRISIL AAA"
    agency: str | None = None
    rated_on: str | None = None     # ISO date of the rating NSDL records
    defaulted: bool = False
    flags: list[str] = field(default_factory=list)   # reasons the planner leaves it out, in plain words


def list_url(page_html: str) -> str:
    """The link to the entire debt list on NSDL's page."""
    hits = re.findall(r'href="([^"]*entire_list_of_Debt_Instruments[^"]*\.xlsx?)"', page_html, re.I)
    if not hits:
        raise NsdlError("NSDL page: no link to the entire list of debt instruments")
    url = hits[0]
    return url if url.startswith("http") else "https://nsdl.com" + url


def defaulted_url(page_html: str) -> str | None:
    """The link to NSDL's list of ISINs whose issuer defaulted in redemption, if the page has one."""
    hits = re.findall(r'href="([^"]*Issuer_defaulted[^"]*\.xlsx?)"', page_html, re.I)
    if not hits:
        return None
    return hits[0] if hits[0].startswith("http") else "https://nsdl.com" + hits[0]


def _iso(s: str) -> str | None:
    s = s.strip()
    for fmt in ("%d %B %Y", "%d/%m/%Y", "%d-%m-%Y", "%d-%b-%Y"):
        try:
            return datetime.strptime(s, fmt).date().isoformat()
        except ValueError:
            pass
    return None


def frequency(text: str) -> str | None:
    """NSDL's free-text interest frequency as one of the engine's five, or None when it can't be read safely."""
    t = text.strip().upper()
    if not t or t in ("NA", "N.A.", "N.A") or "IRREGULAR" in t or "ANY TIME" in t:
        return None
    if "MATURITY" in t and not any(w in t for w in ("ANNUAL", "SEMI", "QUARTER", "MONTH", "TWICE", "TIMES")):
        return "maturity"
    if "TWELVE TIMES" in t or "MONTHLY" in t:
        return "monthly"
    if "QUARTER" in t or "FOUR TIMES" in t:
        return "quarterly"
    if "SEMI" in t or "TWICE" in t or "HALF" in t:
        return "semiannual"
    if "ONCE A YEAR" in t or "ANNUAL" in t:
        return "annual"
    return None


def rating(text: str) -> tuple[str, str, str | None, list[str]] | None:
    """("CRISIL AAA", "CRISIL", rated_on, flags) from NSDL's rating column, or None when there is no rating."""
    m = _RATING.match(text or "")
    if not m:
        return None
    grade = m.group(2).upper()
    agency_text = m.group("agency").upper()
    agency = next((name for key, name in AGENCIES if key in agency_text), None)
    if not agency:
        return None
    flags = []
    if m.group("mld"):
        flags.append("market-linked debenture")
    if m.group("ce"):
        flags.append("rating rests on a guarantee or structure (CE or SO)")
    on = _iso(m.group("on").replace("-", "/")) if m.group("on") else None
    return f"{agency} {grade}", agency, on, flags


def _has_option(text: str, which: str) -> bool:
    m = re.search(rf"{which}:\s*(.*?)(?:\s+(?:Put|Call):|$)", text or "", re.I | re.S)
    v = (m.group(1) if m else "").strip().upper().rstrip(".")
    return bool(v) and v not in ("N.A", "NA", "NIL", "NONE", "NOT APPLICABLE")


def parse(text: str) -> dict[str, Bond]:
    """Every bond in NSDL's list by ISIN."""
    rows = list(csv.reader(io.StringIO(text), delimiter="\t"))
    if not rows:
        raise NsdlError("NSDL file: empty")
    head = [h.strip().upper() for h in rows[0]]
    missing = [c for c in NEEDED if c not in head]
    if missing:
        raise NsdlError(f"NSDL file: missing columns {', '.join(missing)}")
    ix = {c: head.index(c) for c in NEEDED}
    out: dict[str, Bond] = {}
    for r in rows[1:]:
        if len(r) < len(head):
            continue
        g = lambda c: r[ix[c]].strip()  # noqa: E731
        isin = g("ISIN")
        if not re.fullmatch(r"IN[0-9A-Z]{10}", isin):
            continue
        name = g("NAME_OF_THE_INSTRUMENT")
        up = name.upper()
        try:
            c = float(g("COUPON_RATE"))
            coupon = c / 100 if 0 <= c < 30 else None
        except ValueError:
            coupon = None
        try:
            face = float(g("FACE_VALUE")) or None
        except ValueError:
            face = None
        flags = []
        if re.search(r"(?<!NON )(?<!NON-)\b(OPTIONALLY|COMPULSORILY|FULLY|PARTLY)?\s*CONVERTIBLE", up) and "NON CONVERTIBLE" not in up and "NON-CONVERTIBLE" not in up:
            flags.append("convertible")
        if "MARKET LINKED" in up or "PRINCIPAL PROTECTED" in up:
            flags.append("market-linked debenture")
        if "PERPETUAL" in up:
            flags.append("perpetual")
        if coupon is None:
            flags.append("no fixed coupon")
        if _has_option(g("PUT_CALL_OPTION"), "Call"):
            flags.append("issuer can call it early")
        rt = rating(g("CREDIT_RATING_CREDIT_RATING_AGENCY"))
        if rt:
            flags += [f for f in rt[3] if f not in flags]
        out[isin] = Bond(isin=isin, company=g("COMPANY"), name=name, face=face, maturity=_iso(g("REDEMPTION")), coupon=coupon,
                         frequency=frequency(g("FREQUENCY_OF_THE_INTEREST_PAYMENT")), rating=rt[0] if rt else None,
                         agency=rt[1] if rt else None, rated_on=rt[2] if rt else None,
                         defaulted=g("DEFAULTED_IN_REDEMPTION").upper() == "YES", flags=flags)
    if not out:
        raise NsdlError("NSDL file: no rows with an ISIN")
    return out


def defaulted_isins(cells: list[list[str]]) -> set[str]:
    """ISINs anywhere in NSDL's defaulted-issuer sheet (read as rows of cells)."""
    return {c.strip() for row in cells for c in row if re.fullmatch(r"IN[0-9A-Z]{10}", str(c).strip())}


def is_live(b: Bond, today: date) -> bool:
    return b.maturity is not None and b.maturity > today.isoformat()
