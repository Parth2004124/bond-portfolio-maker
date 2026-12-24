"""Data feeds for the family planner (application plan, step 8; blueprint, Data feeds and how they refresh).

Each feed fetches its source, parses it by header names (never by position), and returns records that the
refresh validates, compares with the last published value and either accepts or holds for Parth. No feed
reads Wint Wealth: Wint refused automated access on 24 Dec 2026, so its offers stay hand-entered in the
browser and never enter the repo.
"""
