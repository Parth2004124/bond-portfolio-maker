"""What the refresh workflow does with a run's new data files (blueprint, How a refresh runs; Parth's
decisions 7 and 10, 23 Dec 2026), kept here so the tests can run it against a real git repository.

- The run's changes are committed. Guard (a): only the data paths may change. Guard (b): the tests run on
  the exact commit that is pushed.
- A clean run that passes both guards is pushed to main. If main moved during the run, the commit is rebased
  once, and both guards run again on the rebased commit before it is pushed (fault-finder F10-03).
- Anything else is pushed to its own data-refresh branch for Parth's merge. Its state file alone (the count
  of runs in a row that failed the clean check) is then committed on top of main and pushed there, after
  guard (a) for that one file, so the next run reads the count (fault-finder F10-01). A run whose feeds were clean but
  whose tests or paths guard failed counts too. That commit changes nothing else,
  so a held figure never reaches main this way.

To undo a self-published refresh, revert its commit; nothing here rewrites history.
"""
from __future__ import annotations

import argparse
import json
import os
import shlex
import subprocess
import sys

from .refresh import DATA_PATHS

STATE = "docs/data/feeds/state.json"


def git(repo: str, *args: str, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=repo, check=check, capture_output=True, text=True)


def changed_paths(repo: str) -> list[str]:
    return [p for p in git(repo, "diff", "--name-only", "HEAD~1", "HEAD").stdout.split() if p]


def only_data(repo: str, allowed: list[str]) -> tuple[bool, list[str]]:
    outside = [p for p in changed_paths(repo) if p not in allowed]
    return not outside, outside


def tests_pass(repo: str, commands: list[str]) -> bool:
    return all(subprocess.run(shlex.split(c), cwd=repo).returncode == 0 for c in commands)


def push_main(repo: str, commands: list[str], allowed: list[str], remote: str, log: list[str]) -> bool:
    """Push HEAD to main; if main moved, rebase once and run both guards again on the rebased commit."""
    if git(repo, "push", remote, "HEAD:main", check=False).returncode == 0:
        return True
    git(repo, "fetch", remote, "main")
    if git(repo, "rebase", f"{remote}/main", check=False).returncode != 0:
        git(repo, "rebase", "--abort", check=False)
        log.append("Main moved during the run and the rebase conflicted.")
        return False
    ok, outside = only_data(repo, allowed)
    if not ok:
        log.append(f"After the rebase the commit changes files outside the data paths: {', '.join(outside)}.")
        return False
    if not tests_pass(repo, commands):
        log.append("Main moved during the run, and the tests fail on the rebased commit.")
        return False
    log.append("Main moved during the run: rebased, and the tests passed again on the rebased commit.")
    return git(repo, "push", remote, "HEAD:main", check=False).returncode == 0


def publish(repo: str, clean: bool, run_id: str, day: str, commands: list[str], remote: str = "origin") -> dict:
    """Commit the run's files and publish or stage them. Returns what happened, for the job summary."""
    log: list[str] = []
    git(repo, "add", "-A")
    if git(repo, "diff", "--cached", "--quiet", check=False).returncode == 0:
        return {"outcome": "unchanged", "log": ["Nothing changed."]}
    git(repo, "commit", "-q", "-m", f"Data refresh {day} (run {run_id})")
    run_commit = git(repo, "rev-parse", "HEAD").stdout.strip()
    paths_ok, outside = only_data(repo, DATA_PATHS)
    if not paths_ok:
        log.append(f"Changed outside the data paths: {', '.join(outside)}.")
    tests_ok = paths_ok and tests_pass(repo, commands)
    if clean and paths_ok and tests_ok and push_main(repo, commands, DATA_PATHS, remote, log):
        sha = git(repo, "rev-parse", "HEAD").stdout.strip()
        return {"outcome": "published", "commit": sha, "log": log + [f"Published on main: {sha}. To undo it, revert that commit."]}
    branch = f"data-refresh/{day}-{run_id}"
    git(repo, "push", remote, f"{run_commit}:refs/heads/{branch}")
    log.append(f"Not published. Staged on {branch}. Clean: {clean}; data paths only: {paths_ok}; tests: {tests_ok}.")
    # the state file alone goes to main, so the next run counts this one
    git(repo, "fetch", remote, "main")
    git(repo, "checkout", "-q", "--detach", f"{remote}/main")
    git(repo, "checkout", run_commit, "--", STATE)
    if clean:
        # the feeds were clean but a guard failed: that counts toward the two-failures stop too
        state_path = os.path.join(repo, STATE)
        before = json.loads(git(repo, "show", f"{remote}/main:{STATE}").stdout or "{}")
        n = before.get("failedCleanRuns", 0) + 1
        with open(state_path, "w", encoding="utf-8") as f:
            json.dump({"failedCleanRuns": n, "selfPublishStopped": before.get("selfPublishStopped", False) or n >= 2}, f, indent=1)
            f.write("\n")
    if git(repo, "diff", "--cached", "--quiet", check=False).returncode == 0 and git(repo, "diff", "--quiet", check=False).returncode == 0:
        return {"outcome": "staged", "branch": branch, "state": "unchanged", "log": log}
    git(repo, "add", STATE)
    git(repo, "commit", "-q", "-m", f"Data refresh {day} (run {run_id}): count of runs that failed the clean check")
    # this commit changes only the state file on top of main, so guard (a) is checked and the tests are not
    # run on it: a run whose tests failed must still be counted
    state_ok = only_data(repo, [STATE])[0] and push_main(repo, [], [STATE], remote, log)
    log.append("The state file was recorded on main." if state_ok else "The state file could not be recorded on main; reset it there by hand.")
    return {"outcome": "staged", "branch": branch, "state": "recorded" if state_ok else "not recorded", "log": log}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--clean", required=True, choices=["true", "false"])
    ap.add_argument("--run-id", required=True)
    ap.add_argument("--day", required=True)
    ap.add_argument("--tests", action="append", default=[], help="a test command; give it once for each")
    ap.add_argument("--repo", default=".")
    a = ap.parse_args(argv)
    r = publish(a.repo, a.clean == "true", a.run_id, a.day, a.tests)
    text = "\n".join(r["log"]) + "\n"
    print(text)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(text)
    return 0 if r["outcome"] == "published" or r.get("state") in ("recorded", "unchanged") or r["outcome"] == "unchanged" else 1


if __name__ == "__main__":
    sys.exit(main())
