#!/usr/bin/env python3
"""Builds data/corners-history.json from football-data.co.uk free CSVs.

Sources historical corner counts (HC/AC columns) for the main divisions so the
corner-market predictor has a real training base. Free static files, no API
key, no request cap. Runs nightly in daily.yml; skips missing files silently
and never fails the build (main() reports, never raises).
"""
import csv
import io
import json
import time
import urllib.request
from datetime import datetime, timezone

BASE = "https://www.football-data.co.uk/mmz4281/{season}/{div}.csv"
# candidate divisions; missing ones are skipped by the downloader
DIVS = {
    "E0": "Premier League", "E1": "Championship", "E2": "League One", "E3": "League Two",
    "SP1": "La Liga", "SP2": "Segunda División", "D1": "Bundesliga", "D2": "2. Bundesliga",
    "I1": "Serie A", "I2": "Serie B", "F1": "Ligue 1", "F2": "Ligue 2",
    "N1": "Eredivisie", "B1": "Belgian Pro League", "P1": "Liga Portugal",
    "T1": "Süper Lig", "G1": "Super League Greece", "SC0": "Scottish Premiership",
    "SC1": "Scottish Championship", "SC2": "Scottish League One",
    "SC3": "Scottish League Two",
}
# NOTE: only divisions verified to exist on football-data.co.uk. Unverified codes
# (DK1, NO1, RF1, TUR, ...) 404 or silently serve another league's CSV, so they
# must never be added here without checking the file's own team names first.
SEASONS = ["2122", "2223", "2324", "2425", "2526"]
MATCH_LOG_SEASONS = ["2425", "2526"]  # full per-match rows for backtesting


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Fixturio corners build)"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8", "replace")


def clean_name(name):
    n = (name or "").strip()
    while n.endswith("*"):  # promoted-team marker in football-data CSVs
        n = n[:-1].strip()
    return n


def main():
    leagues = {}
    match_log = []
    for season in SEASONS:
        for div, label in sorted(DIVS.items()):
            try:
                txt = fetch(BASE.format(season=season, div=div))
            except Exception:
                continue
            rows = list(csv.DictReader(io.StringIO(txt)))
            parsed = []
            for r in rows:
                try:
                    hc, ac = int(r["HC"]), int(r["AC"])
                    if not (0 <= hc <= 25 and 0 <= ac <= 25):
                        continue
                    home, away = clean_name(r.get("HomeTeam")), clean_name(r.get("AwayTeam"))
                    if not home or not away:
                        continue
                except (KeyError, ValueError):
                    continue
                parsed.append({
                    "season": season, "date": r.get("Date", ""), "home": home, "away": away,
                    "hc": hc, "ac": ac,
                })
            if not parsed:
                continue
            lg = leagues.setdefault(div, {"name": label, "n": 0, "sum": 0, "teams": {}})
            for m in parsed:
                lg["n"] += 1
                lg["sum"] += m["hc"] + m["ac"]
                for side, team, cf, ca in (("h", m["home"], m["hc"], m["ac"]),
                                           ("a", m["away"], m["ac"], m["hc"])):
                    t = lg["teams"].setdefault(team, {"hn": 0, "hf": 0, "ha": 0,
                                                      "an": 0, "af": 0, "aa": 0})
                    key_n, key_f, key_a = (f"{side}n", f"{side}f", f"{side}a")
                    t[key_n] += 1
                    t[key_f] += cf
                    t[key_a] += ca
                if season in MATCH_LOG_SEASONS:
                    match_log.append([div, m["season"], m["date"], m["home"], m["away"],
                                      m["hc"], m["ac"]])
    out = {
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "football-data.co.uk (HC/AC columns, free CSVs)",
        "seasons": SEASONS,
        "log_seasons": MATCH_LOG_SEASONS,
        "leagues": {},
    }
    for div, lg in leagues.items():
        n = max(lg["n"], 1)
        teams = {}
        for name, t in lg["teams"].items():
            if t["hn"] + t["an"] < 8:
                continue  # too thin to be usable
            teams[name] = t
        out["leagues"][div] = {
            "name": lg["name"], "n": lg["n"], "avg": round(lg["sum"] / n, 2),
            "teams": teams,
        }
    out["matches"] = match_log
    with open("data/corners-history.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    leagues_ok = sum(1 for v in out["leagues"].values() if v["n"])
    fixtures = sum(v["n"] for v in out["leagues"].values())
    print(f"corners-history: {fixtures} fixtures across {leagues_ok} leagues "
          f"({len(match_log)} logged for backtest)")


if __name__ == "__main__":
    main()
