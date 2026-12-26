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

AUTH = "https://api.upstox.com/v2/login/authorization/dialog"
TOKEN = "https://api.upstox.com/v2/login/authorization/token"
QUOTES = "https://api.upstox.com/v2/market-quote/quotes"
BATCH = 500

Fetch = Callable[[urllib.request.Request], tuple[int, bytes]]


def _fetch(req: urllib.request.Request) -> tuple[int, bytes]:
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def login_url(api_key: str, redirect: str) -> str:
    return AUTH + "?" + urllib.parse.urlencode({"response_type": "code", "client_id": api_key, "redirect_uri": redirect})


def exchange_code(code: str, api_key: str, secret: str, redirect: str, fetch: Fetch = _fetch) -> str:
    """The access token for a login code."""
    body = urllib.parse.urlencode({"code": code, "client_id": api_key, "client_secret": secret, "redirect_uri": redirect,
                                   "grant_type": "authorization_code"}).encode()
    req = urllib.request.Request(TOKEN, data=body, method="POST", headers={"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"})
    status, raw = fetch(req)
    try:
        d = json.loads(raw)
    except ValueError:
        d = {}
    if status != 200 or not d.get("access_token"):
        raise RuntimeError(f"Upstox did not give a token (HTTP {status}): {(d.get('errors') or [{}])[0].get('message', 'no reason given')}")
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
        req = urllib.request.Request(f"{QUOTES}?{q}", headers={"Accept": "application/json", "Authorization": f"Bearer {token}"})
        status, raw = fetch(req)
        if status == 401:
            raise PermissionError("The Upstox sign-in has ended: sign in again")
        if status != 200:
            raise RuntimeError(f"Upstox quotes: HTTP {status}")
        out.update(parse_quotes(json.loads(raw)))
    return out
