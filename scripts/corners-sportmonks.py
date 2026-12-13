#!/usr/bin/env python3
"""Corner Kick AI Sportmonks adapter - free tier only, dormant without a token.

Reads SPORTMONKS_API_TOKEN from the environment (a GitHub Actions secret);
never from code, the repo, or the frontend. Without a token the adapter stays
dormant, writes its status record, and exits 0 so the rest of Corner Kick AI
and all of Fixturio keep running normally.

Rules this adapter enforces on itself:
- free plan only: Danish Superliga + Scottish Premiership, no paid Predictions
  add-on, no paid historical data;
- every response is cached on disk and reused, duplicate requests are skipped;
- a hard cap of MAX_CALLS requests per run, small sleeps between calls;
- a statistic is stored only after the actual API response was inspected and
  the corner statistic identifier (by name, not a hardcoded id) was verified;
- its records stay in data/corner_sportmonks*.json and are never merged into
  the football-data.co.uk dataset or any other engine's records.
"""
import json
import os
import re
import time
import urllib.request
from datetime import datetime, timedelta, timezone

BASE = "https://api.sportmonks.com/v3/football"
CACHE_FILE = "data/corner-sportmonks-cache.json"
OUT_FILE = "data/corner_sportmonks.json"
MOCK_FILE = "data/corner-sportmonks-mocktest.json"
CACHE_TTL = 6 * 3600
MAX_CALLS = 20
SLEEP = 1.2
TARGETS = [("Scotland", r"premiership"), ("Denmark", r"superliga")]
WINDOW_DAYS = 7


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Client:
    def __init__(self, token):
        self.token = token
        self.calls = 0
        self.hits = 0
        try:
            self.cache = json.load(open(CACHE_FILE, encoding="utf-8"))
        except Exception:
            self.cache = {}

    def get(self, path):
        entry = self.cache.get(path)
        if entry and time.time() - entry["ts"] < CACHE_TTL:
            self.hits += 1
            return entry["data"]
        if self.calls >= MAX_CALLS:
            raise RuntimeError("per-run request cap reached")
        req = urllib.request.Request(BASE + path, headers={"Authorization": self.token})
        with urllib.request.urlopen(req, timeout=30) as r:
            data = json.loads(r.read().decode())
        self.calls += 1
        self.cache[path] = {"ts": time.time(), "data": data}
        json.dump(self.cache, open(CACHE_FILE, "w", encoding="utf-8"))
        time.sleep(SLEEP)
        return data


def resolve_leagues(cl):
    found = {}
    for country, pattern in TARGETS:
        try:
            res = cl.get(f"/leagues/search/{country}") or {}
        except Exception as e:
            found[country] = {"error": str(e)[:120]}
            continue
        for lg in res.get("data", []):
            cname = ((lg.get("country") or {}).get("name") or "").lower()
            if country.lower() in cname and re.search(pattern, lg.get("name", ""), re.I):
                found[country] = {"id": lg["id"], "name": lg["name"]}
                break
        if country not in found:
            found[country] = {"error": "league not found in search results"}
    return found


def corners_from_statistics(fx, stats_rows):
    """Pull per-team corner counts from a verified statistics response."""
    home_id, away_id = fx.get("localteam_id"), fx.get("visitorteam_id")
    out, ident = {}, None
    for row in stats_rows or []:
        tname = ((row.get("type") or {}).get("name") or "")
        if "corner" not in tname.lower():
            continue
        ident = ident or tname
        try:
            val = float(row.get("value"))
        except (TypeError, ValueError):
            continue
        if row.get("team_id") == home_id:
            out["home"] = val
        elif row.get("team_id") == away_id:
            out["away"] = val
    return out, ident


