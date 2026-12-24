"""Data feeds (application plan, step 8): each parser against a stored copy of its page and damaged
versions of it, the careful fetch, the by-hand files, and the refresh's clean rule. Fixtures are hand-made
pages with the sources' structure and invented numbers."""
import io
import json
import os
import re
import sys
import urllib.error
from datetime import date

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from bondmaker.feeds import amfi, byhand, core, publish, refresh, sbi, scss  # noqa: E402

FIX = os.path.join(ROOT, "tests", "feeds", "fixtures")
NOW = "2026-12-24T09:00:00+05:30"
read = lambda name: open(os.path.join(FIX, name), encoding="utf-8").read()


# --- SBI -----------------------------------------------------------------------------------------------
def test_sbi_reads_the_revised_senior_rate_by_header_names():
    r = sbi.parse(read("sbi.html"), NOW)
    assert r.value == pytest.approx(0.0715) and r.as_of == "2026-12-15" and r.id == "fd.sbi-senior-5-10y"


def test_sbi_a_moved_column_still_reads_the_right_figure():
    page = read("sbi.html")
    # swap the public and senior revised columns, header and cells alike
    rows = re.findall(r"<tr>.*?</tr>", page, re.S)
    swapped = page
    for row in rows:
        cells = re.findall(r"<t[hd]>.*?</t[hd]>", row)
        cells[2], cells[4] = cells[4], cells[2]
        swapped = swapped.replace(row, "<tr>" + "".join(cells) + "</tr>")
    assert sbi.parse(swapped, NOW).value == pytest.approx(0.0715)


def test_sbi_bare_numbers_without_percent_signs_are_read_fault_F10():
    assert sbi.parse(read("sbi.html").replace("%", ""), NOW).value == pytest.approx(0.0715)


@pytest.mark.parametrize("damage,why", [
    (lambda p: p.replace("Senior Citizens", "Seniors (older)").replace("Senior", "Elder"), "senior"),
    (lambda p: re.sub(r"<tr>.*</tr>", "", p, flags=re.S), "senior"),
    (lambda p: "<html><body><h1>500 Internal Server Error</h1></body></html>", "senior"),
    (lambda p: p.replace("7.15*", "n/a"), "not a rate"),
    (lambda p: p.replace("w.e.f.", "from"), "w.e.f"),
    (lambda p: p.replace("5 years and up to 10 years", "5 to 10"), "one row"),
])
def test_sbi_damaged_pages_are_rejected_with_a_reason(damage, why):
    with pytest.raises(core.FeedError, match=re.compile(why, re.I)):
        sbi.parse(damage(read("sbi.html")), NOW)


# --- SCSS ----------------------------------------------------------------------------------------------
def test_scss_reads_the_latest_quarter():
    r = scss.parse(read("indian-bank-scss.html"), NOW)
    assert r.value == pytest.approx(0.083) and r.as_of == "2026-10-01" and r.valid_to == "2026-12-31"
    assert any("single source" in c for c in r.checks)


@pytest.mark.parametrize("damage,why", [
    (lambda p: p.replace("Scheme</th>", "Name</th>"), "scheme"),
    (lambda p: re.sub(r"from \d{2}\.\d{2}\.\d{4} to \d{2}\.\d{2}\.\d{4}", "", p), "period"),
    (lambda p: p.replace("Senior Citizen", "Senior"), "Senior Citizens row"),
    (lambda p: p.replace("8.3%", "eight"), "not a rate"),
    (lambda p: "<html>Service unavailable</html>", "Rate of interest"),
])
def test_scss_damaged_pages_are_rejected_with_a_reason(damage, why):
    with pytest.raises(core.FeedError, match=re.compile(why, re.I)):
        scss.parse(damage(read("indian-bank-scss.html")), NOW)


