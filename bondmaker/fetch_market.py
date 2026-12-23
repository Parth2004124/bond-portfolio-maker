"""Refresh the market figures the retirement planner uses, into docs/benchmarks.json.

Reads these public pages and nothing else:
- CCIL, tenor-wise indicative yields (G-sec yields by tenor, T-bill cut-offs)
  https://www.ccilindia.com/en/web/ccil/tenorwise-indicative-yields
- SBI's retail term deposit rates (senior citizens, 5 to 10 years)
  https://sbi.co.in/web/interest-rates/deposit-rates/retail-domestic-term-deposits
- NSE's Nifty 50 factsheet (PDF), for the total-return index's 5-year return
  https://archives.nseindia.com/content/indices/ind_nifty50.pdf
- Indian Bank's page of small savings rates, which quotes the Government of India office
  memorandum for each quarter (used for the SCSS rate)
  https://indianbank.bank.in/en/interest-rates-for-small-savings-schemes

A figure is replaced only when the page parses cleanly and passes sanity checks; otherwise the
previous value stays and a warning is printed. CRISIL default rates, the recovery rate, the
inflation target and the tax rules are not scraped: they change yearly or with a Budget and are
checked by hand (their dates are shown on the planner's Sources tab).

Usage:  python -m bondmaker.fetch_market [--file docs/benchmarks.json]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.request
from datetime import date
from html.parser import HTMLParser

UA = "Mozilla/5.0 (compatible; bond-ladder-planner/1.0; personal research tool)"
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CCIL = "https://www.ccilindia.com/en/web/ccil/tenorwise-indicative-yields"
SCSS_PAGE = "https://indianbank.bank.in/en/interest-rates-for-small-savings-schemes"
SBI_FD = "https://sbi.co.in/web/interest-rates/deposit-rates/retail-domestic-term-deposits"
NIFTY_PDF = "https://archives.nseindia.com/content/indices/ind_nifty50.pdf"


def fetch_bytes(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "en"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def fetch(url: str) -> str:
    return fetch_bytes(url).decode("utf-8", "replace")


class Tables(HTMLParser):
    """Collects every table as a list of rows of cell texts."""
    def __init__(self):
        super().__init__(); self.tables, self.row, self.cell, self.depth = [], None, None, 0
    def handle_starttag(self, tag, attrs):
        if tag == "table": self.tables.append([]); self.depth += 1
        elif tag == "tr" and self.depth: self.row = []
        elif tag in ("td", "th") and self.row is not None: self.cell = []
        elif tag == "br" and self.cell is not None: self.cell.append(" ")
    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.cell is not None and self.row is not None:
            self.row.append(re.sub(r"\s+", " ", "".join(self.cell)).strip()); self.cell = None
        elif tag == "tr" and self.row is not None:
            if self.row and self.tables: self.tables[-1].append(self.row)
            self.row = None
        elif tag == "table": self.depth = max(0, self.depth - 1)
    def handle_data(self, d):
        if self.cell is not None: self.cell.append(d)


def tables(html: str):
    p = Tables(); p.feed(html); return p.tables


def bucket_years(b: str):
    b = b.upper().replace(" ", "")
    m = re.fullmatch(r"(\d+)D", b)
    if m: return round(int(m.group(1)) / 364, 2) if int(m.group(1)) != 364 else 1.0
    m = re.fullmatch(r"(\d+)Y-(\d+)Y", b)
    if m: return (int(m.group(1)) + int(m.group(2))) / 2
    m = re.fullmatch(r"(\d+)Y", b)
    if m: return float(m.group(1))
    return None


def parse_ccil(html: str):
    points, as_of = [], None
    for t in tables(html):
        for row in t:
            if len(row) < 4: continue
            d, bucket, sec, ytm = row[0], row[1], row[2], row[3]
            y = bucket_years(bucket)
            try: v = float(ytm)
            except ValueError: continue
            if y is None: continue
            if "SDL" in sec.upper() or "SGS" in sec.upper(): continue   # state loans are not on the G-sec curve
            m = re.match(r"(\d{4}-\d{2}-\d{2})", d)
            if m: as_of = as_of or m.group(1)
            label = sec if "GS" in sec.upper() else f"{bucket} T-Bill"
            points.append({"years": 0.25 if bucket.upper() == "91D" else 0.5 if bucket.upper() == "182D" else y, "yield": v, "label": f"{label} ({bucket})"})
    points.sort(key=lambda p: p["years"])
    ok = len(points) >= 5 and all(2 < p["yield"] < 15 for p in points) and as_of
    return (points, as_of) if ok else (None, None)


def parse_scss(html: str):
    for t in tables(html):
        head = next((r for r in t if any("Rate of interest" in c for c in r)), None)
        if not head: continue
        cols = [i for i, c in enumerate(head) if "Rate of interest" in c]
        row = next((r for r in t if r and "Senior Citizen" in r[0]), None)
        if not row or not cols: continue
        i = cols[-1]
        m = re.search(r"(\d+(?:\.\d+)?)\s*%", row[i] if i < len(row) else "")
        per = re.search(r"from\s*(\d{2})\.(\d{2})\.(\d{4})\s*to\s*(\d{2})\.(\d{2})\.(\d{4})", head[i])
        if not m or not per: continue
        rate = float(m.group(1))
        if not 4 < rate < 12: continue
        months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        period = f"{months[int(per.group(2)) - 1]} to {months[int(per.group(5)) - 1]} {per.group(6)}"
        om = re.search(r"F\.\s?No\.?\s?[\w/.-]+[^.]{0,40}?dated\s*(\d{2}\.\d{2}\.\d{4})", html)
        announced = f"Government of India memorandum of {om.group(1)}, as listed by Indian Bank" if om else "Government of India, as listed by Indian Bank"
        return {"rate_pct": rate, "period": period, "announced": announced, "urlRate": SCSS_PAGE}
    return None


def parse_sbi(html: str):
    dates = re.findall(r"w\.?e\.?f\.?\s*(\d{2})/(\d{2})/(\d{4})", html)
    as_of = max((f"{y}-{m}-{d}" for d, m, y in dates), default=None)
    for t in tables(html):
        for row in t:
            if row and re.search(r"5 years and up to 10 years", row[0], re.I):
                rates = [float(x) for c in row[1:] for x in re.findall(r"(\d+(?:\.\d+)?)\s*%", c)]
                if len(rates) >= 4 and 3 < rates[3] < 12:
                    return {"rate_pct": rates[3], "as_of": as_of, "url": SBI_FD}
    return None


def parse_nifty(text: str):
    """Text of the factsheet from pdftotext -layout. Finds the returns header and the TRI row."""
    lines = text.splitlines()
    as_of = None
    m = re.search(r"(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(\d{4})", text)
    if m:
        months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
        as_of = f"{m.group(3)}-{months.index(m.group(1)) + 1:02d}-{int(m.group(2)):02d}"
    for i, ln in enumerate(lines):
        if "5 Years" in ln and ("Since" in ln or "1 Year" in ln):
            labels = [(mm.start(), mm.group(0)) for mm in re.finditer(r"Since Inception|QTD|YTD|1 Year|5 Years|10 Years|15 Years", ln)]
            for row in lines[i + 1:i + 8]:
                if re.search(r"Total Return|TRI", row) and "Net" not in row:
                    nums = [(mm.start(), float(mm.group(0))) for mm in re.finditer(r"-?\d+\.\d+", row)]
                    if len(nums) < len(labels): continue
                    # match each label to the nearest number by column position
                    got = {}
                    for pos, lab in labels:
                        got[lab] = min(nums, key=lambda n: abs(n[0] - pos))[1]
                    five = got.get("5 Years")
                    if five is not None and -10 < five < 40:
                        return {"cagr_5y_pct": five, "cagr_since_inception_pct": got.get("Since Inception"), "as_of": as_of, "url": NIFTY_PDF}
    return None


def main(argv=None):
    ap = argparse.ArgumentParser(); ap.add_argument("--file", default=os.path.join(HERE, "docs", "benchmarks.json"))
    a = ap.parse_args(argv)
    bm = json.load(open(a.file, encoding="utf-8"))
    today = date.today().isoformat()
    try:
        pts, as_of = parse_ccil(fetch(CCIL))
        if pts:
            bm["gsec"].update({"points": pts, "as_of": as_of, "checked_on": today})
            print(f"G-sec curve: {len(pts)} points as of {as_of}; 10-year bucket {[p['yield'] for p in pts if 9 <= p['years'] <= 10]}")
        else: print("WARNING: CCIL page didn't parse; kept the old curve.", file=sys.stderr)
    except Exception as e: print(f"WARNING: CCIL fetch failed ({e}); kept the old curve.", file=sys.stderr)
    try:
        sc = parse_scss(fetch(SCSS_PAGE))
        if sc:
            bm.setdefault("scss", {}).update({**sc, "checked_on": today})
            print(f"SCSS: {sc['rate_pct']}% for {sc['period']} ({sc['announced']})")
        else: print("WARNING: SCSS page didn't parse; kept the old rate.", file=sys.stderr)
    except Exception as e: print(f"WARNING: SCSS fetch failed ({e}); kept the old rate.", file=sys.stderr)
    try:
        fd = parse_sbi(fetch(SBI_FD))
        if fd:
            bm.setdefault("fd", {}).update({**fd, "checked_on": today})
            print(f"SBI FD (senior, 5-10 years): {fd['rate_pct']}% w.e.f. {fd['as_of']}")
        else: print("WARNING: SBI page didn't parse; kept the old FD rate.", file=sys.stderr)
    except Exception as e: print(f"WARNING: SBI fetch failed ({e}); kept the old FD rate.", file=sys.stderr)
    try:
        import subprocess, tempfile
        with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
            f.write(fetch_bytes(NIFTY_PDF)); f.flush()
            text = subprocess.run(["pdftotext", "-layout", f.name, "-"], capture_output=True, text=True, check=True).stdout
        eqd = parse_nifty(text)
        if eqd:
            bm.setdefault("equity", {}).update({k: v for k, v in eqd.items() if v is not None})
            bm["equity"]["checked_on"] = today
            print(f"Nifty 50 TRI: 5-year {eqd['cagr_5y_pct']}%, since inception {eqd['cagr_since_inception_pct']}% (as of {eqd['as_of']})")
        else:
            print("WARNING: Nifty factsheet didn't parse; kept the old return. First lines with '5 Years':", file=sys.stderr)
            for ln in text.splitlines():
                if "5 Years" in ln or "Total Return" in ln: print("   ", ln, file=sys.stderr)
    except Exception as e: print(f"WARNING: Nifty factsheet failed ({e}); kept the old return.", file=sys.stderr)
    with open(a.file, "w", encoding="utf-8") as f: json.dump(bm, f, indent=1, ensure_ascii=False)


if __name__ == "__main__":
    main()
