"""Excel report of a plan: summary, ladder, cash-flow timeline, tax by year, catalogue and sources."""
from __future__ import annotations

from collections import OrderedDict

from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

NAVY = "1F3A5F"; GREY = "F2F4F7"; LINE = "D0D5DD"; AMBER = "FFF4E5"; RED = "FDECEC"; GREEN = "ECF7EE"
HFONT = Font(bold=True, color="FFFFFF", name="Calibri", size=10)
HFILL = PatternFill("solid", fgColor=NAVY)
BODY = Font(name="Calibri", size=10)
THIN = Border(bottom=Side(style="thin", color=LINE))
INR = '#,##,##0;[Red]-#,##,##0'
PCT = '0.00%'

SOURCES = [
    ("Wint Wealth bond cards (curated and Wint's own bonds): issuer, YTM, maturity, minimum", "https://www.wintwealth.com/bonds/ine0d7q07757-treasure-tree-investments-limited", "22 Dec 2026"),
    ("Wint Wealth taxation page: interest at slab rate, 10% TDS, no capital gains if held to maturity", "https://www.wintwealth.com/taxation/", "22 Dec 2026"),
    ("Income-tax Act 2025, s.393 TDS table: interest on securities above Rs 10,000", "https://www.incometaxindia.gov.in/w/section-393-6", "22 Dec 2026"),
    ("Budget 2026 keeps slabs unchanged for FY 2026-27 (BW Legal World, 1 Feb 2026)", "https://www.bwlegalworld.com/article/budget-2026-keeps-income-tax-slabs-unchanged-for-fy-2026-27-591689", "22 Dec 2026"),
    ("Budget 2026: LTCG rates unchanged; listed bonds 12.5% after 12 months, unlisted at slab (Business Standard, 1 Feb 2026)", "https://www.business-standard.com/budget/news/budget-2026-ltcg-tax-rates-unchanged-for-fy27-fm-sitharaman-126020100424_1.html", "22 Dec 2026"),
    ("Budget 2024 capital gains changes from 23 Jul 2024 (Zerodha Z-Connect)", "https://zerodha.com/z-connect/business-updates/what-changes-for-investors-after-budget-2024", "22 Dec 2026"),
]


def _header(ws, row, cols):
    for j, c in enumerate(cols, 1):
        cell = ws.cell(row=row, column=j, value=c)
        cell.font = HFONT; cell.fill = HFILL
        cell.alignment = Alignment(wrap_text=True, vertical="center")
    ws.row_dimensions[row].height = 30


def _widths(ws, widths):
    for j, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(j)].width = w


def _table(ws, start_row, cols, rows, fmts):
    _header(ws, start_row, cols)
    for i, r in enumerate(rows, start_row + 1):
        for j, v in enumerate(r, 1):
            c = ws.cell(row=i, column=j, value=v)
            c.font = BODY; c.border = THIN
            f = fmts[j - 1] if j - 1 < len(fmts) else None
            if f:
                c.number_format = f
        if (i - start_row) % 2 == 0:
            for j in range(1, len(cols) + 1):
                ws.cell(row=i, column=j).fill = PatternFill("solid", fgColor=GREY)
    ws.freeze_panes = ws.cell(row=start_row + 1, column=1)
    return start_row + len(rows)