# --- AMFI and the 5-year return ------------------------------------------------------------------------
def test_amfi_file_is_read_by_its_column_names():
    got = amfi.parse_navall(read("navall.txt"), ["120716", "118482"])
    assert got == {"120716": (200.0, "2026-10-31"), "118482": (50.0, "2026-10-31")}
    with pytest.raises(core.FeedError, match="no NAV for scheme 999"):
        amfi.parse_navall(read("navall.txt"), ["999"])
    with pytest.raises(core.FeedError, match="header"):
        amfi.parse_navall("nothing here", ["1"])
    with pytest.raises(core.FeedError, match="missing column"):
        amfi.parse_navall("Scheme Code;Name;Date\n1;x;31-Oct-2026", ["1"])


def test_the_return_is_computed_from_navs_and_cross_checked():
    main, second = amfi.parse_history(read("mfapi-main.json")), amfi.parse_history(read("mfapi-second.json"))
    navall = amfi.parse_navall(read("navall.txt"), ["120716", "118482"])
    r = amfi.equity_return(main, second, navall, "120716", "2026-10-31", NOW)
    assert r.value == pytest.approx(0.10, abs=2e-6) and r.method == "computed"
    # a second fund that disagrees by more than half a point
    off = [(d, v * (1.2 if d > "2026" else 1)) for d, v in second]
    with pytest.raises(core.FeedError, match="differ"):
        amfi.equity_return(main, off, navall, "120716", "2026-10-31", NOW)
    # the mirror's NAV doesn't match AMFI's own file
    with pytest.raises(core.FeedError, match="doesn't match AMFI"):
        amfi.equity_return(main, second, {"120716": (201.0, "2026-10-31")}, "120716", "2026-10-31", NOW)
    with pytest.raises(core.FeedError, match="within 7 days"):
        amfi.nav_on(main, "2021-10-01")
    with pytest.raises(core.FeedError, match="fewer than two"):
        amfi.parse_history('{"data": [{"date": "01-01-2026", "nav": "1"}]}')
    with pytest.raises(core.FeedError, match="mfapi"):
        amfi.parse_history("<html>500</html>")
    # the mirror a business day behind AMFI (F10-04): Friday's NAV against AMFI's Monday, within a day's move
    fri = [(d, v) for d, v in main if d < "2026-10-30"] + [("2026-10-30", 199.5)]
    lag = amfi.equity_return(fri, second, {"120716": (200.0, "2026-11-02")}, "120716", "2026-10-31", NOW)
    assert "a business day behind AMFI (2026-10-30)" in lag.checks[1]
    old = [(d, v) for d, v in main if d < "2026-10-30"] + [("2026-10-27", 199.5)]
    with pytest.raises(core.FeedError, match="more than a business day behind"):
        amfi.equity_return(old, second, {"120716": (200.0, "2026-11-02")}, "120716", "2026-10-31", NOW)
    with pytest.raises(core.FeedError, match="more than 5% from AMFI's"):
        amfi.equity_return(fri, second, {"120716": (240.0, "2026-11-02")}, "120716", "2026-10-31", NOW)
    assert amfi.previous_weekday("2026-11-02") == "2026-10-30" and amfi.previous_weekday("2026-11-02", 2) == "2026-10-29"
    assert amfi.month_end_before(date(2026, 12, 24)) == "2026-11-30"
    assert amfi.iso("22-Dec-2026") == "2026-12-22" and amfi.iso("22-12-2026") == "2026-12-22"


