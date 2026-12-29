"""The automatic data feeds (bondmaker/live) and the private app (bondmaker/app), on real excerpts.

Fixtures in tests/fixtures/live are cut from the files the sources served on 24 Dec 2026: rows of NSDL's
debt list (as on 22.12.2026) for listed bonds of each kind the planner keeps or leaves out, NSE's entries in
Upstox's instrument file for those ISINs and for government securities, NSDL's defaulted-ISIN sheet, and
CCIL's three NDS-OM tables as answered that evening.
"""
from __future__ import annotations

import gzip
import json
import threading
import urllib.request
from datetime import date
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from bondmaker.live import ccil, exchange, links, nsdl, sources, universe, upstox

FX = Path(__file__).parent / "fixtures" / "live"
TODAY = date(2026, 12, 24)


@pytest.fixture(scope="module")
def nsdl_rows():
    return nsdl.parse((FX / "nsdl-excerpt.tsv").read_text())


@pytest.fixture(scope="module")
def listings():
    return exchange.parse((FX / "upstox-NSE-excerpt.json").read_bytes(), "NSE")


@pytest.fixture(scope="module")
def trades():
    return [t for k, r in ccil.TABLES.items() for t in ccil.parse(k, (FX / f"ccil-{r}.json").read_text())]


# ---------- NSDL ----------

def test_nsdl_reads_a_bond_as_the_file_has_it(nsdl_rows):
    b = nsdl_rows["INE053F08411"]
    assert (b.company, b.coupon, b.maturity, b.frequency, b.face) == ("INDIAN RAILWAY FINANCE CORPORATION LIMITED", 0.0737, "2029-07-31", "annual", 100000.0)
    assert (b.rating, b.agency, b.rated_on, b.defaulted, b.flags) == ("CARE AAA", "CARE", "2024-07-03", False, [])
    r = nsdl_rows["INE020B08FK1"]
    assert (r.rating, r.rated_on, r.maturity) == ("India Ratings AAA", "2024-10-22", "2039-11-30")


@pytest.mark.parametrize("text,want", [
    ("Once a year", "annual"), ("Twelve times a year", "monthly"), ("QUARTERLY ON 20 APR, 20 JUL, 20 OCT AND 20 JAN", "quarterly"),
    ("Semi annually on 15th April & 15th October & on maturity", "semiannual"), ("Twice a year", "semiannual"), ("On Maturity", "maturity"),
    ("PAYABLE ON MATURITY.", "maturity"), ("Irregular Occurence", None), ("At Any Time", None), ("N.A.", None), ("", None),
    ("ANNUAL ON 30 JUNE", "annual"), ("Four times a year", "quarterly")])
def test_nsdl_frequency_words(text, want):
    assert nsdl.frequency(text) == want


@pytest.mark.parametrize("text,want", [
    ("AAA ICRA LIMITED DT 29-10-2024", ("ICRA AAA", "ICRA", "2024-10-29", [])),
    ("AA+ CRISIL RATINGS LIMITED DT 03-07-2024", ("CRISIL AA+", "CRISIL", "2024-07-03", [])),
    ("PP-MLD A+ CRISIL RATINGS LIMITED DT 01-02-2025", ("CRISIL A+", "CRISIL", "2025-02-01", ["market-linked debenture"])),
    ("BBB- INDIA RATING AND RESEARCH PRIVATE LIMITED DT 10-01-2025", ("India Ratings BBB-", "India Ratings", "2025-01-10", [])),
    ("", None), ("NOT RATED", None)])
def test_nsdl_rating_words(text, want):
    assert nsdl.rating(text) == want


def test_nsdl_flags_each_kind_it_leaves_out(nsdl_rows):
    flags = {f for b in nsdl_rows.values() for f in b.flags}
    assert {"issuer can call it early", "no fixed coupon", "market-linked debenture"} <= flags
    assert all(b.coupon is None for b in nsdl_rows.values() if "no fixed coupon" in b.flags)


