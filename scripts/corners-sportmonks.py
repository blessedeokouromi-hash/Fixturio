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
- fixture requests ask for "statistics.type" (and participants) so the response
  carries the real statistics and their names;
- side attribution uses participant_id + location (the row's own location first,
  the fixture participants mapping second); a side the response cannot prove is
  never guessed, the fixture is skipped with the reason recorded;
- the corner statistic type is resolved from the response itself (type.code ==
  "corners", type.group == "corners", or the type name contains "corner"); no
  hardcoded type id is trusted;
- full-match rows only: any statistics row whose section is a half is skipped;
- nothing is stored, and no competition is reported verified, from anything but
  a real authenticated API response (self-tests use canned mock data and write
  only to the mock-test file);
- its records stay in data/corner_sportmonks*.json and are never merged into
  the football-data.co.uk dataset or any other engine's records.

Self-test: CKAI_SM_TEST=1 runs the parse unit tests plus the full pipeline
against a realistic canned v3 response (documented structure: participants
with location, statistics rows with participant_id, nested data.value.value,
type objects with id/name/code/group), and asserts home/away extraction,
missing statistics, missing participants and unsupported-league handling.
"""
import json
import os
import re
import time
import urllib.request
from datetime import datetime, timedelta, timezone

# Free-plan note: /leagues/search returns no rows on the free plan; the
# resolver falls back to the plain /leagues list and confirms the country
# via /countries/{id}.
BASE = "https://api.sportmonks.com/v3/football"
CORE = "https://api.sportmonks.com/v3/core"  # countries live outside the football section
CACHE_FILE = "data/corner-sportmonks-cache.json"
OUT_FILE = "data/corner_sportmonks.json"
MOCK_FILE = "data/corner-sportmonks-mocktest.json"
CACHE_TTL = 6 * 3600
MAX_CALLS = 20
SLEEP = 1.2
MAX_FIXTURES_PER_RUN = 6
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

    def get(self, path, base=None):
        entry = self.cache.get(path)
        if entry and time.time() - entry["ts"] < CACHE_TTL:
            self.hits += 1
            return entry["data"]
        if self.calls >= MAX_CALLS:
            raise RuntimeError("per-run request cap reached")
        req = urllib.request.Request((base or BASE) + path, headers={"Authorization": self.token})
        with urllib.request.urlopen(req, timeout=30) as r:
            data = json.loads(r.read().decode())
        self.calls += 1
        self.cache[path] = {"ts": time.time(), "data": data}
        json.dump(self.cache, open(CACHE_FILE, "w", encoding="utf-8"))
        time.sleep(SLEEP)
        return data


def is_corner_type(t):
    name = (t.get("name") or "").lower()
    code = (t.get("code") or "").lower()
    group = (t.get("group") or "").lower()
    return code == "corners" or group == "corners" or "corner" in name


def parse_value(row):
    d = row.get("data")
    if isinstance(d, dict):
        v = d.get("value")
        if isinstance(v, dict):
            v = v.get("value")
        if isinstance(v, (int, float)):
            return float(v)
    elif isinstance(d, (int, float)):
        return float(d)
    if isinstance(row.get("value"), (int, float)):
        return float(row["value"])
    return None


def participants_map(fixture):
    out = {}
    for p in fixture.get("participants") or []:
        loc = p.get("location")
        if loc in ("home", "away") and isinstance(p.get("id"), int):
            out[p["id"]] = loc
    return out


def side_name(fixture, pmap, loc):
    for p in fixture.get("participants") or []:
        if p.get("location") == loc:
            return p.get("name")
    # documented fallback: fixture name is "Home vs Away"
    parts = (fixture.get("name") or "").split(" vs ")
    if len(parts) == 2:
        return parts[0] if loc == "home" else parts[1]
    return None


def is_finished(fx):
    # The free plan leaves state_name null on fixture rows; state_id 5 is FT.
    sn = fx.get("state_name")
    if sn:
        return sn in ("FT", "Finished", "AET", "APE")
    return fx.get("state_id") == 5


def corners_from_statistics(fixture, stats_rows):
    """Extract per-team full-match corner counts from a statistics response.

    Returns (corners dict, resolved type info or None, issues list).
    """
    pmap = participants_map(fixture)
    corners, resolved, issues = {}, None, []
    for row in stats_rows or []:
        t = row.get("type") or {}
        if not is_corner_type(t):
            continue
        section = row.get("section")
        if section and section.lower() != "all":
            issues.append(f"skipped corner row in section '{section}' "
                          f"(participant_id={row.get('participant_id')})")
            continue
        resolved = {"id": t.get("id"), "name": t.get("name"),
                    "code": t.get("code"), "group": t.get("group")}
        val = parse_value(row)
        if val is None:
            issues.append(f"corner row without a readable value "
                          f"(participant_id={row.get('participant_id')})")
            continue
        loc = row.get("location")
        if loc not in ("home", "away"):
            loc = pmap.get(row.get("participant_id"))
        if loc not in ("home", "away"):
            issues.append(f"corner row with unresolvable side "
                          f"(participant_id={row.get('participant_id')}, "
                          f"team_id={row.get('team_id')}), not guessed")
            continue
        corners[loc] = val
    return corners, resolved, issues


def _country_name(cl, cid, cache):
    if cid in cache:
        return cache[cid]
    try:
        res = cl.get(f"/countries/{cid}", base=CORE) or {}
    except Exception:
        res = {}
    name = ((res.get("data") or {}).get("name") or "")
    cache[cid] = name
    return name


def _pick(rows, country, pattern):
    match, candidates = None, []
    for lg in rows or []:
        nm = lg.get("name", "")
        if not re.search(pattern, nm, re.I):
            continue
        if re.search(r"play", nm, re.I):  # play-off cups are separate competitions
            continue
        candidates.append({"id": lg.get("id"), "name": nm})
        if match is None:
            match = {"id": lg["id"], "name": nm}
    return match, candidates


def resolve_leagues(cl):
    found = {}
    for country, pattern in TARGETS:
        match, candidates = None, []
        # 1) direct search (answered on paid plans)
        try:
            res = cl.get(f"/leagues/search/{country}?include=country") or {}
        except Exception as e:
            res = {}
            found.setdefault(country, {"error": str(e)[:160]})
        match, candidates = _pick(res.get("data", []), country, pattern)
        # 2) free-plan fallback: the search endpoint returns no rows there, so
        #    scan the plain leagues list and confirm the country by its id
        if not match:
            try:
                lst = cl.get("/leagues?per_page=100") or {}
            except Exception as e:
                lst = {}
            ccache = {}
            for lg in lst.get("data") or []:
                nm = lg.get("name", "")
                if not re.search(pattern, nm, re.I) or re.search(r"play", nm, re.I):
                    continue
                cname = _country_name(cl, lg.get("country_id"), ccache)
                if country.lower() in cname.lower():
                    candidates.append({"id": lg.get("id"), "name": nm})
                    if match is None:
                        match = {"id": lg["id"], "name": nm, "via": "leagues-list"}
        if match:
            match["candidates"] = candidates
            found[country] = match
        else:
            found[country] = {"error": f"no league matched country '{country}' "
                                       f"and pattern '{pattern}' in the search or "
                                       f"leagues-list response"}
    return found


def collect(cl, rec):
    leagues = resolve_leagues(cl)
    rec["leagues"] = leagues
    today = datetime.now(timezone.utc).date()
    frm = (today - timedelta(days=WINDOW_DAYS - 1)).isoformat()
    to = (today + timedelta(days=1)).isoformat()
    supported_ids = {i["id"] for i in leagues.values() if isinstance(i.get("id"), int)}
    ident_seen, skipped, fetched = [], [], 0
    try:
        res = cl.get(f"/fixtures/between/{frm}/{to}?include=participants&per_page=100") or {}
    except Exception as e:
        rec["issues"] = [f"fixtures/between request failed: {str(e)[:160]}"]
        return
    for fx in res.get("data", []):
        if fx.get("league_id") not in supported_ids:
            skipped.append({"id": fx.get("id"), "reason": "league outside the free-plan targets"})
            continue
        if not is_finished(fx):
            seen = fx.get("state_name") or fx.get("state_id") or "unknown"
            skipped.append({"id": fx.get("id"), "reason": f"state {seen}, not finished"})
            continue
        if fetched >= MAX_FIXTURES_PER_RUN:
            skipped.append({"id": fx.get("id"), "reason": "per-run fixture cap"})
            continue
        fetched += 1
        try:
            full = (cl.get(f"/fixtures/{fx['id']}?include=statistics.type;participants") or {}).get("data") or {}
        except Exception as e:
            skipped.append({"id": fx.get("id"), "reason": f"fixture request failed: {str(e)[:120]}"})
            continue
        pmap = participants_map(full) or participants_map(fx)
        stats = full.get("statistics") or full.get("statistics:detailed") or []
        corners, resolved, issues = corners_from_statistics(full, stats)
        if resolved:
            ident_seen.append(resolved)
        if "home" not in corners or "away" not in corners:
            why = "no corner statistic in the response" if not corners else \
                  f"only {sorted(corners)} side(s) resolvable"
            skipped.append({"id": fx.get("id"), "reason": why, "issues": issues})
            continue
        rec["fixtures"].append({
            "id": fx["id"], "date": (fx.get("starting_at") or "")[:10],
            "home": side_name(full, pmap, "home") or side_name(fx, participants_map(fx), "home"),
            "away": side_name(full, pmap, "away") or side_name(fx, participants_map(fx), "away"),
            "corners_home": corners["home"], "corners_away": corners["away"],
            "league_id": fx.get("league_id"), "stat_type": resolved})
    rec["stat_types_resolved"] = ident_seen or None
    rec["skipped_fixtures"] = skipped or None


def write_record(rec, out, status_note=None):
    if status_note:
        rec["note"] = status_note
    rec.setdefault("competitions_verified", [])  # filled only from real authenticated runs
    rec["note_provider_separation"] = ("Sportmonks records stay separate from the football-data.co.uk "
                                       "dataset; predictions are not generated from provider data until "
                                       "its corner statistic is verified from real responses for the competition.")
    json.dump(rec, open(out, "w", encoding="utf-8"), indent=1)


def run(token=None, mock=False):
    if mock:
        cl = MockClient()
        status = "self-test"
    elif token:
        cl = Client(token)
        status = "active"
    else:
        rec = {"generated": now_iso(), "status": "dormant", "leagues": {}, "fixtures": [],
               "usage": {"requests_this_run": 0, "cache_hits": 0, "cap": MAX_CALLS}}
        write_record(rec, OUT_FILE, status_note=(
            "Dormant: no SPORTMONKS_API_TOKEN secret is set. Corner Kick AI and the whole site run "
            "normally without it. When a free token is saved, this adapter fetches Danish Superliga "
            "and Scottish Premiership data within the free plan's limits; no competition is treated "
            "as verified until a real authenticated response confirms its corner statistic."))
        print("sportmonks: dormant (no token); site unaffected")
        return 0
    rec = {"generated": now_iso(), "status": status,
           "usage": {"requests_this_run": 0, "cache_hits": 0, "cap": MAX_CALLS},
           "leagues": {}, "fixtures": []}
    collect(cl, rec)
    rec["usage"].update({"requests_this_run": cl.calls, "cache_hits": cl.hits})
    if not mock:
        verified = []
        for country, lg in rec["leagues"].items():
            if not isinstance(lg.get("id"), int):
                continue
            n = sum(1 for f in rec["fixtures"] if f.get("league_id") == lg["id"]
                    and (f.get("stat_type") or {}).get("code") == "corners")
            if n:
                verified.append({"country": country, "league_id": lg["id"],
                                 "name": lg["name"], "fixtures_with_corner_stats": n})
        rec["competitions_verified"] = verified
    out = MOCK_FILE if mock else OUT_FILE
    write_record(rec, out)
    print(f"sportmonks [{status}]: {cl.calls} requests, {cl.hits} cache hits, "
          f"{len(rec['fixtures'])} fixtures stored, {len(rec.get('skipped_fixtures') or [])} skipped "
          f"-> {out}")
    return 0


# ---------------------------------------------------------------- self-test --
class MockClient:
    """Canned responses in the documented Sportmonks v3 shape. Used ONLY by
    CKAI_SM_TEST=1; its data never reaches the real provider record."""
    FIXTURES = {"data": [
        {"id": 9001, "league_id": 501, "name": "Celtic vs Rangers",
         "starting_at": "2026-12-10 19:45:00", "state_id": 5, "state_name": "FT",
         "participants": [{"id": 1, "name": "Celtic", "location": "home"},
                          {"id": 2, "name": "Rangers", "location": "away"}]},
        {"id": 9002, "league_id": 501, "name": "Hearts vs Hibernian",
         "starting_at": "2026-12-10 15:00:00", "state_id": 5, "state_name": "FT",
         "participants": [{"id": 3, "name": "Hearts", "location": "home"},
                          {"id": 4, "name": "Hibernian", "location": "away"}]},
        {"id": 9003, "league_id": 999, "name": "Arsenal vs Chelsea",
         "starting_at": "2026-12-10 17:30:00", "state_id": 5, "state_name": "FT",
         "participants": [{"id": 9, "name": "Arsenal", "location": "home"},
                          {"id": 10, "name": "Chelsea", "location": "away"}]},
        {"id": 9004, "league_id": 501, "name": "Aberdeen vs Dundee United",
         "starting_at": "2026-12-12 15:00:00", "state_id": 1, "state_name": "NS",
         "participants": [{"id": 5, "name": "Aberdeen", "location": "home"},
                          {"id": 6, "name": "Dundee United", "location": "away"}]},
    ]}
    FIX_9001 = {"data": {"id": 9001, "name": "Celtic vs Rangers",
        "participants": [{"id": 1, "name": "Celtic", "location": "home"},
                         {"id": 2, "name": "Rangers", "location": "away"}],
        "statistics": [
            {"id": 1, "fixture_id": 9001, "type_id": 86, "participant_id": 1, "location": "home",
             "section": "all", "data": {"value": {"key": None, "label": None, "value": 7}},
             "type": {"id": 86, "name": "Corner Kicks", "code": "corners", "group": "corners"}},
            {"id": 2, "fixture_id": 9001, "type_id": 86, "participant_id": 2, "location": "away",
             "section": "all", "data": {"value": {"key": None, "label": None, "value": 4}},
             "type": {"id": 86, "name": "Corner Kicks", "code": "corners", "group": "corners"}},
            {"id": 3, "fixture_id": 9001, "type_id": 258, "participant_id": 1, "location": "home",
             "section": "all", "data": {"value": {"value": 15}},
             "type": {"id": 258, "name": "Shots Total", "code": "shots", "group": "shots"}}]}}
    # no corner rows at all; also exercises participant_id-only mapping and a
    # first-half corner row that must be skipped
    FIX_9002 = {"data": {"id": 9002, "name": "Hearts vs Hibernian",
        "participants": [{"id": 3, "name": "Hearts", "location": "home"},
                         {"id": 4, "name": "Hibernian", "location": "away"}],
        "statistics": [
            {"id": 4, "fixture_id": 9002, "type_id": 258, "participant_id": 3,
             "data": {"value": {"value": 10}},
             "type": {"id": 258, "name": "Shots Total", "code": "shots", "group": "shots"}},
            {"id": 5, "fixture_id": 9002, "type_id": 86, "participant_id": 4, "section": "1ST_HALF",
             "data": {"value": {"value": 2}},
             "type": {"id": 86, "name": "Corner Kicks", "code": "corners", "group": "corners"}}]}}

    def __init__(self):
        self.calls = 0
        self.hits = 0

    def get(self, path, base=None):
        self.calls += 1
        if path.startswith("/leagues/search/Scotland"):
            return {"data": [
                {"id": 501, "name": "Premiership", "country_id": 1089,
                 "country": {"id": 1089, "name": "Scotland"}},
                {"id": 502, "name": "Championship", "country_id": 1089,
                 "country": {"id": 1089, "name": "Scotland"}}]}
        if path.startswith("/leagues/search/Denmark"):
            return {"data": [{"id": 271, "name": "Superliga", "country_id": 320,
                              "country": {"id": 320, "name": "Denmark"}}]}
        if path.startswith("/fixtures/between/"):
            return json.loads(json.dumps(self.FIXTURES))
        if path.startswith("/fixtures/9001"):
            return json.loads(json.dumps(self.FIX_9001))
        if path.startswith("/fixtures/9002"):
            return json.loads(json.dumps(self.FIX_9002))
        raise KeyError(path)


def test_parse():
    fx = {"id": 9100, "name": "Alpha vs Beta",
          "participants": [{"id": 77, "name": "Alpha", "location": "home"},
                           {"id": 78, "name": "Beta", "location": "away"}]}
    ck = {"id": 86, "name": "Corner Kicks", "code": "corners", "group": "corners"}
    # home row: own location + nested data.value.value
    c, r, i = corners_from_statistics(fx, [
        {"type_id": 86, "participant_id": 77, "team_id": 77, "location": "home",
         "section": "all", "data": {"value": {"value": 7}}, "type": ck}])
    assert c == {"home": 7.0} and not i, (c, i)
    # away row: no row location, resolved via participant_id -> participants
    c, r, i = corners_from_statistics(fx, [
        {"type_id": 86, "participant_id": 78, "team_id": 78, "section": "all",
         "data": {"value": 4}, "type": ck}])
    assert c == {"away": 4.0} and not i, (c, i)
    # unresolvable side: no location, participant_id not in participants -> skipped, not guessed
    c, r, i = corners_from_statistics({"id": 9101}, [
        {"type_id": 86, "participant_id": 999, "team_id": 999, "section": "all",
         "data": {"value": 5}, "type": ck}])
    assert c == {} and r and i and "unresolvable side" in i[0], (c, r, i)
    # unreadable value
    c, r, i = corners_from_statistics(fx, [
        {"type_id": 86, "participant_id": 77, "location": "home", "section": "all",
         "data": {"value": None}, "type": ck}])
    assert c == {} and "readable value" in i[0], (c, i)
    # first-half row skipped; non-corner type ignored
    c, r, i = corners_from_statistics(fx, [
        {"type_id": 86, "participant_id": 77, "location": "home", "section": "1ST_HALF",
         "data": {"value": 3}, "type": ck},
        {"type_id": 258, "participant_id": 77, "location": "home", "section": "all",
         "data": {"value": 12}, "type": {"id": 258, "name": "Shots Total",
                                         "code": "shots", "group": "shots"}}])
    assert c == {} and any("section '1ST_HALF'" in x for x in i), (c, i)


class SearchDeadClient:
    """Free-plan shape: /leagues/search returns no rows; /leagues list works."""

    def __init__(self):
        self.calls = []

    def get(self, path, base=None):
        self.calls.append(path)
        if path.startswith("/leagues/search/"):
            return {"data": []}
        if path.startswith("/leagues?"):
            return {"data": [
                {"id": 501, "name": "Premiership", "country_id": 1161},
                {"id": 513, "name": "Premiership Play-Offs", "country_id": 1161},
                {"id": 271, "name": "Superliga", "country_id": 320},
                {"id": 1659, "name": "Superliga Play-offs", "country_id": 320},
                {"id": 8, "name": "Bundesliga", "country_id": 4}]}
        if path.startswith("/countries/1161"):
            return {"data": {"id": 1161, "name": "Scotland"}}
        if path.startswith("/countries/320"):
            return {"data": {"id": 320, "name": "Denmark"}}
        if path.startswith("/countries/"):
            return {"data": {"id": 4, "name": "Germany"}}
        return {"data": []}


def test_resolve_fallback():
    cl = SearchDeadClient()
    found = resolve_leagues(cl)
    assert found["Scotland"]["id"] == 501, found
    assert found["Scotland"]["via"] == "leagues-list", found
    assert found["Denmark"]["id"] == 271, found
    # play-off competitions and other countries must not be picked
    assert all(c["id"] in (501, 271) for c in
               found["Scotland"]["candidates"] + found["Denmark"]["candidates"]), found
    assert not any("/countries/4" in c for c in cl.calls), cl.calls


def test_pipeline():
    cl = MockClient()
    rec = {"generated": now_iso(), "status": "self-test",
           "usage": {"requests_this_run": 0, "cache_hits": 0, "cap": MAX_CALLS},
           "leagues": {}, "fixtures": []}
    collect(cl, rec)
    assert rec["leagues"]["Scotland"]["id"] == 501, rec["leagues"]
    assert rec["leagues"]["Denmark"]["id"] == 271, rec["leagues"]
    ids = [f["id"] for f in rec["fixtures"]]
    assert ids == [9001], ids  # 9002 no corner stats, 9003 unsupported league, 9004 not finished
    f = rec["fixtures"][0]
    assert f["home"] == "Celtic" and f["away"] == "Rangers", f
    assert f["corners_home"] == 7.0 and f["corners_away"] == 4.0, f
    assert f["stat_type"]["id"] == 86 and f["stat_type"]["code"] == "corners", f
    skip = {s["id"]: s for s in rec["skipped_fixtures"]}
    assert 9002 in skip and "no corner statistic" in skip[9002]["reason"], skip
    assert 9003 in skip and "outside the free-plan targets" in skip[9003]["reason"], skip
    assert 9004 in skip and "not finished" in skip[9004]["reason"], skip
    assert not rec.get("competitions_verified", []), rec.get("competitions_verified")


if __name__ == "__main__":
    token = os.environ.get("SPORTMONKS_API_TOKEN")
    if os.environ.get("CKAI_SM_TEST") == "1":
        test_parse()
        print("parse unit tests: PASS (home nested value, away via participant_id, "
              "unresolvable side, unreadable value, half-row skip, non-corner ignore)")
        run(token, mock=True)
        import json as _j
        m = _j.load(open(MOCK_FILE, encoding="utf-8"))
        test_pipeline()
        test_resolve_fallback()
        print("pipeline integration test: PASS (league resolution, home/away extraction, "
              "missing statistics, unsupported league, unfinished fixture, "
              "free-plan leagues-list fallback)")
        _j.dump({"tests": ["parse unit tests PASS", "pipeline integration test PASS"],
                 "record": m}, open(MOCK_FILE, "w", encoding="utf-8"), indent=1)
    else:
        run(token)
