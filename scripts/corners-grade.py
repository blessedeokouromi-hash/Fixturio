#!/usr/bin/env python3
"""Corner Kick AI grading step: closes the loop on recorded predictions.

Reads data/corner_predictions.json (pre-kickoff records) and
data/store-stats.json (actual match statistics banked by the nightly stats
collector), grades every market of every finished prediction, and writes:
  data/corner_results.json           - graded outcomes
  data/corner_model_performance.json - live accuracy by market, league and
                                       confidence, plus the engine's own
                                       backtest summary and a separate slot
                                       for the Sportmonks provider's results.

Provider performance is tracked separately from Fixturio's own model; the
Sportmonks column stays empty until that integration is switched on.
"""
import json
from datetime import datetime, timezone


def sportmonks_provider_block():
    """Build the provider block from the adapter's own record.

    The dashboard may only show what data/corner_sportmonks.json actually says;
    nothing is claimed connected or verified unless the adapter's real
    authenticated run recorded it.
    """
    try:
        sm = json.load(open("data/corner_sportmonks.json", encoding="utf-8"))
    except Exception:
        sm = None
    if not sm or sm.get("status") != "active":
        return {"status": "not connected yet; tracked separately when active"}
    return {
        "status": "connected (free plan)",
        "connected": True,
        "last_run": sm.get("generated"),
        "fixtures_with_corner_stats": len(sm.get("fixtures") or []),
        "competitions_verified": [
            {"country": v.get("country"), "name": v.get("name"),
             "fixtures_with_corner_stats": v.get("fixtures_with_corner_stats")}
            for v in (sm.get("competitions_verified") or []) if v.get("name")
        ],
        "source": ("Sportmonks API. The provider record is kept separate from the "
                   "football-data.co.uk historical dataset the backtest uses; "
                   "predictions are not generated from provider data until its corner "
                   "statistic is verified for that competition."),
    }


def main():
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        preds = json.load(open("data/corner_predictions.json", encoding="utf-8"))
    except Exception:
        preds = {"records": {}}
    try:
        stats = json.load(open("data/store-stats.json", encoding="utf-8"))
    except Exception:
        stats = {}
    try:
        bt = json.load(open("data/corner-backtest-ckai.json", encoding="utf-8"))
    except Exception:
        bt = {}

    results = []
    try:
        old = json.load(open("data/corner_results.json", encoding="utf-8"))
        results = old.get("results", [])
    except Exception:
        pass
    done = {(r["id"], r["date"]) for r in results}

    graded_now = 0
    for date, plist in preds.get("records", {}).items():
        for p in plist:
            s = stats.get(str(p.get("id")))
            if not s or (p.get("id"), date) in done:
                continue
            ch, ca = s.get("corners_h"), s.get("corners_a")
            if ch is None or ca is None:
                continue
            outcomes = {}
            total = ch + ca
            for key, mkt in p.get("total_markets", {}).items():
                hit = (mkt["pick"] == "over" and total > mkt["line"]) or \
                      (mkt["pick"] == "under" and total < mkt["line"])
                outcomes[key] = {"pick": mkt["pick"], "actual_total": total, "hit": hit}
            for key, mkt in p.get("team_markets", {}).items():
                actual = ch if key.startswith("home") else ca
                hit = (mkt["pick"] == "over" and actual > mkt["line"]) or \
                      (mkt["pick"] == "under" and actual < mkt["line"])
                outcomes[key] = {"pick": mkt["pick"], "actual": actual, "hit": hit}
            results.append({"id": p.get("id"), "date": date, "home": p.get("home"),
                            "away": p.get("away"), "league": p.get("league"),
                            "div": p.get("div"), "confidence": p.get("confidence"),
                            "model_pick": p.get("model_pick"),
                            "expected_total": p.get("expected_total"),
                            "actual_total": total, "outcomes": outcomes,
                            "graded_at": now})
            graded_now += 1
    results = results[-500:]
    json.dump({"generated": now, "results": results},
              open("data/corner_results.json", "w", encoding="utf-8"))

    agg = {}
    for r in results:
        for key, o in r.get("outcomes", {}).items():
            a = agg.setdefault(key, [0, 0])
            a[0] += 1 if o["hit"] else 0
            a[1] += 1
    by_market = {k: {"n": v[1], "hit": round(v[0] / v[1] * 100, 2)}
                 for k, v in sorted(agg.items()) if v[1]}
    agg_l = {}
    agg_c = {}
    for r in results:
        for key, o in r.get("outcomes", {}).items():
            a = agg_l.setdefault(r.get("div") or "?", [0, 0])
            c = agg_c.setdefault(r.get("confidence") or "?", [0, 0])
            for b, hit in ((a, o["hit"]), (c, o["hit"])):
                b[0] += 1 if hit else 0
                b[1] += 1
    by_league = {k: {"n": v[1], "hit": round(v[0] / v[1] * 100, 2)} for k, v in agg_l.items() if v[1]}
    by_conf = {k: {"n": v[1], "hit": round(v[0] / v[1] * 100, 2)} for k, v in agg_c.items() if v[1]}

    out = {"generated": now, "model": "corner-ai-v1", "flag": {"public": True},
           "live": {"graded": len(results), "new_this_run": graded_now,
                    "overall": by_market.get("all", None),
                    "by_market": by_market, "by_league": by_league,
                    "by_confidence": by_conf},
           "backtest": {k: bt.get(k) for k in ("method", "period", "predictions", "lines")} if bt else None,
           "provider": {"sportmonks": sportmonks_provider_block()}}
    json.dump(out, open("data/corner_model_performance.json", "w", encoding="utf-8"))
    print(f"corner-grade: {graded_now} newly graded, {len(results)} results on file")


if __name__ == "__main__":
    main()