def test_nsdl_link_and_header_checks():
    page = '<a href="/nsdl/2026-12/Download_the_entire_list_of_Debt_Instruments_%28including_Redeemed%29_as_on_22.12.2026.xls">x</a>' \
           '<a href="/nsdl/2026-12/List_of_ISINs-Issuer_defaulted_in_redemption_Payment_as_on_18122026.xlsx">y</a>'
    assert nsdl.list_url(page).startswith("https://nsdl.com/nsdl/2026-12/Download_the_entire_list")
    assert nsdl.defaulted_url(page).endswith("18122026.xlsx")
    with pytest.raises(nsdl.NsdlError):
        nsdl.list_url("<html>no link</html>")
    with pytest.raises(nsdl.NsdlError, match="missing columns"):
        nsdl.parse("COMPANY\tISIN\nX\tINE000000000\n")


def test_nsdl_defaulted_sheet_has_isins():
    got = nsdl.defaulted_isins(sources.xlsx_strings((FX / "nsdl-defaulted.xlsx").read_bytes()))
    assert len(got) > 300 and all(len(i) == 12 and i.startswith("IN") for i in got)


# ---------- exchanges and CCIL ----------

def test_exchange_keeps_debt_only(listings):
    kinds = {x.kind for x in listings}
    assert kinds <= {"corporate", "gsec", "tbill", "sdl", "gold"} and {"corporate", "gsec", "tbill", "sdl"} <= kinds
    irfc = next(x for x in listings if x.isin == "INE053F08411")
    assert (irfc.key, irfc.symbol, irfc.lot) == ("NSE_EQ|INE053F08411", "737IRFC29", 1)
    assert not any("STRIPS" in x.name for x in listings if x.kind == "gsec")
    assert exchange.parse(gzip.compress((FX / "upstox-NSE-excerpt.json").read_bytes()), "NSE")[0].isin == listings[0].isin


def test_ccil_reads_price_and_yield_the_right_way_round(trades):
    gs = next(t for t in trades if t.name == "06.94 GS 2036")
    assert (gs.kind, gs.maturity, gs.coupon, gs.price, gs.ytm) == ("gsec", "2036-05-11", 0.0694, 97.77, 0.072706)
    tb = next(t for t in trades if t.name == "182 DTB 08042027")
    assert (tb.kind, tb.coupon, tb.price, tb.ytm) == ("tbill", None, 98.3187, 0.0618)
    wb = next(t for t in trades if t.name.startswith("08.15 WB SGS"))
    assert (wb.state, wb.price, wb.coupon) == ("West Bengal", 100.85, 0.0815)
    with pytest.raises(ValueError):
        ccil.parse("gsec", "<html>Bad Request</html>")


def test_accrued_interest_is_30_360_from_the_last_coupon():
    # 6.94% GS 2036 pays on 11 May and 11 Nov; 11 Nov to 24 Dec is 43 days on 30/360
    assert universe.accrued_30_360(0.0694, "2036-05-11", TODAY) == pytest.approx(6.94 * 43 / 360, abs=1e-6)
    assert universe.accrued_30_360(0.07, "2030-12-24", TODAY) == 0


# ---------- the universe ----------

def test_universe_without_upstox_buys_government_securities_and_says_why_bonds_wait(nsdl_rows, listings, trades):
    u = universe.build(nsdl_rows, set(), listings, trades, {}, TODAY)
    kinds = {o["kind"] for o in u["offers"]}
    assert kinds == {"gsec", "sdl", "tbill"}
    assert u["leftOut"]["no market price yet: connect Upstox"] >= 12
    assert u["leftOut"]["issuer can call it early"] >= 1
    g = next(o for o in u["offers"] if o["id"] == "06.94 GS 2036")
    assert (g["isin"], g["lotFace"], g["frequency"], g["issuer"]) == ("IN0020260025", 10000, "semiannual", "Government of India")
    assert g["availableOn"][0]["platform"] == "RBI Retail Direct"
    assert all(o["maturity"] > "2027-01-23" for o in u["offers"])


