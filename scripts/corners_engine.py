#!/usr/bin/env python3
"""Corner Kick AI engine — a dedicated, independent corner prediction model.

Standalone: it reads only its own record (data/corner_statistics.json, built
by corners-stats.py from the free football-data.co.uk history) and shares no
calculation, data file or code path with the Universal Prediction Engine.

Markets: total corners Over/Under 6.5, 7.5, 8.5, 9.5, 10.5 and team corners
Over/Under on fixed lines. First-half corner markets are excluded outright:
no reliable half-time corner history exists in the data on file, and nothing
is invented when data is missing.

Model shape: per-side expected corners (own attack blend + opponent defence
blend, shrunk toward the league mean by sample size), a modest recent-form
blend from the last 10 matches, then a negative binomial over the total using
each league's fitted dispersion. Confidence comes from sample size; a
prediction is only emitted when both teams have at least MIN_TEAM recorded
matches and the league has MIN_LEAGUE.
"""
import json
import math
import sys
import unicodedata
from collections import defaultdict

MIN_LEAGUE = 60
MIN_TEAM = 12
K = 8.0            # shrinkage weight toward the league mean
RECENT_N = 8       # recent form is blended only from this many matches up
RECENT_W = 0.25    # weight of recent form in the blended rate

LINES = [6.5, 7.5, 8.5, 9.5, 10.5]
HOME_LINES = [3.5, 4.5, 5.5]
AWAY_LINES = [2.5, 3.5, 4.5]

LEAGUE_MAP = {
    ("england", "premier league"): "E0", ("england", "championship"): "E1",
    ("england", "league one"): "E2", ("england", "league two"): "E3",
    ("spain", "la liga"): "SP1", ("spain", "laliga"): "SP1",
    ("spain", "segunda division"): "SP2", ("spain", "laliga 2"): "SP2",
    ("germany", "bundesliga"): "D1", ("germany", "2 bundesliga"): "D2",
    ("italy", "serie a"): "I1", ("italy", "serie b"): "I2",
    ("france", "ligue 1"): "F1", ("france", "ligue 2"): "F2",
    ("netherlands", "eredivisie"): "N1",
    ("belgium", "pro league"): "B1", ("belgium", "jupiler pro league"): "B1",
    ("belgium", "belgian pro league"): "B1",
    ("portugal", "primeira liga"): "P1",
    ("turkey", "super lig"): "T1", ("turkey", "suepr lig"): "T1",
    ("greece", "super league greece"): "G1", ("greece", "super league"): "G1",
    ("scotland", "premiership"): "SC0", ("scotland", "championship"): "SC1",
    ("scotland", "league one"): "SC2",
}

ALIASES = {
    "manchester united": "man united", "manchester city": "man city",
    "wolverhampton wanderers": "wolves", "tottenham hotspur": "tottenham",
    "west ham united": "west ham", "newcastle united": "newcastle",
    "brighton and hove albion": "brighton", "nottingham forest": "nott m forest",
    "sheffield united": "sheffield utd", "leeds united": "leeds",
    "borussia dortmund": "dortmund", "borussia monchengladbach": "monchengladbach",
    "bayer leverkusen": "leverkusen", "paris saint germain": "paris sg",
    "internazionale": "inter", "psv eindhoven": "psv",
    "union st gilloise": "st gilloise", "royal antwerp": "antwerp",
    "olympiacos": "olympiakos", "1 fc koln": "koln", "1 fc heidenheim": "heidenheim",
    "atletico madrid": "ath madrid", "athletic club": "ath bilbao",
    "deportivo la coruna": "la coruna", "mainz 05": "mainz",
    "1899 hoffenheim": "hoffenheim", "bayern munchen": "bayern munich",
    "eintracht frankfurt": "ein frankfurt", "vfb stuttgart": "stuttgart",
    "sv werder bremen": "werder bremen", "1 union berlin": "union berlin",
    "borussia m gladbach": "m gladbach", "stade brestois": "brest",
    "stade rennais": "rennes", "hellas verona": "verona",
    "standard liege": "standard", "kv mechelen": "mechelen",
    "sparta rotterdam": "sparta", "fortuna sittard": "for sittard",
    "nec nijmegen": "nijmegen", "heracles almelo": "heracles",
    "real betis": "betis", "real sociedad": "sociedad",
    "sc paderborn": "paderborn", "fortuna dusseldorf": "duesseldorf",
    "hamburger sv": "hamburg", "hsv": "hamburg",
    "as monaco": "monaco", "as roma": "roma", "ss lazio": "lazio",
    "ac milan": "milan", "inter milan": "inter",
    "afc ajax": "ajax", "sc heerenveen": "heerenveen",
    "mvv maastricht": "mvv", "aek athens": "aek athens",
}