# --- by hand -------------------------------------------------------------------------------------------
def test_by_hand_files_in_the_repo_pass_their_checks():
    for kind in ("gsec-curve", "cpi", "scss-rate"):
        body = open(os.path.join(ROOT, "docs", "data", "feeds", "by-hand", f"{kind}.json"), encoding="utf-8").read()
        r = byhand.read(kind, body, NOW)
        assert r.method == "by-hand" and r.source_url.startswith("https://")
    # the SCSS rate is from a news report and good only to its quarter's end
    scss_body = open(os.path.join(ROOT, "docs", "data", "feeds", "by-hand", "scss-rate.json"), encoding="utf-8").read()
    r = byhand.read("scss-rate", scss_body, NOW)
    assert "news report" in r.label and any("Finance Ministry notice" in c for c in r.checks)
    with pytest.raises(core.FeedError, match="quarter ended on 2026-12-31"):
        byhand.read("scss-rate", scss_body, "2027-01-01T09:00:00+05:30")
    with pytest.raises(core.FeedError, match="valid_to"):
        byhand.read("scss-rate", json.dumps({**json.loads(scss_body), "valid_to": None}), NOW)
    with pytest.raises(core.FeedError, match="outside"):
        byhand.read("cpi", json.dumps({"value": 0.6, "as_of": "2026-11-30", "source_url": "https://x", "entered_by": "me"}), NOW)
    with pytest.raises(core.FeedError, match="https"):
        byhand.read("cpi", json.dumps({"value": 0.06, "as_of": "2026-11-30", "source_url": "http://x", "entered_by": "me"}), NOW)
    with pytest.raises(core.FeedError, match="entered_by"):
        byhand.read("cpi", json.dumps({"value": 0.06, "as_of": "2026-11-30", "source_url": "https://x"}), NOW)


# --- the careful fetch ---------------------------------------------------------------------------------
class _Resp(io.BytesIO):
    def __enter__(self): return self
    def __exit__(self, *a): return False


def _err(code, retry=None):
    h = {"Retry-After": retry} if retry else {}
    return urllib.error.HTTPError("https://x", code, "err", h, None)


def test_fetch_retries_429_and_5xx_honouring_retry_after_and_never_retries_a_404():
    calls, waits = [], []
    seq = [_err(429, "7"), _err(503), _Resp(b"ok")]
    def opener(req, timeout):
        calls.append(req.full_url)
        r = seq.pop(0)
        if isinstance(r, Exception): raise r
        return r
    assert core.fetch("https://x", opener=opener, sleep=waits.append) == b"ok"
    assert waits == [7.0, 2]
    with pytest.raises(core.FeedError, match="HTTP 404"):
        core.fetch("https://x", opener=lambda r, timeout: (_ for _ in ()).throw(_err(404)), sleep=waits.append)
    with pytest.raises(core.FeedError, match="no answer after 2 tries"):
        core.fetch("https://x", tries=2, opener=lambda r, timeout: (_ for _ in ()).throw(_err(500)), sleep=waits.append)
    with pytest.raises(core.FeedError, match="empty"):
        core.fetch("https://x", opener=lambda r, timeout: _Resp(b""), sleep=waits.append)


def test_dates_are_indian_and_helpers_reject_what_they_cant_read():
    assert core.ist_now().utcoffset().total_seconds() == 19800
    with pytest.raises(core.FeedError):
        core.dmy("2026-12-15")
    with pytest.raises(core.FeedError, match="expected one column"):
        core.column(["Rate", "Rate"], "rate")


# --- the refresh ---------------------------------------------------------------------------------------
def rec(rid, value):
    return core.Record(id=rid, value=value, unit="u", source_url="https://x", tier="issuer", as_of="2026-12-23", fetched_at=NOW, method="read")


def published(**values):
    return {"records": {k.replace("_", "."): {"value": v} for k, v in values.items()}}


def test_a_refresh_is_clean_only_when_every_feed_answers_and_nothing_moves_past_its_limit():
    base = published(gsec_10y=0.07262)
    same = refresh.run({"g": lambda now: [rec("gsec.10y", 0.07262)]}, base, {})
    assert same["clean"] and same["rows"][0]["status"] == "accepted"
    small = refresh.run({"g": lambda now: [rec("gsec.10y", 0.0750)]}, base, {})
    assert small["clean"]
    big = refresh.run({"g": lambda now: [rec("gsec.10y", 0.0800)]}, base, {})
    assert not big["clean"] and big["rows"][0]["status"] == "held" and "beyond its limit" in big["rows"][0]["why"]
    # the held value is staged for Parth's merge, marked as held
    assert big["file"]["records"]["gsec.10y"]["status"] == "held"