def test_universe_with_quotes_prices_corporate_bonds_per_100_of_face(nsdl_rows, listings, trades):
    isin = "INE053F08411"
    u = universe.build(nsdl_rows, set(), listings, trades, {isin: {"last": 100520.0, "ask": 100800.0, "askQty": 7, "time": "x"}}, TODAY)
    o = next(o for o in u["offers"] if o["id"] == isin)
    assert (o["price"], o["lotFace"], o["priceKind"], o["maxLots"], o["rating"]) == (100.8, 100000.0, "ask", 7, "CARE AAA")
    platforms = [l["platform"] for l in o["availableOn"]]
    assert platforms[:4] == ["IndiaBonds", "Groww", "BondsIndia", "Jiraaf"]
    assert o["availableOn"][0]["url"] == f"https://www.indiabonds.com/new-bond-details/{isin}/"
    # a defaulted issuer is left out even with a price
    u2 = universe.build(nsdl_rows, {isin}, listings, trades, {isin: {"last": 100520.0}}, TODAY)
    assert isin not in {o["id"] for o in u2["offers"]}
    assert next(e for e in u2["explorer"] if e.get("isin") == isin)["reason"].startswith("issuer defaulted")


def test_universe_refuses_a_price_far_from_face(nsdl_rows, listings, trades):
    isin = "INE053F08411"
    u = universe.build(nsdl_rows, set(), listings, trades, {isin: {"last": 1005.2}}, TODAY)
    assert next(e for e in u["explorer"] if e.get("isin") == isin)["reason"] == "no usable market price today"


# ---------- links ----------

def test_links_turn_not_found_into_search():
    d = {"platform": "BondsIndia", "url": "https://www.bondsindia.com/bond-directory/bonddetail/INE881J08672", "kind": "direct"}
    assert links.check(d, 200, "<h1>Security Not Found</h1>") == {"platform": "BondsIndia", "url": "https://www.bondsindia.com/", "kind": "search", "search": "INE881J08672", "checked": False}
    assert links.check(d, 200, "<h1>REC 7.09% 2039</h1>")["checked"] is True
    assert links.check(d, 404, "")["kind"] == "search"
    scss = links.available_on({"kind": "scss", "id": "scss-father"})
    assert scss[1]["url"] is None


# ---------- Upstox ----------

def test_upstox_quotes_read_by_isin_and_prefer_an_ask():
    payload = {"status": "success", "data": {
        "NSE_EQ:737IRFC29": {"instrument_token": "NSE_EQ|INE053F08411", "last_price": 1005.2, "last_trade_time": "1798100000000",
                             "depth": {"sell": [{"price": 1008.0, "quantity": 12, "orders": 1}], "buy": []}},
        "BSE_EQ:775IRFC33": {"instrument_token": "BSE_EQ|INE053F08270", "last_price": 1020.0, "depth": {"sell": [{"price": 0, "quantity": 0}]}}}}
    q = upstox.parse_quotes(payload)
    assert q["INE053F08411"] == {"last": 1005.2, "time": "1798100000000", "ask": 1008.0, "askQty": 12}
    assert "ask" not in q["INE053F08270"]


def test_upstox_batches_and_reports_an_ended_sign_in():
    calls = []

    def fake(req):
        calls.append(req.full_url)
        return 200, json.dumps({"data": {}}).encode()
    upstox.quotes([f"NSE_EQ|INE{i:09d}" for i in range(1201)], "tok", fetch=fake)
    assert len(calls) == 3 and all("api.upstox.com/v2/market-quote/quotes" in u for u in calls)
    with pytest.raises(PermissionError):
        upstox.quotes(["NSE_EQ|X"], "tok", fetch=lambda r: (401, b"{}"))
    with pytest.raises(RuntimeError, match="no reason"):
        upstox.exchange_code("c", "k", "s", "http://127.0.0.1:8765/upstox/callback", fetch=lambda r: (400, b"{}"))
    assert upstox.exchange_code("c", "k", "s", "r", fetch=lambda r: (200, b'{"access_token":"T"}')) == "T"
    assert upstox.login_url("KEY", "http://127.0.0.1:8765/upstox/callback").startswith("https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=KEY")