def run(token, mock=None):
    if mock:
        cl = MockClient(mock)
    else:
        cl = Client(token)
    rec = {"generated": now_iso(), "status": "active" if (token or mock) else "dormant",
           "usage": {"requests_this_run": 0, "cache_hits": 0, "cap": MAX_CALLS},
           "leagues": {}, "fixtures": [], "stat_identifier": None,
           "note": "Sportmonks records stay separate from the football-data.co.uk dataset; "
                   "predictions are not generated from provider data until its corner "
                   "statistic is verified for the competition."}
    if not token and not mock:
        rec["note"] = ("Dormant: no SPORTMONKS_API_TOKEN secret is set. Corner Kick AI and "
                       "the whole site run normally without it. When a free token is saved, "
                       "this adapter fetches Danish Superliga and Scottish Premiership data "
                       "within the free plan's limits.")
        json.dump(rec, open(OUT_FILE, "w", encoding="utf-8"))
        print("sportmonks: dormant (no token); site unaffected")
        return 0
    leagues = resolve_leagues(cl)
    rec["leagues"] = leagues
    today = datetime.now(timezone.utc).date()
    frm = (today - timedelta(days=WINDOW_DAYS - 1)).isoformat()
    to = (today + timedelta(days=1)).isoformat()
    ident_seen = set()
    for country, info in leagues.items():
        if "id" not in info:
            continue
        try:
            res = cl.get(f"/fixtures/between/{frm}/{to}") or {}
        except Exception as e:
            info["error"] = str(e)[:120]
            continue
        rows = [f for f in res.get("data", []) if f.get("league_id") == info["id"]]
        for fx in rows[:6]:
            if fx.get("state_name") not in ("FT", "Finished", "AET", "APE"):
                continue
            try:
                full = cl.get(f"/fixtures/{fx['id']}") or {}
            except Exception as e:
                continue
            stats = (full.get("data") or {}).get("statistics") or []
            corners, ident = corners_from_statistics(fx, stats)
            if ident:
                ident_seen.add(ident)
            if corners.get("home") is None and corners.get("away") is None:
                continue
            rec["fixtures"].append({
                "id": fx["id"], "date": fx.get("starting_at", "")[:10],
                "home": fx.get("name", "").split(" vs ")[0],
                "away": fx.get("name", "").split(" vs ")[-1],
                "corners_home": corners.get("home"), "corners_away": corners.get("away"),
                "league": info["name"], "stat_identifier": ident})
    rec["stat_identifier"] = sorted(ident_seen) or None
    rec["usage"] = {"requests_this_run": cl.calls, "cache_hits": cl.hits, "cap": MAX_CALLS}
    rec["competitions_verified"] = [c for c, i in leagues.items() if "id" in i and
                                    any(f["league"] == i["name"] for f in rec["fixtures"])]
    out = MOCK_FILE if mock else OUT_FILE
    json.dump(rec, open(out, "w", encoding="utf-8"))
    print(f"sportmonks: {rec['usage']['requests_this_run']} requests, {cl.hits} cache hits, "
          f"{len(rec['fixtures'])} fixtures with verified corner stats -> {out}")
    return 0


class MockClient:
    """Self-test client: canned responses in the documented API shape. Never
    written to the real provider record."""
    def __init__(self, mock):
        self.calls = 0
        self.hits = 0
        self.mock = mock

    def get(self, path):
        self.calls += 1
        if path.startswith("/leagues/search/"):
            c = path.split("/")[-1]
            return {"data": [{"id": 501, "name": "Premiership", "country": {"name": c}},
                             {"id": 271, "name": "Superliga", "country": {"name": c}}]}
        if path.startswith("/fixtures/between/"):
            return {"data": [{"id": 9001, "league_id": 501, "state_name": "FT",
                              "starting_at": "2026-12-10 19:45:00",
                              "name": "Celtic vs Rangers",
                              "localteam_id": 1, "visitorteam_id": 2}]}
        if path.startswith("/fixtures/9001"):
            return {"data": {"id": 9001, "statistics": [
                {"team_id": 1, "type": {"name": "Corner Kicks"}, "value": "7"},
                {"team_id": 2, "type": {"name": "Corner Kicks"}, "value": "4"},
                {"team_id": 1, "type": {"name": "Shots Total"}, "value": "15"}]}}
        raise KeyError(path)


if __name__ == "__main__":
    token = os.environ.get("SPORTMONKS_API_TOKEN")
    if os.environ.get("CKAI_SM_MOCK") == "1":
        run(token, mock=True)
    else:
        run(token)
