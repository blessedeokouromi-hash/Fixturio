#!/usr/bin/env python3
"""Builds data/corners.json: corner-market predictions for today's featured fixtures.

Reads data/corners-history.json (team corner rates from football-data.co.uk),
daily.json (today's featured matches, api-sports names) and the backtest record
data/corners-backtest.json. Maps api-sports team names onto the history names
(normalization + explicit aliases), applies the corners-v1 model exactly as
backtested, and only emits a prediction when BOTH teams are matched to the same
league's history with enough sample. Nothing is invented: unmatched fixtures are
simply absent. Runs nightly in daily.yml, zero API cost.
"""
import json
import math
import unicodedata
from datetime import datetime, timezone

LINES = [8.5, 9.5, 10.5]
K = 8.0
MIN_LEAGUE = 60     # league matches of history before its baseline is used
MIN_TEAM = 12       # combined home+away matches of history per team
PICK_EDGE = 0.06    # |p-0.5| needed to call a side a qualified pick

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
    "olympiacos": "olympiakos", "club brugge": "club brugge",
    "1 fc koln": "koln", "1 fc heidenheim": "heidenheim",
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
    "ac milan": "milan", "inter milan": "inter", "atalanta": "atalanta",
    "real betis": "betis", "real sociedad": "sociedad",
        "afc ajax": "ajax", "feyenoord": "feyenoord", "sc heerenveen": "heerenveen",
    "pec zwolle": "pec zwolle", "mvv maastricht": "mvv",
    "fenerbahce": "fenerbahce", "besiktas": "besiktas", "galatasaray": "galatasaray",
    "trabzonspor": "trabzonspor", "konyaspor": "konyaspor",
    "celtic": "celtic", "rangers": "rangers", "hibernian": "hibernian",
    "st mirren": "st mirren", "dundee united": "dundee united",
    "paok": "paok", "aek athens": "aek athens", "panathinaikos": "panathinaikos",
    "osmanlispor": "osmanlispor", "bandirmaspor": "bandirmaspor",
}


def norm(s):
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    s = s.replace("&", " and ")
    for ch in ".,'’-_/":
        s = s.replace(ch, " ")
    toks = [t for t in s.split() if t and t not in ("fc", "cf", "afc", "sc", "ac", "club", "de",
        "as", "ss", "sv", "vfb", "vfl", "fsv", "tsg", "rsc", "krc", "ogc", "losc", "rc")]
    return " ".join(toks)


def nb_p_over(lam, r, k):
    p = r / (r + lam)
    q = 1 - p
    tot = 0.0
    for i in range(k, 60):
        tot += math.exp(math.lgamma(i + r) - math.lgamma(r) - math.lgamma(i + 1)
                        + r * math.log(p) + i * math.log(q))
    return min(max(tot, 1e-6), 1 - 1e-6)


def predict_lg(lg, hn, ha):
    """Same math as the backtest (corners-model.py), aggregates as inputs."""
    n = lg["n"]
    hmean = amean = tm = None
    # league mean corner rates are not stored per side; derive from avg + history split
    # hmean share of home corners ~ 0.54 of total across football; derive from team sums
    tot_f = sum(t["hf"] + t["af"] for t in lg["teams"].values())
    tot_n = sum(t["hn"] + t["an"] for t in lg["teams"].values())
    if not tot_n:
        return None
    home_share = sum(t["hf"] for t in lg["teams"].values()) / max(tot_f, 1)
    hmean = lg["avg"] * home_share
    amean = lg["avg"] * (1 - home_share)
    tm = lg["avg"]
    tv = max(tm * 1.05, 4.0)  # empirical total-corner variance band
    rr = max(tm * tm / max(tv - tm, 0.3), 1.5)

    def shr(s, c, mn):
        return (s + K * mn) / (c + K) if c + K else mn
    la = (shr(hn["hf"], hn["hn"], hmean) + shr(ha["aa"], ha["an"], hmean)) / 2
    lb = (shr(ha["af"], ha["an"], amean) + shr(hn["ha"], hn["hn"], amean)) / 2
    lam = max(3.0, min(la + lb, 25.0))
    return lam, rr


