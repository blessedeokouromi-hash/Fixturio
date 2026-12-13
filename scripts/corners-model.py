#!/usr/bin/env python3
"""Corner-market model: expanding-window backtest over free football-data.co.uk CSVs.

Model (v1): expected total corners for a fixture = blend of the home side's
corners-for at home with the away side's corners-conceded away (and mirrored),
each rate shrunk toward the league mean (K=8 pseudo-matches), distribution fit
per league as a negative binomial with method-of-moments dispersion. Every
prediction uses only matches strictly BEFORE the fixture (no leakage).

Writes data/corners-backtest.json so the site can quote honest accuracy with
sample size and period. Free static CSVs, no API key, no request cap.
"""
import csv
import io
import json
import math
import urllib.request
import collections
from datetime import datetime, timezone

BASE = "https://www.football-data.co.uk/mmz4281/{s}/{d}.csv"
DIVS = ["E0", "E1", "E2", "E3", "SP1", "SP2", "D1", "D2", "I1", "I2", "F1", "F2",
        "N1", "B1", "P1", "T1", "G1", "SC0", "SC1", "SC2", "SC3"]
SEASONS = ["2122", "2223", "2324", "2425", "2526"]
BACKTEST = ["2324", "2425", "2526"]
LINES = [7.5, 8.5, 9.5, 10.5]
EDGES = [0.03, 0.06, 0.10]
K = 8.0  # shrinkage pseudo-matches
MIN_PRIOR = 60  # league games needed before a league is predictable


def parse_date(s):
    p = (s or "").strip().split("/")
    if len(p) == 3:
        d, m, y = p
        if len(y) == 2:
            y = "20" + y
        try:
            return f"{y}-{int(m):02d}-{int(d):02d}"
        except ValueError:
            return None
    return None


def clean(n):
    n = (n or "").strip()
    while n.endswith("*"):
        n = n[:-1].strip()
    return n


def load_matches():
    out = []
    for season in SEASONS:
        for div in DIVS:
            try:
                req = urllib.request.Request(BASE.format(s=season, d=div),
                                             headers={"User-Agent": "Mozilla/5.0 (Fixturio corners model)"})
                txt = urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "replace")
            except Exception:
                continue
            for r in csv.DictReader(io.StringIO(txt)):
                try:
                    hc, ac = int(r["HC"]), int(r["AC"])
                    if not (0 <= hc <= 25 and 0 <= ac <= 25):
                        continue
                    h, a = clean(r["HomeTeam"]), clean(r["AwayTeam"])
                    if not h or not a:
                        continue
                except (KeyError, ValueError):
                    continue
                out.append((season, parse_date(r.get("Date", "")) or "", div, h, a, hc, ac))
    out.sort(key=lambda m: (m[0], m[1]))
    return out


lg = collections.defaultdict(lambda: collections.defaultdict(float))
cnt = collections.defaultdict(int)
ts = collections.defaultdict(lambda: collections.defaultdict(lambda: collections.defaultdict(int)))


def upd(m):
    season, dt, div, h, a, hc, ac = m
    L = lg[div]
    L['hsum'] += hc; L['asum'] += ac; L['tsum'] += hc + ac; L['tsum2'] += (hc + ac) ** 2
    cnt[div] += 1
    for side, team, cf, ca in (("h", h, hc, ac), ("a", a, ac, hc)):
        t = ts[div][team]
        t[side + 'n'] += 1; t[side + 'f'] += cf; t[side + 'a'] += ca


def rates(div, h, a):
    L = lg[div]; n = cnt[div]
    hmean = L['hsum'] / n if n else 4.8
    amean = L['asum'] / n if n else 4.7
    tm = L['tsum'] / n if n else 9.5
    tv = L['tsum2'] / n - tm * tm if n else 9.0
    th, ta = ts[div][h], ts[div][a]

    def shr(s, c, mn):
        return (s + K * mn) / (c + K) if c + K else mn
    la = (shr(th['hf'], th['hn'], hmean) + shr(ta['aa'], ta['an'], hmean)) / 2
    lb = (shr(ta['af'], ta['an'], amean) + shr(th['ha'], th['hn'], amean)) / 2
    lam = max(3.0, min(la + lb, 25.0))
    var = max(tv, tm * 0.5)
    rr = max(tm * tm / max(var - tm, 0.3), 1.5)
    return lam, rr


def nb_ge(lam, r, k):
    p = r / (r + lam)
    q = 1 - p
    tot = 0.0
    for i in range(k, 60):
        tot += math.exp(math.lgamma(i + r) - math.lgamma(r) - math.lgamma(i + 1)
                        + r * math.log(p) + i * math.log(q))
    return min(max(tot, 1e-6), 1 - 1e-6)


def main():
    matches = load_matches()
    res = collections.defaultdict(lambda: [0, 0])
    cal = collections.defaultdict(lambda: [0, 0])
    n_pred = 0
    for m in matches:
        season, dt, div, h, a, hc, ac = m
        if season in BACKTEST and dt and cnt[div] >= MIN_PRIOR:
            lam, rr = rates(div, h, a)
            for line in LINES:
                p_over = nb_ge(lam, rr, math.ceil(line))
                pick_over = p_over >= 0.5
                actual_over = (hc + ac) > line
                if pick_over == actual_over:
                    res[(line, 'all')][0] += 1
                res[(line, 'all')][1] += 1
                e = abs(p_over - 0.5)
                for thr in EDGES:
                    key = (line, thr)
                    if e >= thr:
                        if pick_over == actual_over:
                            res[key][0] += 1
                        res[key][1] += 1
                b = min(int(p_over * 10), 9)
                if pick_over == actual_over:
                    cal[(line, b)][0] += 1
                cal[(line, b)][1] += 1
            n_pred += 1
        upd(m)
    out = {
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "model": "corners-v1 (team rate blend + league baseline, negative binomial)",
        "data_source": "football-data.co.uk free CSVs",
        "seasons_backtested": BACKTEST,
        "predictions": n_pred,
        "lines": {},
    }
    for line in LINES:
        h, n = res[(line, 'all')]
        entry = {"n": n, "hit": round(h / n * 100, 2) if n else None, "edges": {}}
        for thr in EDGES:
            hh, nn = res[(line, thr)]
            if nn:
                entry["edges"][str(thr)] = {"n": nn, "hit": round(hh / nn * 100, 2)}
        calib = {}
        for b in range(10):
            hh, nn = cal[(line, b)]
            if nn >= 100:
                calib[f"{b / 10:.1f}"] = {"n": nn, "actual_over": round(hh / nn * 100, 1)}
        entry["calibration"] = calib
        out["lines"][str(line)] = entry
    with open("data/corners-backtest.json", "w", encoding="utf-8") as f:
        json.dump(out, f, indent=1)
    for line in LINES:
        e = out["lines"][str(line)]
        s = f"O/U {line}: n={e['n']} hit={e['hit']}%"
        for thr in EDGES:
            d = e["edges"].get(str(thr))
            if d:
                s += f" | edge>={thr}: {d['hit']}% (n={d['n']})"
        print(s)
    print(f"corners-model: {n_pred} predictions across {len(BACKTEST)} seasons")


if __name__ == "__main__":
    main()
