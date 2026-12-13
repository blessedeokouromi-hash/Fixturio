#!/usr/bin/env python3
"""Corner Kick AI build step: records today's corner predictions pre-kickoff.

Reads data/corner_statistics.json (its own data layer) and daily.json, runs the
dedicated corner-ai-v1 engine, and writes two of its own records:
  data/corner_fixtures.json    - every featured fixture with tracking status
  data/corner_predictions.json - predictions recorded BEFORE kickoff (a match
                                 whose kickoff has passed is never recorded
                                 late; nothing is invented when data misses)

Independent of the Universal Prediction Engine: separate scripts, records and
build step; no shared calculation.
"""
import json
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, "scripts")
from corners_engine import LEAGUE_MAP, ALIASES, norm, predict_match  # noqa: E402


def find_team(st, name, div, idx):
    nn = norm(name)
    if f"{nn}|{div}" in st["teams"]:
        return nn
    al = ALIASES.get(nn)
    if al and f"{al}|{div}" in st["teams"]:
        return al
    for a, b in ALIASES.items():
        if b == nn and f"{a}|{div}" in st["teams"]:
            return a
    for key in st["teams"]:
        d, n = key.split("|", 1)
        if d == div and len(n) >= 6 and (n in nn or nn in n):
            return n
    return None


def main():
    st = json.load(open("data/corner_statistics.json", encoding="utf-8"))
    daily = json.load(open("daily.json", encoding="utf-8"))
    now = datetime.now(timezone.utc)
    today = daily.get("date") or now.strftime("%Y-%m-%d")
    # CORNER_WIDE=1: predict every pre-kickoff match in the 21 covered leagues,
    # not just the featured slate. The full day's fixture list is already in
    # data/d0.json (fetched once by the daily build), so this costs no extra
    # API calls. Missing data stays honest: teams outside the corner history
    # are skipped and counted, never invented.
    wide = os.environ.get("CORNER_WIDE") == "1"
    pool = None
    if wide:
        try:
            d0 = json.load(open("data/d0.json", encoding="utf-8"))
            if d0.get("date") == today:
                pool = []
                for f in d0.get("response", []):
                    fx = f.get("fixture") or {}
                    tm = f.get("teams") or {}
                    lg = f.get("league") or {}
                    if not tm.get("home") or not tm.get("away"):
                        continue
                    pool.append({"id": fx.get("id"), "home": (tm.get("home") or {}).get("name"),
                                 "away": (tm.get("away") or {}).get("name"),
                                 "league": lg.get("name"), "country": lg.get("country"),
                                 "kickoff": fx.get("date")})
                print(f"corner-ai: wide pool {len(pool)} fixtures for {today} from d0.json")
        except Exception as e:
            print("corner-ai: wide pool unavailable, using featured slate: " + str(e))
            pool = None
    if not pool:
        pool = daily.get("matches", [])
    preds = []
    fixtures = []
    for m in pool:
        cty = (m.get("country") or "").strip().lower()
        lgn = norm(m.get("league") or "")
        div = LEAGUE_MAP.get((cty, lgn))
        if not div:
            for (c, l), d in LEAGUE_MAP.items():
                if c == cty and l in lgn:
                    div = d
                    break
        entry = {"id": m.get("id"), "home": m.get("home"), "away": m.get("away"),
                 "league": m.get("league"), "country": m.get("country"),
                 "kickoff": m.get("kickoff"), "tracked": False}
        if not div:
            if not wide:  # wide mode: skip the hundreds of uncovered leagues, keep the record lean
                entry["reason"] = "league not covered by the corner history"
                fixtures.append(entry)
            continue
        hn = find_team(st, m.get("home"), div, st)
        an = find_team(st, m.get("away"), div, st)
        if not hn or not an or hn == an:
            entry["reason"] = "team not in the corner history"
            fixtures.append(entry)
            continue
        ko = None
        try:
            ko = datetime.fromisoformat(m["kickoff"])
        except Exception:
            pass
        if ko and ko <= now:
            entry["reason"] = "kickoff already passed; predictions are recorded pre-kickoff only"
            fixtures.append(entry)
            continue
        p = predict_match(div, hn, an, st)
        if not p:
            entry["reason"] = "insufficient corner history"
            fixtures.append(entry)
            continue
        entry["tracked"] = True
        p2 = {"id": m.get("id"), "home": m.get("home"), "away": m.get("away"),
              "league": m.get("league"), "div": div, "kickoff": m.get("kickoff"),
              "recorded_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"), **p}
        preds.append(p2)
        fixtures.append(entry)

    if os.environ.get("CORNER_DRYRUN") == "1":
        print(f"corner-ai dry run: {len(preds)} predictions for {today}, "
              f"{sum(1 for f in fixtures if f['tracked'])} tracked")
        for x in preds[:3]:
            print("  sample:", x.get("home"), "v", x.get("away"), "|", x.get("model_pick"),
                  "| conf", x.get("confidence"))
        return

    fx = {"generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "date": today,
          "count": len(fixtures), "tracked": sum(1 for f in fixtures if f["tracked"]),
          "fixtures": fixtures}
    json.dump(fx, open("data/corner_fixtures.json", "w", encoding="utf-8"))

    try:
        old = json.load(open("data/corner_predictions.json", encoding="utf-8"))
    except Exception:
        old = {"records": {}}
    recs = old.get("records", {})
    recs[today] = preds
    keep = sorted(recs)[-14:]
    out = {"generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "model": "corner-ai-v1",
           "records": {k: recs[k] for k in keep}}
    json.dump(out, open("data/corner_predictions.json", "w", encoding="utf-8"))
    print(f"corner-ai: {fx['tracked']}/{fx['count']} fixtures tracked, "
          f"{len(preds)} predictions recorded for {today}")


if __name__ == "__main__":
    main()