def norm(s):
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    s = s.replace("&", " and ")
    for ch in ".,'’-_/":
        s = s.replace(ch, " ")
    toks = [t for t in s.split() if t and t not in ("fc", "cf", "afc", "sc", "ac", "club",
        "de", "as", "ss", "sv", "vfb", "vfl", "fsv", "tsg", "rsc", "krc", "ogc", "losc", "rc")]
    return " ".join(toks)


def nb_p_over(lam, r, k):
    """P(X >= k) for X ~ NegBin(r, p), mean lam."""
    p = r / (r + lam)
    q = 1 - p
    tot = 0.0
    for i in range(k, 60):
        tot += math.exp(math.lgamma(i + r) - math.lgamma(r) - math.lgamma(i + 1)
                        + r * math.log(p) + i * math.log(q))
    return min(max(tot, 1e-6), 1 - 1e-6)


def nb_quantiles(lam, r, lo=0.15, hi=0.85, kmax=40):
    p = r / (r + lam)
    q = 1 - p
    cum, low, high = 0.0, None, None
    for i in range(0, kmax):
        pm = math.exp(math.lgamma(i + r) - math.lgamma(r) - math.lgamma(i + 1)
                      + r * math.log(p) + i * math.log(q))
        cum += pm
        if low is None and cum >= lo:
            low = i
        if high is None and cum >= hi:
            high = i
            break
    return low or 0, high or kmax


def shr(rate, n, mean):
    return (rate * n + K * mean) / (n + K) if n + K else mean


def _side_lambda(own, opp, lg, st):
    """Expected corners for a side: blend of its own for-rate and the opponent's against-rate."""
    home_mean = lg["total_avg"] * lg["home_share"]
    away_mean = lg["total_avg"] * (1 - lg["home_share"])
    # a side's corners at a venue shrink toward that venue's for-mean; the
    # opponent's concessions ARE those same corners, so it shrinks to the
    # same baseline, not its own for-mean
    mean = home_mean if own["venue"] == "home" else away_mean
    a = shr(own["for_rate"], own["n"], mean)
    b = shr(opp["against_rate"], opp["n"], mean)
    lam = (a + b) / 2
    # recent form blend (last 10, venue-mixed) when both sides have enough
    ro, rp = own.get("recent"), opp.get("recent")
    if ro and rp and ro["n"] >= RECENT_N and rp["n"] >= RECENT_N:
        rec = (ro["for_rate"] + rp["against_rate"]) / 2
        lam = (1 - RECENT_W) * lam + RECENT_W * rec
    return max(0.5, lam)


