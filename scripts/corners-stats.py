#!/usr/bin/env python3
"""Corner Kick AI data layer: builds data/corner_statistics.json.

Reads data/corners-history.json (free football-data.co.uk corner history) and
produces the independent statistics record Corner Kick AI's engine uses:
league baselines (mean, dispersion, home share) and per-team corner form
(full-history home/away for+against rates plus recent last-5/last-10 form).

This file belongs to the Corner Kick AI stack only. It does not touch any
Universal Prediction Engine record.
"""
import json
from collections import defaultdict, deque
from datetime import datetime, timezone


def parse_date(s):
    d, m, y = s.split("/")
    y = int(y)
    if y < 100:
        y += 2000
    return datetime(y, int(m), int(d))


def main():
    hist = json.load(open("data/corners-history.json", encoding="utf-8"))
    matches = hist.get("matches", [])
    rows = []
    for div, season, date, home, away, hc, ac in matches:
        try:
            rows.append((parse_date(date), div, home, away, hc, ac))
        except Exception:
            continue
    rows.sort(key=lambda r: r[0])

    lg_rows = defaultdict(list)
    team_hist = defaultdict(lambda: {"hn": 0, "hf": 0, "ha": 0, "an": 0, "af": 0, "aa": 0})
    for t in hist.get("leagues", {}).values():
        for name, v in t.get("teams", {}).items():
            team_hist[name] = dict(v)

    for _, div, home, away, hc, ac in rows:
        lg_rows[div].append((hc + ac, hc))

    leagues = {}
    for div, lst in lg_rows.items():
        n = len(lst)
        tot = sum(t for t, _ in lst)
        hcf = sum(h for _, h in lst)
        mean = tot / n
        var = sum((t - mean) ** 2 for t, _ in lst) / max(n - 1, 1)
        var = max(var, mean + 0.3)
        r = max(1.5, min(mean * mean / (var - mean), 20.0))
        leagues[div] = {
            "name": hist["leagues"].get(div, {}).get("name", div),
            "n": n,
            "total_avg": round(mean, 3),
            "home_share": round(hcf / max(tot, 1), 4),
            "r": round(r, 3),
        }

    # recent form from the match log (last 10 per team, chronological)
    deq = defaultdict(lambda: deque(maxlen=10))
    for _, div, home, away, hc, ac in rows:
        deq[(div, home)].append((hc, ac))
        deq[(div, away)].append((ac, hc))

    teams = {}
    names = {}
    for (div, name), dq in deq.items():
        n_recent = len(dq)
        f5 = [x[0] for x in list(dq)[-5:]]
        a5 = [x[1] for x in list(dq)[-5:]]
        f10 = [x[0] for x in dq]
        a10 = [x[1] for x in dq]
        rec = {
            "n": n_recent,
            "for_rate": round(sum(f10) / n_recent, 3),
            "against_rate": round(sum(a10) / n_recent, 3),
            "for_rate5": round(sum(f5) / len(f5), 3),
            "against_rate5": round(sum(a5) / len(a5), 3),
        }
        h = team_hist.get(name)
        key = (name.lower(), div)
        teams[key] = {
            "name": name,
            "div": div,
            "history": h or {},
            "recent": rec,
        }
        names[(name.lower(), div)] = name

    out = {
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "football-data.co.uk corner history (free CSVs), via corners-history.py",
        "leagues": leagues,
        "teams": {f"{n}|{d}": v for (n, d), v in teams.items()},
    }
    json.dump(out, open("data/corner_statistics.json", "w", encoding="utf-8"))
    print(f"corner_statistics: {len(out['teams'])} teams, {len(leagues)} leagues")


if __name__ == "__main__":
    main()