def write_report(result, path, catalogue=None, title="Bond ladder plan"):
    p, m = result.inputs, result.metrics
    wb = Workbook()

    # ---- Summary
    ws = wb.active; ws.title = "Summary"
    ws.sheet_view.showGridLines = False
    ws["A1"] = title; ws["A1"].font = Font(bold=True, size=16, color=NAVY)
    ws["A2"] = ("Planning tool only. It does not place orders. Yields and maturities are as read from Wint Wealth's "
                "public pages on the date shown; check each bond on Wint Wealth before investing.")
    ws["A2"].font = Font(italic=True, size=9, color="555555")
    rows = [
        ("Start date", p.start, None), ("Horizon", p.horizon, None),
        ("Capital", p.capital, INR), ("Invested in bonds", m["invested"], INR),
        ("Bonds used", m["bonds_used"], None), ("Issuers used", m["issuers_used"], None),
        ("Cash needs scheduled", m["cash_needs_total"], INR), ("Cash needs met", m["cash_needs_met"], INR),
        ("Shortfall", m["shortfall_total"], INR),
        ("Cash on horizon date (after tax)", m["final_cash"], INR),
        ("TDS refund still due after horizon", m.get("refund_due_after_horizon", 0), INR),
        ("Weighted YTM of bonds bought (pre-tax)", m["weighted_ytm_pre_tax"], PCT),
        ("Whole-plan return after tax (XIRR)", m["plan_after_tax_xirr"], PCT),
        ("Tax due on plan income, all years", m["total_tax_due"], INR),
        ("TDS deducted by issuers, all years", m["total_tds"], INR),
        ("Tax regime", f"{p.regime} regime, other taxable income Rs {p.other_income:,.0f} a year", None),
        ("Limits", f"max {p.max_per_bond_pct or 0:.0%} per bond, {p.max_per_issuer_pct or 0:.0%} per issuer, "
                   f"min position Rs {p.min_position:,.0f}, rating floor {p.min_rating or 'none'}"
                   f"{' (unverified ratings allowed)' if p.allow_unverified_rating else ''}", None),
        ("Idle cash earns", p.cash_rate, PCT), ("Solver", m["solver_status"], None),
    ]
    for i, (k, v, f) in enumerate(rows, 4):
        ws.cell(row=i, column=1, value=k).font = Font(bold=True, size=10)
        c = ws.cell(row=i, column=2, value=v); c.font = BODY
        if f:
            c.number_format = f
        if hasattr(v, "year") and not isinstance(v, (int, float)):
            c.number_format = "dd mmm yyyy"
        ws.cell(row=i, column=1).border = THIN; c.border = THIN
    r0 = 4 + len(rows) + 1
    ws.cell(row=r0, column=1, value="Points to check").font = Font(bold=True, size=11, color=NAVY)
    for i, w in enumerate(result.warnings, r0 + 1):
        c = ws.cell(row=i, column=1, value=w); c.font = BODY
        c.fill = PatternFill("solid", fgColor=AMBER); ws.merge_cells(start_row=i, start_column=1, end_row=i, end_column=4)
        c.alignment = Alignment(wrap_text=True); ws.row_dimensions[i].height = 30
    if p.needs:
        r1 = r0 + len(result.warnings) + 2
        ws.cell(row=r1, column=1, value="Cash needs").font = Font(bold=True, size=11, color=NAVY)
        _table(ws, r1 + 1, ["Date", "Amount", "What for"],
               [(n.when, n.amount, n.label) for n in sorted(p.needs, key=lambda x: x.when)], ["dd mmm yyyy", INR, None])
        ws.freeze_panes = None
    _widths(ws, [42, 44, 20, 20])

    # ---- Ladder
    ws = wb.create_sheet("Ladder")
    cols = ["Bond", "Issuer", "Amount (Rs)", "Share", "Face value (Rs)", "YTM", "Coupon", "Payouts", "Structure",
            "Maturity", "Rating", "Listed", "Gross interest to maturity", "Data read on", "Assumptions", "Listing"]
    rows = [(h["bond"], h["issuer"], h["amount"], h["share"], h["face_value"], h["ytm"], h["coupon"], h["frequency"],
             h["structure"], h["maturity"], h["rating"], h["listed"], h["gross_interest_total"], h["read_on"],
             h["assumptions"], h["url"]) for h in result.holdings]
    end = _table(ws, 1, cols, rows, [None, None, INR, PCT, INR, PCT, PCT, None, None, "dd mmm yyyy", None, None, INR, None, None, None])
    ws.cell(row=end + 1, column=1, value="Total").font = Font(bold=True)
    ws.cell(row=end + 1, column=3, value=sum(h["amount"] for h in result.holdings)).number_format = INR
    for i, h in enumerate(result.holdings, 2):
        if str(h["rating"]).upper().startswith("UNVERIFIED"):
            ws.cell(row=i, column=11).fill = PatternFill("solid", fgColor=AMBER)
    _widths(ws, [34, 26, 13, 8, 14, 8, 8, 10, 10, 12, 13, 8, 16, 12, 40, 50])

    # ---- Monthly cash flow
    ws = wb.create_sheet("Monthly cash flow")
    months = OrderedDict()
    for e in result.events:
        key = e["date"].strftime("%Y-%m")
        mrow = months.setdefault(key, {"interest": 0, "principal": 0, "cash_interest": 0, "withheld": 0, "refund": 0,
                                       "need": 0, "shortfall": 0, "cash_after": 0})
        mrow["interest"] += e["interest"]; mrow["principal"] += e["principal"]; mrow["cash_interest"] += e["cash_interest"]
        mrow["withheld"] += e["withheld_for_tax"]; mrow["refund"] += e["tds_refund"]; mrow["need"] += e["need"]
        mrow["shortfall"] += e["shortfall"]; mrow["cash_after"] = e["cash_after"]
    cols = ["Month", "Bond interest", "Principal back", "Interest on idle cash", "Withheld for tax (TDS or set-aside)",
            "TDS refund", "Cash need paid", "Shortfall", "Cash at month end"]
    rows = [(k, v["interest"], v["principal"], v["cash_interest"], -v["withheld"], v["refund"], -v["need"], v["shortfall"],
             v["cash_after"]) for k, v in months.items()]
    end = _table(ws, 1, cols, rows, [None] + [INR] * 8)
    for i, (k, v) in enumerate(months.items(), 2):
        if v["need"]:
            ws.cell(row=i, column=7).fill = PatternFill("solid", fgColor=RED if v["shortfall"] > 1 else GREEN)
    _widths(ws, [10, 14, 14, 14, 18, 12, 14, 11, 16])
    if len(rows) > 1:
        ch = BarChart(); ch.type = "col"; ch.grouping = "stacked"; ch.overlap = 100
        ch.title = "Money arriving each month (Rs)"; ch.y_axis.title = "Rs"; ch.height = 9; ch.width = 26
        data = Reference(ws, min_col=2, max_col=3, min_row=1, max_row=end)
        ch.add_data(data, titles_from_data=True)
        ch.set_categories(Reference(ws, min_col=1, min_row=2, max_row=end))
        ws.add_chart(ch, "K2")
        lc = LineChart(); lc.title = "Cash in hand after needs and tax (Rs)"; lc.height = 9; lc.width = 26
        lc.add_data(Reference(ws, min_col=9, min_row=1, max_row=end), titles_from_data=True)
        lc.set_categories(Reference(ws, min_col=1, min_row=2, max_row=end))
        ws.add_chart(lc, "K22")

    # ---- Event timeline
    ws = wb.create_sheet("Payout timeline")
    cols = ["Date", "Bond interest", "Principal back", "Idle-cash interest", "TDS deducted", "Withheld for tax",
            "TDS refund", "Cash need", "Shortfall", "Cash after", "Paid by"]
    rows = [(e["date"], e["interest"], e["principal"], e["cash_interest"], e["tds"], e["withheld_for_tax"], e["tds_refund"],
             e["need"], e["shortfall"], e["cash_after"], e["from"]) for e in result.events]
    _table(ws, 1, cols, rows, ["dd mmm yyyy"] + [INR] * 9 + [None])
    _widths(ws, [12, 13, 13, 12, 11, 12, 11, 12, 10, 13, 60])

    # ---- Tax
    ws = wb.create_sheet("Tax by year")
    cols = ["Tax year", "Other taxable income", "Bond interest (taxable)", "Idle-cash interest", "Redemption gains",
            "Rate applied to plan income", "Tax due on plan income", "TDS deducted", "Pay with return (+) / refund (-)"]
    rows = [(t["tax_year"], t["other_income"], t["bond_interest"], t["cash_interest"], t["capital_gains"], t["rate_used"],
             t["tax_due"], t["tds_deducted"], t["settle_at_filing"]) for t in result.tax_years]
    end = _table(ws, 1, cols, rows, [None, INR, INR, INR, INR, PCT, INR, INR, INR])
    notes = [
        "Interest is taxed at slab rate as 'income from other sources'. The rate applied is the extra tax (with 4% cess) "
        "that the plan's income adds on top of your other income, so the new-regime rebate up to Rs 12 lakh is counted.",
        "TDS: an issuer deducts 10% of interest once its interest to you passes Rs 10,000 in a tax year "
        "(Income-tax Act 2025, s.393). TDS above your real tax comes back as a refund after you file; the plan assumes "
        "it arrives on 31 December after the tax year ends.",
        "Held to maturity at par there is no capital gain. If a bond is bought below par, the gain at redemption is taxed at "
        "12.5% for a listed bond held over 12 months and at slab rate otherwise (unlisted bonds always at slab rate, "
        "rule in force since 23 Jul 2024).",
        "Not modelled: surcharge, advance-tax instalment dates, old-regime deductions, selling before maturity.",
        "Slabs are those for tax year 2026-27, the first under the Income-tax Act 2025; later years assume no change.",
    ]
    for i, n in enumerate(notes, end + 2):
        c = ws.cell(row=i, column=1, value=n); c.font = Font(size=9, italic=True)
        ws.merge_cells(start_row=i, start_column=1, end_row=i, end_column=9); c.alignment = Alignment(wrap_text=True)
        ws.row_dimensions[i].height = 28
    _widths(ws, [10, 15, 16, 14, 14, 13, 15, 13, 18])

    # ---- Catalogue
    if catalogue is not None:
        ws = wb.create_sheet("Bond catalogue")
        excl = {b.id: why for b, why in result.excluded}
        cols = ["ID", "Bond", "Issuer", "Source", "YTM", "Coupon", "Maturity", "Minimum (Rs)", "Payouts", "Structure",
                "Rating", "Read on", "Used in plan", "Why left out", "Listing"]
        used = {h["id"] for h in result.holdings}
        rows = [(b.id, b.name, b.issuer, b.source, b.ytm, b.coupon, b.maturity, b.min_investment, b.frequency, b.structure,
                 b.rating, b.read_on, "yes" if b.id in used else "", excl.get(b.id, ""), b.url) for b in catalogue]
        _table(ws, 1, cols, rows, [None, None, None, None, PCT, PCT, "dd mmm yyyy", INR] + [None] * 7)
        _widths(ws, [16, 34, 26, 18, 8, 8, 12, 11, 10, 10, 12, 11, 8, 26, 50])

    # ---- Sources
    ws = wb.create_sheet("Sources")
    _table(ws, 1, ["What it supports", "Source", "Read on"], SOURCES, [None, None, None])
    _widths(ws, [80, 90, 12])
    wb.save(path)
    return path