def predict_match(div, home, away, st):
    """Return the prediction dict, or None when the data is insufficient."""
    lg = st.get("leagues", {}).get(div)
    th = st.get("teams", {}).get(f"{home}|{div}")
    ta = st.get("teams", {}).get(f"{away}|{div}")
    if not lg or not th or not ta:
        return None
    hn = (th.get("history") or {}).get("hn", 0) + (th.get("history") or {}).get("an", 0)
    an = (ta.get("history") or {}).get("hn", 0) + (ta.get("history") or {}).get("an", 0)
    if lg.get("n", 0) < MIN_LEAGUE or hn < MIN_TEAM or an < MIN_TEAM:
        return None

    def side(team, venue):
        h = team.get("history") or {}
        if venue == "home":
            n, f, a = h.get("hn", 0), h.get("hf", 0), h.get("ha", 0)
            opp_f, opp_a, opp_n = h.get("af", 0), h.get("aa", 0), h.get("an", 0)
        else:
            n, f, a = h.get("an", 0), h.get("af", 0), h.get("aa", 0)
            opp_f, opp_a, opp_n = h.get("hf", 0), h.get("ha", 0), h.get("hn", 0)
        return {
            "venue": venue,
            "n": n,
            "for_rate": f / n if n else None,
            "against_rate": a / n if n else None,
            "opp_for_rate": opp_f / opp_n if opp_n else None,
            "opp_against_rate": opp_a / opp_n if opp_n else None,
            "recent": team.get("recent"),
        }

    sh, sa = side(th, "home"), side(ta, "away")
    # opponent's against-rate needs the opponent's own record, not a projection
    lam1 = _side_lambda(sh, {"venue": "home", "n": sa["n"], "against_rate": sa["against_rate"],
                             "recent": ta.get("recent")}, lg, st)
    lam2 = _side_lambda(sa, {"venue": "away", "n": sh["n"], "against_rate": sh["against_rate"],
                             "recent": th.get("recent")}, lg, st)
    lam1 = max(0.5, min(lam1, 15.0))
    lam2 = max(0.5, min(lam2, 15.0))
    lam_total = max(3.0, min(lam1 + lam2, 25.0))
    r = lg.get("r", 6.0)

    total_markets = {}
    for line in LINES:
        p_over = nb_p_over(lam_total, r, math.ceil(line))
        side_ = "over" if p_over >= 0.5 else "under"
        total_markets[f"total {line}"] = {
            "line": line, "p_over": round(p_over * 100, 1), "pick": side_,
            "p_pick": round(max(p_over, 1 - p_over) * 100, 1),
            "edge": round(abs(p_over - 0.5) * 200, 1),
        }
    team_markets = {}
    for line in HOME_LINES:
        p_over = nb_p_over(lam1, r, math.ceil(line))
        team_markets[f"home corners {line}"] = {
            "line": line, "p_over": round(p_over * 100, 1),
            "pick": "over" if p_over >= 0.5 else "under",
            "p_pick": round(max(p_over, 1 - p_over) * 100, 1),
        }
    for line in AWAY_LINES:
        p_over = nb_p_over(lam2, r, math.ceil(line))
        team_markets[f"away corners {line}"] = {
            "line": line, "p_over": round(p_over * 100, 1),
            "pick": "over" if p_over >= 0.5 else "under",
            "p_pick": round(max(p_over, 1 - p_over) * 100, 1),
        }

    best = max(total_markets.values(), key=lambda m: m["edge"])
    lo, hi = nb_quantiles(lam_total, r)
    conf = "high" if min(hn, an) >= 25 and lg["n"] >= 120 else "medium"
    return {
        "expected_total": round(lam_total, 2),
        "expected_home_corners": round(lam1, 2),
        "expected_away_corners": round(lam2, 2),
        "range": f"{max(lo - 1, 0)}-{hi} corners",
        "confidence": conf,
        "model_pick": f"{best['pick']} {best['line']}",
        "sample": {"home_matches": hn, "away_matches": an, "league_matches": lg["n"],
                   "recent_used": min(th.get("recent", {}).get("n", 0), ta.get("recent", {}).get("n", 0)) >= RECENT_N},
        "total_markets": total_markets,
        "team_markets": team_markets,
        "excluded_markets": "first-half corners: no reliable half-time corner data on file",
    }


def _blank_team():
    return {"hn": 0, "hf": 0, "ha": 0, "an": 0, "af": 0, "aa": 0,
            "rn": 0, "recent": defaultdict(int)}


