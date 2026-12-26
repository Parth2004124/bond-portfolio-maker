"""The certificate checks every download uses: the computer's own trusted roots, plus the few public roots in
roots/ that a source's chain ends in and that a computer may not hold yet.

Python on Windows trusts only the roots already in the computer's local store, and Windows adds a root there
the first time something asks Windows itself to check a chain that ends in it; Chrome and Python don't. NSDL's
chain ends in "SSL.com TLS RSA Root CA 2022", and on Parth's laptop (26 Dec 2026) Python refused it as a
"self-signed certificate in certificate chain". That root is in Mozilla's list of trusted roots; the copy in
roots/ is Debian's ca-certificates copy of Mozilla's file (SHA-256 8F:AF:7D:2E:...:F2:ED), the same certificate
NSDL sends. Checks stay on: a root is added to the trusted set, nothing is skipped.
"""
from __future__ import annotations

import ssl
from functools import lru_cache
from pathlib import Path

ROOTS = Path(__file__).parent / "roots"


@lru_cache(maxsize=1)
def context() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    for pem in sorted(ROOTS.glob("*.pem")):
        ctx.load_verify_locations(cafile=str(pem))
    return ctx