# ---------- sources, with no network ----------

def test_sources_read_all_from_a_fake_network(tmp_path):
    page = (b'<a href="/nsdl/2026-12/Download_the_entire_list_of_Debt_Instruments_%28including_Redeemed%29_as_on_22.12.2026.xls">a</a>'
            b'<a href="/nsdl/2026-12/List_of_ISINs-Issuer_defaulted_in_redemption_Payment_as_on_18122026.xlsx">b</a>')
    files = {sources.nsdl.PAGE_URL: page,
             "https://nsdl.com/nsdl/2026-12/Download_the_entire_list_of_Debt_Instruments_%28including_Redeemed%29_as_on_22.12.2026.xls": (FX / "nsdl-excerpt.tsv").read_bytes(),
             "https://nsdl.com/nsdl/2026-12/List_of_ISINs-Issuer_defaulted_in_redemption_Payment_as_on_18122026.xlsx": (FX / "nsdl-defaulted.xlsx").read_bytes(),
             exchange.URLS["NSE"]: gzip.compress((FX / "upstox-NSE-excerpt.json").read_bytes())}

    def http(url):
        if url not in files:
            raise OSError("unreachable")
        return files[url]
    gov = lambda: {k: (FX / f"ccil-{r}.json").read_text() for k, r in ccil.TABLES.items()}  # noqa: E731
    r = sources.read_all(tmp_path, TODAY, http=http, gov=gov)
    by = {s.name: s for s in r.status}
    assert by["NSDL debt list"].ok and by["NSDL debt list"].asOf == "2026-12-22"
    assert by["NSE listings (Upstox)"].ok and not by["BSE listings (Upstox)"].ok
    assert by["CCIL NDS-OM trades"].ok and len(r.trades) > 40
    # a second read comes from the cache, even with the network gone
    r2 = sources.read_all(tmp_path, TODAY, http=lambda u: (_ for _ in ()).throw(OSError("down")), gov=gov)
    assert len(r2.nsdl) == len(r.nsdl) and len(r2.listings) == len(r.listings)



def test_ccil_on_a_market_holiday_uses_the_last_market_days_trades(tmp_path):
    full = lambda: {k: (FX / f"ccil-{r}.json").read_text() for k, r in ccil.TABLES.items()}  # noqa: E731
    empty = lambda: {k: json.dumps({"result1": "[]"}) for k in ccil.TABLES}  # noqa: E731
    off = lambda u: (_ for _ in ()).throw(OSError("down"))  # noqa: E731
    # no market day saved yet: none to use, and the page says when they come back
    r0 = sources.read_all(tmp_path / "a", TODAY, http=off, gov=empty)
    s0 = next(s for s in r0.status if s.name == "CCIL NDS-OM trades")
    assert r0.trades == [] and "next market day" in s0.detail
    # a market day is saved, then a holiday shows none: the saved day's trades are used and named as such
    r1 = sources.read_all(tmp_path / "b", TODAY, http=off, gov=full)
    (tmp_path / "b" / "ccil.json").unlink()
    r2 = sources.read_all(tmp_path / "b", TODAY, http=off, gov=empty)
    s2 = next(s for s in r2.status if s.name == "CCIL NDS-OM trades")
    assert len(r2.trades) == len(r1.trades) > 40 and s2.ok and "last market day" in s2.detail and s2.asOf
    # CCIL can't be reached: the saved day stands in, and the page says it couldn't read CCIL
    (tmp_path / "b" / "ccil.json").unlink()
    r3 = sources.read_all(tmp_path / "b", TODAY, http=off, gov=lambda: (_ for _ in ()).throw(OSError("blocked")))
    s3 = next(s for s in r3.status if s.name == "CCIL NDS-OM trades")
    assert len(r3.trades) == len(r1.trades) and "could not be read" in s3.detail and "last market day" in s3.detail