def backtest():
    """Expanding-window backtest of this engine over its own match log.

    Same-day leakage guard: matches are grouped by calendar date and every
    prediction for a date is made BEFORE any of that date's results are added
    to the aggregates. A match's outcome can therefore never influence a
    prediction made on the same day, whatever the kickoff order.
    """
    hist = json.load(open("data/corners-history.json", encoding="utf-8"))
    rows = []
    for div, season, date, home, away, hc, ac in hist.get("matches", []):
        d, m, y = date.split("/")
        y = int(y)
        if y < 100:
            y += 2000
        rows.append((y, int(m), int(d), div, home, away, hc, ac))
    rows.sort(key=lambda r: (r[0], r[1], r[2], r[3]))

    teams = defaultdict(_blank_team)
    lg = defaultdict(lambda: {"n": 0, "tot": 0.0, "hcf": 0.0, "sum2": 0.0})
    res = defaultdict(lambda: [0, 0])
    preds = 0

    by_date = defaultdict(list)
    for r in rows:
        by_date[r[:3]].append(r)

    for day in sorted(by_date):
        day_rows = by_date[day]
        # phase 1: predict every match of this date on pre-day knowledge only
        for _, _, _, div, home, away, hc, ac in day_rows:
            L = lg[div]
            hkey, akey = f"{norm(home)}|{div}", f"{norm(away)}|{div}"
            th, ta = teams[hkey], teams[akey]
            hn = th["hn"] + th["an"]
            an = ta["hn"] + ta["an"]
            if L["n"] < MIN_LEAGUE or hn < MIN_TEAM or an < MIN_TEAM:
                continue
            mean = L["tot"] / L["n"]
            var = max(L["sum2"] / max(L["n"] - 1, 1) - mean * mean, mean + 0.3)
            r = max(1.5, min(mean * mean / (var - mean), 20.0))
            share = L["hcf"] / max(L["tot"], 1)
            st = {"leagues": {div: {"total_avg": mean, "home_share": share, "r": r, "n": L["n"]}},
                  "teams": {hkey: {"history": {"hn": th["hn"], "hf": th["hf"], "ha": th["ha"],
                                               "an": th["an"], "af": th["af"], "aa": th["aa"]},
                                   "recent": {"n": th["rn"],
                                              "for_rate": th["recent"]["f"] / max(th["rn"], 1),
                                              "against_rate": th["recent"]["a"] / max(th["rn"], 1)}},
                            akey: {"history": {"hn": ta["hn"], "hf": ta["hf"], "ha": ta["ha"],
                                               "an": ta["an"], "af": ta["af"], "aa": ta["aa"]},
                                   "recent": {"n": ta["rn"],
                                              "for_rate": ta["recent"]["f"] / max(ta["rn"], 1),
                                              "against_rate": ta["recent"]["a"] / max(ta["rn"], 1)}}}}
            p = predict_match(div, norm(home), norm(away), st)
            if not p:
                continue
            preds += 1
            total = hc + ac
            for key, mkt in p["total_markets"].items():
                hit = (mkt["pick"] == "over" and total > mkt["line"]) or \
                      (mkt["pick"] == "under" and total < mkt["line"])
                res[key][0] += hit
                res[key][1] += 1
                if mkt["edge"] >= 6.0:
                    res[key + "|edge"][0] += hit
                    res[key + "|edge"][1] += 1
            for key, mkt in p["team_markets"].items():
                actual = hc if key.startswith("home") else ac
                hit = (mkt["pick"] == "over" and actual > mkt["line"]) or \
                      (mkt["pick"] == "under" and actual < mkt["line"])
                res[key][0] += hit
                res[key][1] += 1
        # phase 2: only now fold the whole day's results into the aggregates
        for _, _, _, div, home, away, hc, ac in day_rows:
            L = lg[div]
            hkey, akey = f"{norm(home)}|{div}", f"{norm(away)}|{div}"
            for key, f, a in ((hkey, hc, ac), (akey, ac, hc)):
                t = teams[key]
                t["hn" if key == hkey else "an"] += 1
                t["hf" if key == hkey else "af"] += f
                t["ha" if key == hkey else "aa"] += a
                t["recent"]["f"] += f
                t["recent"]["a"] += a
                t["rn"] += 1
            L["n"] += 1
            L["tot"] += hc + ac
            L["hcf"] += hc
            L["sum2"] += (hc + ac) ** 2

    lines = {}
    for key, (hit, n) in sorted(res.items()):
        if n >= 30:
            lines[key] = {"hit": round(hit / n * 100, 2), "n": n}
    out = {"generated": __import__("datetime").datetime.now(
               __import__("datetime").timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "engine": "corner-ai-v1",
           "method": "expanding window, no leakage: predictions for a date are made before any of that date's results enter the aggregates",
           "period": "seasons 2024/25 to 2025/26", "predictions": preds, "lines": lines}
    json.dump(out, open("data/corner-backtest-ckai.json", "w", encoding="utf-8"))
    print(f"corner-ai-v1 backtest (leakage-guarded): {preds} predictions")
    for key, v in lines.items():
        print(f"  {key}: {v['hit']}% (n={v['n']})")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "backtest":
        backtest()
    else:
        st = json.load(open("data/corner_statistics.json", encoding="utf-8"))
        p = predict_match("E0", "arsenal", "bournemouth", st)
        print(json.dumps(p, indent=1)[:600] if p else "no prediction (insufficient data)")