def main():
    hist = json.load(open("data/corners-history.json", encoding="utf-8"))
    daily = json.load(open("daily.json", encoding="utf-8"))
    try:
        bt = json.load(open("data/corners-backtest.json", encoding="utf-8"))
    except Exception:
        bt = {}
    # name lookup tables per div
    idx = {}
    for div, lg in hist.get("leagues", {}).items():
        for name, t in lg.get("teams", {}).items():
            idx.setdefault(norm(name), (div, name, t))
    matched, unmatched = {}, []
    out = {"generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "model": "corners-v1", "matches": {}, "accuracy": None}
    if bt and bt.get("lines"):
        lines = {}
        for k, v in bt["lines"].items():
            e = (v.get("edges") or {}).get("0.06")
            lines[k] = {"hit_all": v.get("hit"), "n": v.get("n"),
                        "hit_edge": e.get("hit") if e else None, "n_edge": e.get("n") if e else None}
        out["accuracy"] = {"n": bt.get("predictions"), "period": "seasons 2023/24 to 2025/26",
                           "lines": lines}
    for m in daily.get("matches", []):
        cty = (m.get("country") or "").strip().lower()
        lgn = norm(m.get("league") or "")
        div = LEAGUE_MAP.get((cty, lgn))
        if not div:
            for (c, l), d in LEAGUE_MAP.items():
                if c == cty and l in lgn:
                    div = d
                    break
        if not div:
            unmatched.append((m.get("home"), m.get("away"), m.get("league"), "league"))
            continue
        lg = hist.get("leagues", {}).get(div)
        if not lg or lg.get("n", 0) < MIN_LEAGUE:
            unmatched.append((m.get("home"), m.get("away"), m.get("league"), "league history"))
            continue
        def find(name):
            nn = norm(name)
            if nn in idx:
                d2, nm, t = idx[nn]
                return (d2, nm, t) if d2 == div else None
            if ALIASES.get(nn) and ALIASES[nn] in idx:
                d2, nm, t = idx[ALIASES[nn]]
                return (d2, nm, t) if d2 == div else None
            for a, b in ALIASES.items():
                if b == nn and a in idx:
                    d2, nm, t = idx[a]
                    return (d2, nm, t) if d2 == div else None
            # contains fallback on the base word
            for cand, (d2, nm, t) in idx.items():
                if d2 == div and len(cand) >= 6 and (cand in nn or nn in cand):
                    return (d2, nm, t)
            return None
        mh, ma = find(m.get("home")), find(m.get("away"))
        if not mh or not ma or mh[0] != ma[0]:
            unmatched.append((m.get("home"), m.get("away"), m.get("league"), "team"))
            continue
        th, ta = mh[2], ma[2]
        if th["hn"] + th["an"] < MIN_TEAM or ta["hn"] + ta["an"] < MIN_TEAM:
            unmatched.append((m.get("home"), m.get("away"), m.get("league"), "thin history"))
            continue
        pr = predict_lg(lg, th, ta)
        if not pr:
            continue
        lam, rr = pr
        lines = {}
        strong = 0.0
        for line in LINES:
            p_over = nb_p_over(lam, rr, math.ceil(line))
            side = "over" if p_over >= 0.5 else "under"
            lines[str(line)] = {"p_over": round(p_over * 100, 1), "pick": side,
                                "edge": round(abs(p_over - 0.5) * 200, 1)}
            strong = max(strong, abs(p_over - 0.5))
        matched[m.get("home")] = 1
        out["matches"][str(m.get("id"))] = {
            "home": m.get("home"), "away": m.get("away"), "league": m.get("league"),
            "kickoff": m.get("kickoff"), "lam": round(lam, 1), "lines": lines,
            "strong": strong >= PICK_EDGE,
        }
    with open("data/corners.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"corners-predict: {len(out['matches'])} of {len(daily.get('matches', []))} featured matches predicted; "
          f"unmatched: {len(unmatched)}")
    for u in unmatched[:12]:
        print("  unmatched:", u)


if __name__ == "__main__":
    main()