def test_scss_changes_and_figures_with_no_limit_never_publish_themselves():
    s = refresh.run({"s": lambda now: [rec("scss.rate", 0.0821)]}, published(scss_rate=0.082), {})
    assert not s["clean"] and "official notice" in s["rows"][0]["why"]
    e = refresh.run({"e": lambda now: [rec("equity.return", 0.11)]}, published(equity_return=0.101), {})
    assert not e["clean"] and "no jump limit" in e["rows"][0]["why"]
    first = refresh.run({"g": lambda now: [rec("gsec.10y", 0.07)]}, {}, {})
    assert not first["clean"] and "first value" in first["rows"][0]["why"]
    nav = refresh.run({"n": lambda now: [rec("nav.uti-nifty50", 205.0)]}, {"records": {"nav.uti-nifty50": {"value": 200.0}}}, {})
    assert nav["clean"]


def test_a_failed_feed_keeps_its_last_value_and_doesnt_stop_the_others():
    def broken(now): raise core.FeedError("HTTP 500")
    def crash(now): raise KeyError("columns")
    r = refresh.run({"a": broken, "b": crash, "g": lambda now: [rec("gsec.10y", 0.07262)]}, published(gsec_10y=0.07262, fd_x=0.07), {})
    assert not r["clean"]
    assert r["file"]["records"]["fd.x"] == {"value": 0.07}
    assert [x["status"] for x in r["rows"]] == ["failed", "failed", "accepted"]
    assert "KeyError" in r["rows"][1]["why"]
    text = refresh.summary(r)
    assert text.startswith("Not clean") and "| a | - | None | None | None | failed | HTTP 500 |" in text


def test_two_failed_clean_checks_in_a_row_stop_self_publishing_until_parth_resets_it():
    bad = {"g": lambda now: [rec("gsec.10y", 0.09)]}
    good = {"g": lambda now: [rec("gsec.10y", 0.07262)]}
    one = refresh.run(bad, published(gsec_10y=0.07262), {})
    two = refresh.run(bad, published(gsec_10y=0.07262), one["state"])
    assert two["state"] == {"failedCleanRuns": 2, "selfPublishStopped": True}
    after = refresh.run(good, published(gsec_10y=0.07262), two["state"])
    assert not after["clean"] and "Self-publishing is stopped" in refresh.summary(after)
    assert refresh.run(good, published(gsec_10y=0.07262), {"failedCleanRuns": 0, "selfPublishStopped": False})["clean"]


def test_live_runs_read_no_site_whose_terms_need_approval_before_display():
    feeds = refresh.live_feeds(ROOT)
    assert "SBI FD rates" not in feeds and not any("Indian Bank" in k for k in feeds)
    src = open(os.path.join(ROOT, "bondmaker", "feeds", "refresh.py"), encoding="utf-8").read()
    assert "sbi.URL" not in src and "scss.URL" not in src
    # the SCSS rate is read from its by-hand file
    assert feeds["SCSS rate (by hand)"](NOW)[0].id == "scss.rate"
    reg = {e["id"]: e for e in json.load(open(os.path.join(ROOT, "docs", "data", "assumptions.json"), encoding="utf-8"))["entries"]}
    assert reg["feeds.site-terms"]["value"]["SBI FD rates"].startswith("off")