def test_downloads_trust_ssl_coms_2022_root_with_checks_on():
    # NSDL's chain ends in SSL.com TLS RSA Root CA 2022, which Python on Windows may not find (26 Dec 2026)
    import hashlib
    import ssl
    from bondmaker.live import tls
    pem = (tls.ROOTS / "SSL.com_TLS_RSA_Root_CA_2022.pem").read_text()
    der = ssl.PEM_cert_to_DER_cert(pem)
    assert hashlib.sha256(der).hexdigest().upper().startswith("8FAF7D2E2CB4709B")
    ctx = tls.context()
    assert ctx.verify_mode == ssl.CERT_REQUIRED and ctx.check_hostname
    subjects = [dict(x[0] for x in c["subject"]).get("commonName") for c in ctx.get_ca_certs()]
    assert "SSL.com TLS RSA Root CA 2022" in subjects

# ---------- the app ----------

@pytest.fixture()
def app(tmp_path, nsdl_rows, listings, trades):
    from bondmaker import app as A

    def read(cache, today):
        return sources.Read(nsdl=nsdl_rows, listings=listings, trades=trades, status=[sources.Status("NSDL debt list", True, "fixture")])
    state = A.State(tmp_path, 0, read=read, quote=lambda keys, tok: {}, fetch_page=lambda u: (200, "Security Not Found"))
    srv = ThreadingHTTPServer(("127.0.0.1", 0), A.make_handler(state))
    state.port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield state
    srv.shutdown()


