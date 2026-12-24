"""One refresh run (blueprint, How a refresh runs): fetch every feed, parse, validate, compare each figure
with the last published value, and decide whether the run is clean.

Clean (Parth's decision 7, 23 Dec 2026) means every source answered and parsed, every record passed its
checks, and no figure moved more than its jump limit since the last publish. A figure with no jump limit
never publishes itself, and any change to the SCSS rate is held. The workflow adds the last two tests
(the tests pass on the new data; the change touches data files only) before it publishes a clean run by
itself; anything else goes to a branch for Parth's merge. After two runs in a row that fail the clean
check, self-publishing stops until Parth resets the count in the state file.

A failed feed keeps its last accepted value. Nothing here reads Wint Wealth.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import date
from typing import Callable

from . import amfi, byhand
from .core import FeedError, Record, fetch, ist_now  # noqa: F401

# jump limits since the last publish (decision 7): ("abs", points as a fraction), ("rel", share), ("any",) for
# every change held; a figure missing here never publishes itself
JUMPS: dict[str, tuple] = {
    "gsec.10y": ("abs", 0.005),
    "fd.sbi-senior-5-10y": ("abs", 0.005),
    "scss.rate": ("any",),
    "cpi.yoy": ("abs", 0.01),
    "nav.uti-nifty50": ("rel", 0.10),
}
DATA_PATHS = ["docs/data/feeds/latest.json", "docs/data/feeds/state.json"]

# AMFI scheme codes: UTI Nifty 50 Index Fund and Bandhan Nifty 50 Index Fund, direct growth (to confirm
# against AMFI's file on the first run; a wrong code fails loudly)
UTI, BANDHAN = "120716", "118482"


def jump_ok(rid: str, old: float | None, new: float) -> tuple[bool, str]:
    """Is the move from the last published value within the figure's limit?"""
    if old is None:
        return False, "first value: held for a person to confirm"
    rule = JUMPS.get(rid)
    if rule is None:
        return (True, "unchanged") if old == new else (False, "no jump limit: a change never publishes itself")
    if old == new:
        return True, "unchanged"
    if rule[0] == "any":
        return False, "any change is held until the official notice is read"
    move = abs(new - old) if rule[0] == "abs" else abs(new - old) / abs(old)
    return (True, f"moved {move:.4g}, within {rule[1]}") if move <= rule[1] else (False, f"moved {move:.4g}, beyond its limit of {rule[1]}")


def run(feeds: dict[str, Callable[[str], list[Record]]], published: dict, state: dict) -> dict:
    """Run every feed. Returns the new file contents, the summary rows, the new state and whether the run is clean."""
    now = ist_now().isoformat(timespec="seconds")
    old = published.get("records", {})
    records = dict(old)
    rows, clean = [], True
    for name, feed in feeds.items():
        try:
            got = feed(now)
        except FeedError as e:
            clean = False
            rows.append({"feed": name, "id": "-", "status": "failed", "old": None, "new": None, "as_of": None, "why": str(e)})
            continue
        except Exception as e:   # one malformed page never stops the whole run (fault F-8)
            clean = False
            rows.append({"feed": name, "id": "-", "status": "failed", "old": None, "new": None, "as_of": None, "why": f"{type(e).__name__}: {e}"})
            continue
        for r in got:
            prev = old.get(r.id, {}).get("value")
            ok, why = jump_ok(r.id, prev, r.value)
            records[r.id] = {**r.to_json(), "status": "accepted" if ok else "held"}
            rows.append({"feed": name, "id": r.id, "status": "accepted" if ok else "held", "old": prev, "new": r.value, "as_of": r.as_of, "why": why})
            clean = clean and ok
    failed_runs = 0 if clean else state.get("failedCleanRuns", 0) + 1
    stopped = state.get("selfPublishStopped", False) or failed_runs >= 2
    return {"file": {"records": records, "refreshed_at": now}, "rows": rows, "clean": clean and not stopped,
            "state": {"failedCleanRuns": failed_runs, "selfPublishStopped": stopped}}


def summary(result: dict) -> str:
    """The job summary: every feed with its old value, new value, as-of date and status."""
    lines = ["| Feed | Figure | Old | New | As of | Status | Why |", "|---|---|---|---|---|---|---|"]
    for r in result["rows"]:
        lines.append(f"| {r['feed']} | {r['id']} | {r['old']} | {r['new']} | {r['as_of']} | {r['status']} | {r['why']} |")
    head = "Clean: this run publishes itself." if result["clean"] else "Not clean: staged on a branch for Parth's merge."
    if result["state"]["selfPublishStopped"]:
        head += " Self-publishing is stopped after two runs in a row that failed the clean check; Parth resets it in docs/data/feeds/state.json."
    return head + "\n\n" + "\n".join(lines) + "\n"


def live_feeds(root: str) -> dict[str, Callable[[str], list[Record]]]:
    """The feeds a real run reads: AMFI's file with its history from mfapi.in, and the by-hand files."""
    def file(kind: str):
        return lambda now: [byhand.read(kind, open(os.path.join(root, "docs", "data", "feeds", "by-hand", f"{kind}.json"), encoding="utf-8").read(), now)]

    def nifty(now: str):
        navall = amfi.parse_navall(fetch(amfi.AMFI_URL).decode("utf-8", "replace"), [UTI, BANDHAN])
        main = amfi.parse_history(fetch(amfi.MFAPI_URL.format(code=UTI)).decode("utf-8"))
        second = amfi.parse_history(fetch(amfi.MFAPI_URL.format(code=BANDHAN)).decode("utf-8"))
        end = amfi.month_end_before(date.fromisoformat(now[:10]))
        nav, day = navall[UTI]
        return [amfi.equity_return(main, second, navall, UTI, end, now),
                Record(id="nav.uti-nifty50", value=nav, unit="rupees per unit", source_url=amfi.AMFI_URL, tier="regulator", as_of=day, fetched_at=now,
                       method="read", label="UTI Nifty 50 Index Fund NAV (AMFI)", checks=["AMFI's own file"])]
    # SBI's and Indian Bank's pages stay off: their terms need written approval before their content is
    # shown, and the family page is public (registry feeds.site-terms). Their readers and tests are kept for
    # the day Parth decides; FD rates go in by hand with the offers, and the SCSS rate is a by-hand file.
    return {
        "SCSS rate (by hand)": file("scss-rate"),
        "Nifty 50 fund NAVs": nifty,
        "G-sec curve (by hand)": file("gsec-curve"),
        "CPI (by hand)": file("cpi"),
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", default=os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    a = ap.parse_args(argv)
    path = lambda name: os.path.join(a.root, "docs", "data", "feeds", name)
    published = json.load(open(path("latest.json"), encoding="utf-8")) if os.path.exists(path("latest.json")) else {}
    state = json.load(open(path("state.json"), encoding="utf-8")) if os.path.exists(path("state.json")) else {}
    result = run(live_feeds(a.root), published, state)
    for name, body in (("latest.json", result["file"]), ("state.json", result["state"])):
        with open(path(name), "w", encoding="utf-8") as f:
            json.dump(body, f, indent=1, ensure_ascii=False)
            f.write("\n")
    text = summary(result)
    print(text)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(text)
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
            f.write(f"clean={'true' if result['clean'] else 'false'}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