# --- publishing a run (the workflow's commit-and-push step, against real git repositories) ---------------
def _sh(cwd, *args):
    import subprocess
    return subprocess.run(list(args), cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


@pytest.fixture
def origin(tmp_path):
    """A bare 'origin' whose main holds the data files, and a function that clones it as a fresh run would."""
    bare, seed = tmp_path / "origin.git", tmp_path / "seed"
    _sh(tmp_path, "git", "init", "-q", "--bare", "-b", "main", str(bare))
    _sh(tmp_path, "git", "clone", "-q", str(bare), str(seed))
    os.makedirs(seed / "docs" / "data" / "feeds")
    (seed / "docs" / "data" / "feeds" / "latest.json").write_text(json.dumps({"records": {"gsec.10y": {"value": 0.07262}}}))
    (seed / "docs" / "data" / "feeds" / "state.json").write_text(json.dumps({"failedCleanRuns": 0, "selfPublishStopped": False}))
    (seed / "code.txt").write_text("code\n")
    for c in (["git", "add", "-A"], ["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "seed"], ["git", "push", "-q", "origin", "HEAD:main"]):
        _sh(seed, *c)
    n = {"i": 0}

    def clone():
        n["i"] += 1
        d = tmp_path / f"run{n['i']}"
        _sh(tmp_path, "git", "clone", "-q", str(bare), str(d))
        _sh(d, "git", "config", "user.name", "data-refresh")
        _sh(d, "git", "config", "user.email", "bot@example.invalid")
        return d
    return bare, clone


def _one_run(repo, feeds, run_id, tests=None):
    """What the workflow does: read the files on main, run the feeds, write the files, then publish."""
    f = lambda name: repo / "docs" / "data" / "feeds" / name
    r = refresh.run(feeds, json.loads(f("latest.json").read_text()), json.loads(f("state.json").read_text()))
    f("latest.json").write_text(json.dumps(r["file"]))
    f("state.json").write_text(json.dumps(r["state"]))
    return publish.publish(str(repo), r["clean"], run_id, "2026-12-24", tests or [f"{sys.executable} -c pass"])


def _main_file(bare, name):
    return json.loads(_sh(bare, "git", "show", f"main:docs/data/feeds/{name}"))


def test_two_unclean_runs_in_a_row_stop_self_publishing_across_real_runs_F10_01(origin):
    bare, clone = origin
    bad = {"g": lambda now: [rec("gsec.10y", 0.09)]}
    good = {"g": lambda now: [rec("gsec.10y", 0.07262)]}
    one = _one_run(clone(), bad, "1")
    assert one["outcome"] == "staged" and one["state"] == "recorded"
    # main carries the count but not the held figure, which waits on the run's branch
    assert _main_file(bare, "state.json") == {"failedCleanRuns": 1, "selfPublishStopped": False}
    assert _main_file(bare, "latest.json")["records"]["gsec.10y"]["value"] == 0.07262
    assert json.loads(_sh(bare, "git", "show", "data-refresh/2026-12-24-1:docs/data/feeds/latest.json"))["records"]["gsec.10y"]["value"] == 0.09
    # only the state file changed on main
    assert _sh(bare, "git", "diff", "--name-only", "main~1", "main") == "docs/data/feeds/state.json"
    two = _one_run(clone(), bad, "2")
    assert two["outcome"] == "staged" and _main_file(bare, "state.json") == {"failedCleanRuns": 2, "selfPublishStopped": True}
    # a clean run after that is staged, not published, until Parth resets the state on main
    three = _one_run(clone(), good, "3")
    assert three["outcome"] == "staged" and _main_file(bare, "state.json")["selfPublishStopped"] is True
    assert "data-refresh/2026-12-24-3" in _sh(bare, "git", "branch")


def test_a_clean_run_publishes_itself_and_a_failed_test_stages_it(origin):
    bare, clone = origin
    good = {"g": lambda now: [rec("gsec.10y", 0.0730)]}
    r = _one_run(clone(), good, "4")
    assert r["outcome"] == "published" and _main_file(bare, "latest.json")["records"]["gsec.10y"]["value"] == 0.0730
    failing = _one_run(clone(), {"g": lambda now: [rec("gsec.10y", 0.0735)]}, "5", tests=[f"{sys.executable} -c raise SystemExit(1)"])
    assert failing["outcome"] == "staged" and "tests: False" in " ".join(failing["log"])
    assert _main_file(bare, "latest.json")["records"]["gsec.10y"]["value"] == 0.0730
    # clean feeds whose tests fail count toward the two-failures stop
    assert _main_file(bare, "state.json") == {"failedCleanRuns": 1, "selfPublishStopped": False}
    again = _one_run(clone(), {"g": lambda now: [rec("gsec.10y", 0.0735)]}, "5b", tests=[f"{sys.executable} -c raise SystemExit(1)"])
    assert again["outcome"] == "staged" and _main_file(bare, "state.json") == {"failedCleanRuns": 2, "selfPublishStopped": True}


def test_a_run_that_changes_code_is_never_published(origin):
    bare, clone = origin
    repo = clone()
    (repo / "code.txt").write_text("changed\n")
    r = _one_run(repo, {"g": lambda now: [rec("gsec.10y", 0.0730)]}, "6")
    assert r["outcome"] == "staged" and "outside the data paths: code.txt" in " ".join(r["log"])
    assert _sh(bare, "git", "show", "main:code.txt") == "code"


def test_if_main_moves_mid_run_the_tests_run_again_on_the_rebased_commit_F10_03(origin, tmp_path):
    bare, clone = origin
    repo = clone()
    # someone pushes a code change to main while the run is reading its feeds
    other = clone()
    (other / "code.txt").write_text("moved\n")
    _sh(other, "git", "commit", "-qam", "moved")
    _sh(other, "git", "push", "-q", "origin", "HEAD:main")
    count = tmp_path / "count"
    t = f"{sys.executable} -c \"import pathlib; p = pathlib.Path(r'{count}'); p.write_text(p.read_text() + 'x' if p.exists() else 'x')\""
    r = _one_run(repo, {"g": lambda now: [rec("gsec.10y", 0.0730)]}, "7", tests=[t])
    assert r["outcome"] == "published"
    assert count.read_text() == "xx", "the tests ran on the run's commit and again on the rebased one"
    assert any("rebased" in line for line in r["log"])
    assert _sh(bare, "git", "show", "main:code.txt") == "moved"
    # if the tests fail on the rebased commit, it isn't published
    repo2, other2 = clone(), clone()
    (other2 / "code.txt").write_text("moved again\n")
    _sh(other2, "git", "commit", "-qam", "again")
    _sh(other2, "git", "push", "-q", "origin", "HEAD:main")
    once = tmp_path / "once"
    t2 = f"{sys.executable} -c \"import pathlib, sys; p = pathlib.Path(r'{once}'); sys.exit(1 if p.exists() else p.write_text('x') and 0)\""
    r2 = _one_run(repo2, {"g": lambda now: [rec("gsec.10y", 0.0731)]}, "8", tests=[t2])
    assert r2["outcome"] == "staged" and any("tests fail on the rebased commit" in line for line in r2["log"])
    assert _main_file(bare, "latest.json")["records"]["gsec.10y"]["value"] == 0.0730


def test_nothing_changed_publishes_nothing(origin):
    bare, clone = origin
    repo = clone()
    assert publish.publish(str(repo), True, "9", "2026-12-24", [])["outcome"] == "unchanged"


def test_no_feed_reads_wint_wealth():
    for f in os.listdir(os.path.join(ROOT, "bondmaker", "feeds")):
        if f.endswith(".py"):
            src = open(os.path.join(ROOT, "bondmaker", "feeds", f), encoding="utf-8").read()
            assert "wintwealth" not in src.lower(), f


def test_the_workflow_publishes_only_the_data_paths_the_refresh_writes():
    wf = open(os.path.join(ROOT, ".github", "workflows", "refresh.yml"), encoding="utf-8").read()
    assert "python -m bondmaker.feeds.publish" in wf and "npm test" in wf
    for p in refresh.DATA_PATHS:
        assert p in wf
    assert re.search(r"permissions:\s*\n\s*contents: write\s*\n", wf)
    for uses in re.findall(r"uses: (\S+)", wf):
        assert re.search(r"@[0-9a-f]{40}$", uses), uses
