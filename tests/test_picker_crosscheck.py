"""The JavaScript bond picker against the independent Python cross-check, on the stored cases.

Each case runs through both: every lot's value after tax and credit loss must agree, and so must the
best plan's total value (within the JavaScript solver's 1e-6 gap). Run: python -m pytest -q tests
"""
import glob
import json
import os
import shutil
import subprocess
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from bondmaker.picker_check import pick  # noqa: E402

CASES = sorted(glob.glob(os.path.join(ROOT, "tests", "crosscheck", "cases", "*.json")))
NODE = shutil.which("node")


@pytest.mark.skipif(NODE is None, reason="node is not installed")
@pytest.mark.parametrize("path", CASES, ids=[os.path.basename(p)[:-5] for p in CASES])
def test_javascript_picker_matches_python(path):
    case = json.load(open(path))
    js = json.loads(subprocess.run([NODE, os.path.join(ROOT, "tests", "crosscheck", "js-pick.mjs"), path],
                                   capture_output=True, text=True, check=True).stdout)
    py = pick(case)
    assert set(js["lotValues"]) == set(py["lotValues"]), "the same offers and holders are left in"
    for k, v in py["lotValues"].items():
        assert abs(js["lotValues"][k] - v) <= 1e-9 * max(1.0, abs(v)), (k, js["lotValues"][k], v)
    assert js["proven"] is True
    assert abs(js["value"] - py["value"]) <= 1e-6 * max(1.0, py["value"]) + 1e-6, (js["value"], py["value"])
    assert js["spent"] <= case["money"] + 1e-6 and py["spent"] <= case["money"] + 1e-6


def test_cases_exist_and_stay_under_the_lp_switch():
    assert len(CASES) >= 4
    for p in CASES:
        c = json.load(open(p))
        assert c["money"] < c["limits"]["lpFrom"]