def _req(state, path, body=None, headers=None, host=None):
    req = urllib.request.Request(f"http://127.0.0.1:{state.port}{path}", data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Host": host or f"127.0.0.1:{state.port}", "Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def test_app_serves_the_page_and_its_modules_only(app):
    s, body = _req(app, "/")
    assert s == 200 and app.csrf.encode() in body
    assert _req(app, "/app/ui/app.mjs")[0] == 200 and _req(app, "/docs/engine/index.mjs")[0] == 200 and _req(app, "/docs/highs.wasm")[0] == 200
    assert _req(app, "/bondmaker/app.py")[0] == 404 and _req(app, "/app/ui/../../bondmaker/app.py")[0] == 404
    assert _req(app, "/", host="attacker.example:80")[0] == 403


def test_app_universe_and_upstox_settings(app):
    s, body = _req(app, "/api/universe")
    u = json.loads(body)
    assert s == 200 and len(u["offers"]) > 40 and u["upstox"] == {"keys": False, "signedIn": False, "analytics": False, "analyticsSavedOn": None,
                                                                   "redirect": f"http://127.0.0.1:{app.port}/upstox/callback"}
    assert any(x["name"] == "Upstox prices" and not x["ok"] for x in u["sources"])
    assert _req(app, "/api/upstox/keys", {"apiKey": "k", "apiSecret": "s"})[0] == 403          # no page key: refused
    s, body = _req(app, "/api/upstox/keys", {"apiKey": "k", "apiSecret": "s"}, {"X-Planner": app.csrf})
    assert s == 200 and json.loads(body)["keys"] is True
    assert (app.home / "settings.json").stat().st_mode & 0o077 == 0
    s, _ = _req(app, "/upstox/callback?code=x&state=forged")
    assert s == 400
    s, body = _req(app, "/api/links", {"urls": ["https://www.bondsindia.com/bond-directory/bonddetail/INE881J08672", "https://evil.example/x"]}, {"X-Planner": app.csrf})
    got = json.loads(body)
    assert list(got) == ["https://www.bondsindia.com/bond-directory/bonddetail/INE881J08672"] and got[next(iter(got))]["kind"] == "search"


def test_upstox_calls_name_themselves_and_failures_say_why():
    # Cloudflare refuses Python's default signature with error 1010 (26 Dec 2026): every call sends a User-Agent
    seen = []

    def fake(req):
        seen.append(req)
        return 200, b'{"access_token":"T"}'
    upstox.exchange_code("CODE1234", "KEY", "SECRET99", "http://127.0.0.1:8765/upstox/callback", fetch=fake)
    upstox.quotes(["NSE_EQ|X"], "TOKEN123", fetch=lambda r: (seen.append(r), (200, b'{"data":{}}'))[1])
    assert len(seen) == 2
    for r in seen:
        ua = r.get_header("User-agent")
        assert ua and "Python-urllib" not in ua.split(" ")[0]
        assert r.get_header("Accept") == "application/json"
    assert seen[0].get_method() == "POST" and seen[1].get_method() == "GET"
    # Cloudflare's own JSON: its title and detail
    cf = b'{"type":"https://developers.cloudflare.com/...error-1010/","title":"Error 1010: Access denied","status":403,"detail":"The site owner has blocked access based on your browser\'s signature."}'
    with pytest.raises(RuntimeError, match=r"HTTP 403\): Error 1010: Access denied The site owner"):
        upstox.exchange_code("c", "k", "s", "r", fetch=lambda r: (403, cf))
    # Upstox's own error, with its code
    up = b'{"status":"error","errors":[{"errorCode":"UDAPI100069","message":"Check your \'client_id\' and \'client_secret\'; one or both are incorrect."}]}'
    with pytest.raises(RuntimeError, match=r"HTTP 401\): Check your 'client_id'.*\(UDAPI100069\)"):
        upstox.exchange_code("c", "k", "s", "r", fetch=lambda r: (401, up))
    # a page that isn't JSON: the start of it, with the secret and the code cut out
    page = b"<html><body>Sorry, you have been blocked SECRET99 CODE1234 " + b"x" * 500 + b"</body></html>"
    with pytest.raises(RuntimeError) as e:
        upstox.exchange_code("CODE1234", "k", "SECRET99", "r", fetch=lambda r: (403, page))
    msg = str(e.value)
    assert "HTTP 403" in msg and "Sorry, you have been blocked" in msg and "SECRET99" not in msg and "CODE1234" not in msg and len(msg) < 320
    with pytest.raises(RuntimeError, match="the answer was empty"):
        upstox.exchange_code("c", "k", "s", "r", fetch=lambda r: (502, b""))
    # quotes: the token never shows in the message
    with pytest.raises(RuntimeError) as e:
        upstox.quotes(["NSE_EQ|X"], "TOKEN123", fetch=lambda r: (500, b"oops TOKEN123"))
    assert "TOKEN123" not in str(e.value) and "HTTP 500" in str(e.value)


def test_a_refused_upstox_token_is_not_shown_as_live(app):
    # the page's "Upstox live" comes from this answer: once the token is refused and dropped, it must say so
    app.save_settings({"upstoxAnalytics": {"token": "A" * 40, "savedOn": "2026-12-26"}})

    def refused(keys, tok):
        raise PermissionError("ended")
    app.quote = refused
    u = app.build(refresh=True)
    assert u["upstox"] == app.upstox_state()
    assert u["upstox"]["signedIn"] is False and u["upstox"]["analytics"] is False


def test_app_prices_with_an_upstox_analytics_token(app):
    # Upstox's analytics token: one year, read-only, no daily sign-in, and market quotes need no static IP
    seen = []
    app.quote = lambda keys, tok: (seen.append(tok), {})[1]
    assert _req(app, "/api/upstox/analytics", {"token": "x" * 40})[0] == 403                 # no page key: refused
    assert _req(app, "/api/upstox/analytics", {"token": "short"}, {"X-Planner": app.csrf})[0] == 400
    assert _req(app, "/api/upstox/analytics", {"token": "has a space " + "x" * 30}, {"X-Planner": app.csrf})[0] == 400
    s, body = _req(app, "/api/upstox/analytics", {"token": "A" * 40}, {"X-Planner": app.csrf})
    st = json.loads(body)
    assert s == 200 and st["analytics"] is True and st["signedIn"] is True and st["analyticsSavedOn"]
    assert (app.home / "settings.json").stat().st_mode & 0o077 == 0
    u = app.build(refresh=True)
    assert seen == ["A" * 40]
    assert any(x["name"] == "Upstox prices" and x["ok"] for x in u["sources"])
    # Upstox refuses the token: it is dropped, and the page says to make a new one

    def refused(keys, tok):
        raise PermissionError("ended")
    app.quote = refused
    u = app.build(refresh=True)
    msg = next(x for x in u["sources"] if x["name"] == "Upstox prices")
    assert not msg["ok"] and "analytics token" in msg["detail"] and "Generate" not in msg["detail"].split(":")[0]
    assert app.upstox_state()["analytics"] is False
    # forgetting removes every Upstox setting
    _req(app, "/api/upstox/analytics", {"token": "B" * 40}, {"X-Planner": app.csrf})
    s, body = _req(app, "/api/upstox/forget", {}, {"X-Planner": app.csrf})
    assert json.loads(body)["analytics"] is False and "upstoxAnalytics" not in json.loads((app.home / "settings.json").read_text())


def test_wint_link_is_built_from_the_issuer_and_isin_and_never_opened():
    # Wint's pages: /bonds/<issuer name, hyphenated>/<isin in lower case>/, as search results showed on 26 Dec 2026
    o = {"kind": "corporate", "isin": "INE0D7Q07ER9", "issuer": "TREASURE TREE INVESTMENTS LIMITED", "symbol": "TTIL"}
    w = next(x for x in links.available_on(o) if x["platform"] == "Wint Wealth")
    assert w == {"platform": "Wint Wealth", "url": "https://www.wintwealth.com/bonds/treasure-tree-investments-limited/ine0d7q07er9/",
                 "kind": "direct", "checked": None, "noCheck": True}
    assert links.slug("Moneywise Financial Services Private Limited") == "moneywise-financial-services-private-limited"
    assert links.slug("L&T Finance  Ltd.") == "l-t-finance-ltd"
    # the app never opens it: check() leaves it as it is, and the link checker skips it
    assert links.check(w, 404, "page not found") == w
    assert not any(w["url"].startswith(v.split("{")[0]) for v in links.PATTERNS.values())
    # no issuer name: Wint's own bonds page, to search there
    w2 = next(x for x in links.available_on({**o, "issuer": ""}) if x["platform"] == "Wint Wealth")
    assert w2["kind"] == "search" and w2["url"] == "https://www.wintwealth.com/bonds/"


def test_grip_link_carries_isin_issuer_coupon_and_year_and_is_never_opened():
    o = {"kind": "corporate", "isin": "INE219X07447", "issuer": "INDIGRID INFRASTRUCTURE TRUST", "coupon": 0.0788, "maturity": "2029-04-27"}
    g = next(x for x in links.available_on(o) if x["platform"] == "Grip")
    assert g["url"] == "https://www.gripinvest.in/bond-directory/bonds/INE219X07447-indigrid-infrastructure-trust-7-88-2029"
    assert g["kind"] == "direct" and g["noCheck"] is True and links.check(g, 404, "") == g
    assert links._pct(0.125) == "12-5" and links._pct(0.10) == "10" and links._pct(0.065) == "6-5"
    # direct links come first, then Wint and Grip, then the brokers with no page per bond
    order = [x["platform"] for x in links.available_on(o)]
    assert order == ["IndiaBonds", "Groww", "BondsIndia", "Jiraaf", "Wint Wealth", "Grip", "Zerodha (Kite)", "Upstox"]
    # no coupon: Grip's directory, to search there
    assert next(x for x in links.available_on({**o, "coupon": None}) if x["platform"] == "Grip")["kind"] == "search"
