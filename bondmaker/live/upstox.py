"""Live bond prices from Upstox, after the family's one-time login.

Upstox's API (https://upstox.com/developer/api-documentation/) is free for an account holder's own use. The
family creates an app once in Upstox's developer console, with the redirect URL this planner shows, and types
its API key and secret into the planner's settings. After that, signing in to Upstox once a day (Upstox's
tokens end at 3:30 a.m.) lets the planner read quotes:
  login      https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=..&redirect_uri=..
  token      POST https://api.upstox.com/v2/login/authorization/token (code, client_id, client_secret,
             redirect_uri, grant_type=authorization_code)
  quotes     GET https://api.upstox.com/v2/market-quote/quotes?instrument_key=K1,K2,.. (at most 500 keys)
The planner only reads quotes: it has no order, funds or holdings call.
"""
from __future__ import annotations

import json
import urllib.parse
import urllib.request
from typing import Callable

from . import tls

AUTH = "https://api.upstox.com/v2/login/authorization/dialog"
TOKEN = "https://api.upstox.com/v2/login/authorization/token"
QUOTES = "https://api.upstox.com/v2/market-quote/quotes"
BATCH = 500
# Upstox sits behind Cloudflare, which refuses Python's default "Python-urllib/3.x" signature with its error 1010
# (HTTP 403, "Access denied", not Upstox's own JSON): seen on Parth's first sign-in, 26 Dec 2026, and checked
# the same day against the token address, where any other User-Agent reached Upstox. So every call names itself.
UA = "FamilyPlanner/1.0 (private; Python urllib)"

Fetch = Callable[[urllib.request.Request], tuple[int, bytes]]


def _fetch(req: urllib.request.Request) -> tuple[int, bytes]:
    try:
        with urllib.request.urlopen(req, timeout=30, context=tls.context()) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def _request(url: str, data: bytes | None = None, headers: dict | None = None) -> urllib.request.Request:
    return urllib.request.Request(url, data=data, method="POST" if data is not None else "GET",
                                  headers={"User-Agent": UA, "Accept": "application/json", **(headers or {})})


def _why(status: int, raw: bytes, secrets: tuple[str, ...] = ()) -> str:
    """Why a call failed, in the answer's own words: Upstox's error message, Cloudflare's title and detail, or
    the start of a body that isn't JSON. Anything we sent that must stay private is cut out first."""
    text = raw.decode("utf-8", "replace")
    for s in secrets:
        if s and len(s) >= 4:
            text = text.replace(s, "[hidden]")
    try:
        d = json.loads(text)
    except ValueError:
        d = None
    if isinstance(d, dict):
        errs = d.get("errors") or []
        if errs and isinstance(errs[0], dict) and errs[0].get("message"):
            code = errs[0].get("errorCode") or errs[0].get("error_code")
            return f"{errs[0]['message']}{f' ({code})' if code else ''}"
        if d.get("title") or d.get("detail"):
            return " ".join(str(d.get(k)) for k in ("title", "detail") if d.get(k))[:300]
    short = " ".join(text.split())[:200]
    if isinstance(d, dict):
        return f"no reason given ({short})"
    return f"the answer wasn't Upstox's own: {short}" if short else "the answer was empty"


def login_url(api_key: str, redirect: str) -> str:
    return AUTH + "?" + urllib.parse.urlencode({"response_type": "code", "client_id": api_key, "redirect_uri": redirect})


def exchange_code(code: str, api_key: str, secret: str, redirect: str, fetch: Fetch = _fetch) -> str:
    """The access token for a login code."""
    body = urllib.parse.urlencode({"code": code, "client_id": api_key, "client_secret": secret, "redirect_uri": redirect,
                                   "grant_type": "authorization_code"}).encode()
    req = _request(TOKEN, body, {"Content-Type": "application/x-www-form-urlencoded"})
    status, raw = fetch(req)
    try:
        d = json.loads(raw)
    except ValueError:
        d = {}
    if status != 200 or not isinstance(d, dict) or not d.get("access_token"):
        raise RuntimeError(f"Upstox did not give a token (HTTP {status}): {_why(status, raw, (secret, code))}")
    return d["access_token"]


def parse_quotes(payload: dict) -> dict[str, dict]:
    """ISIN -> {last, ask, askQty, time} from one quotes answer. The key Upstox sends back is
    "NSE_EQ:SYMBOL"; the ISIN comes from instrument_token ("NSE_EQ|ISIN")."""
    out = {}
    for v in (payload.get("data") or {}).values():
        tok = str(v.get("instrument_token") or "")
        if "|" not in tok:
            continue
        isin = tok.split("|", 1)[1]
        sell = [s for s in ((v.get("depth") or {}).get("sell") or []) if s.get("price") and s.get("quantity")]
        q = {"last": v.get("last_price") or None, "time": v.get("last_trade_time") or v.get("timestamp")}
        if sell:
            q["ask"], q["askQty"] = sell[0]["price"], sell[0]["quantity"]
        if q["last"] or q.get("ask"):
            prev = out.get(isin)
            if not prev or (q.get("ask") and not prev.get("ask")):
                out[isin] = q
    return out


def quotes(keys: list[str], token: str, fetch: Fetch = _fetch) -> dict[str, dict]:
    """Quotes for instrument keys, in batches of 500. An expired token raises PermissionError."""
    out: dict[str, dict] = {}
    for i in range(0, len(keys), BATCH):
        q = urllib.parse.urlencode({"instrument_key": ",".join(keys[i:i + BATCH])})
        req = _request(f"{QUOTES}?{q}", headers={"Authorization": f"Bearer {token}"})
        status, raw = fetch(req)
        if status == 401:
            raise PermissionError("The Upstox sign-in has ended: sign in again")
        if status != 200:
            raise RuntimeError(f"Upstox quotes (HTTP {status}): {_why(status, raw, (token,))}")
        out.update(parse_quotes(json.loads(raw)))
    return out
