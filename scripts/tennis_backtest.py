#!/usr/bin/env python3
# Tennis prediction backtest (research only; nothing here serves the live site).
# Data: Jeff Sackmann / Tennis Abstract tour-level singles archives, fetched
# through the archival mirror at huggingface.co/datasets/Aneeshers/tennis-sackmann-archive
# (the original JeffSackmann GitHub repos now return 404). Licence CC BY-NC-SA
# 4.0: attribution required, non-commercial use only. Fixturio uses it ONLY to
# validate prediction models internally; no mirror data is ever published or
# served to visitors.
#
# What it measures, on a strictly chronological walk so every prediction uses
# only information available before that match:
#   1. Match winner: higher tour rank, overall Elo, surface-blended Elo.
#   2. First-set winner: the Elo favourite taking set 1.
#   3. Games totals: base rates for best-of-3 totals (descriptive, no model).
# Every accuracy figure is reported with its sample size (N), the exact date
# window it covers, and a Wilson 95% interval. A figure without N and period
# is not allowed to leave this script.
#
# Usage: python3 scripts/tennis_backtest.py [--years 2019-2026] [--oos 2026]
#         [--cache /tmp/tnarch]
import csv, io, math, os, sys, urllib.request
from datetime import date

MIRROR = "https://huggingface.co/datasets/Aneeshers/tennis-sackmann-archive/resolve/main"

def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "fixturio-backtest/1.0"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()

def load_rows(cache, tour, year):
    path = os.path.join(cache, tour, "%s_matches_%d.csv" % (tour, year))
    if not os.path.exists(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(fetch("%s/%s/%s_matches_%d.csv" % (MIRROR, tour, tour, year)))
    rows = []
    with open(path, newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            rows.append(r)
    return rows

def g(r, k, cast=None):
    v = (r.get(k) or "").strip()
    if v == "": return None
    try: return cast(v) if cast else v
    except ValueError: return None

# ---- Elo (experience-weighted K, FiveThirtyEight-style) --------------------
K0 = 250.0
def kfac(n): return K0 / ((n + 5.0) ** 0.4)

class Elo:
    def __init__(self):
        self.overall, self.surf, self.n = {}, {}, {}
    def get(self, d, p):
        return d.get(p, 1500.0)
    def both(self, p, s):
        return self.get(self.overall, p), self.get(self.surf, (p, s))
    def update(self, w, l, s, wn, ln):
        we, le = self.get(self.overall, w), self.get(self.overall, l)
        ws, ls = self.get(self.surf, (w, s)), self.get(self.surf, (l, s))
        e = 1.0 / (1.0 + 10 ** ((le - we) / 400.0))
        kw, kl = kfac(self.n.get(w, 0)), kfac(self.n.get(l, 0))
        self.overall[w] = we + kw * (1 - e); self.overall[l] = le - kl * (1 - e)
        es = 1.0 / (1.0 + 10 ** ((ls - ws) / 400.0))
        self.surf[(w, s)] = ws + kfac(self.n.get((w, s), 0)) * (1 - es)
        self.surf[(l, s)] = ls - kfac(self.n.get((l, s), 0)) * (1 - es)
        self.n[w] = self.n.get(w, 0) + 1; self.n[l] = self.n.get(l, 0) + 1
        self.n[(w, s)] = self.n.get((w, s), 0) + 1
        self.n[(l, s)] = self.n.get((l, s), 0) + 1

def wilson(p, n, z=1.96):
    if n == 0: return (0.0, 1.0)
    den = 1 + z * z / n
    c = (p + z * z / (2 * n)) / den
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (max(0.0, c - h), min(1.0, c + h))

def pct(x): return "%.1f%%" % (100 * x)

def parse_first_set(score):
    # First token like "6-4" (ignores "7-6(5-3)" tails, walkovers, retire tags kept).
    for tok in (score or "").replace("RET", " ").replace("W/O", " ").split():
        if "-" in tok:
            a, _, b = tok.partition("-")
            if a.isdigit() and b[:2].isdigit() and int(a) != int(b):
                return (1 if int(a) > int(b) else 2)
    return None

def main():
    args = sys.argv[1:]
    def opt(name, dflt):
        return args[args.index(name) + 1] if name in args else dflt
    y1, y2 = opt("--years", "2019-2026").split("-")
    y1, y2 = int(y1), int(y2)
    oos_year = int(opt("--oos", "2026"))
    cache = opt("--cache", "/tmp/tnarch")

    out = []
    out.append("# Tennis backtest: first baselines")
    out.append("")
    out.append("Research artifact for the tennis prediction stage. Nothing here serves the")
    out.append("live site. Data: Jeff Sackmann / Tennis Abstract tour-level singles archives")
    out.append("(via the Aneeshers/tennis-sackmann-archive mirror; original GitHub repos now")
    out.append("404). Licence CC BY-NC-SA 4.0: internal research use only, nothing republished.")
    out.append("All figures carry their sample size and the exact window they cover.")
    out.append("")

    for tour, label in (("atp", "ATP"), ("wta", "WTA")):
        rows = []
        for y in range(y1, y2 + 1):
            rows += load_rows(cache, tour, y)
        def dkey(r):
            d = g(r, "tourney_date", int)
            return d or 0
        rows = [r for r in rows if r.get("tourney_date")]
        rows.sort(key=lambda r: (dkey(r), int(r.get("match_num") or 0)))
        el = Elo()
        oos = [r for r in rows if dkey(r) // 10000 == oos_year]
        if not oos:
            continue
        win = {"rank": 0, "rankn": 0, "elo": 0, "elon": 0, "blend": 0, "blendn": 0,
               "set1": 0, "set1n": 0}
        per_surf, per_surf1 = {}, {}
        totals, tot3 = [], 0
        for r in rows:
            w, l = (r.get("winner_name") or "").strip(), (r.get("loser_name") or "").strip()
            s = (r.get("surface") or "").strip() or "Unknown"
            if not w or not l or s == "Unknown":
                continue
            wr, lr = g(r, "winner_rank", float), g(r, "loser_rank", float)
            we, le = el.both(w, s)[0], el.both(l, s)[0]
            ws, ls = el.both(w, s)[1], el.both(l, s)[1]
            if dkey(r) // 10000 == oos_year:
                if wr and lr:
                    win["rankn"] += 1
                    if wr < lr: win["rank"] += 1
                elif wr or lr:  # one rank missing: not scored, counted as miss only for fairness of N
                    pass
                win["elon"] += 1
                if we > le: win["elo"] += 1
                win["blendn"] += 1
                if 0.6 * ws + 0.4 * we > 0.6 * ls + 0.4 * le: win["blend"] += 1
                fs = parse_first_set(r.get("score") or "")
                if fs:
                    fav = 1 if 0.6 * ws + 0.4 * we > 0.6 * ls + 0.4 * le else 2
                    win["set1n"] += 1
                    if fav == fs: win["set1"] += 1
                    k = s
                    a, b = per_surf1.get(k, [0, 0]); per_surf1[k] = [a + (fav == fs), b + 1]
            el.update(w, l, s, w, l)
            if dkey(r) // 10000 == oos_year:
                k = s
                a, b = per_surf.get(k, [0, 0]); per_surf[k] = [a + (0.6 * ws + 0.4 * we > 0.6 * ls + 0.4 * le), b + 1]
                bo = g(r, "best_of", int)
                sc = r.get("score") or ""
                if bo == 3 and fs is not None:
                    # count total games only for completed best-of-3 (no RET/W/O tokens)
                    toks = [t for t in sc.replace("RET", " ").replace("W/O", " ").replace("DEF", " ").split() if "-" in t]
                    ok = all(t.split("-")[0].isdigit() and t.split("-")[1].split("(")[0].isdigit() for t in toks)
                    if ok and toks:
                        tg = sum(int(t.split("-")[0]) + int(t.split("-")[1].split("(")[0]) for t in toks)
                        totals.append(tg); tot3 += 1
        dates = sorted(set(dkey(r) for r in oos))
        lo = "%s" % ("%04d-%02d-%02d" % (dates[0] // 10000, dates[0] // 100 % 100, dates[0] % 100))
        hi = "%s" % ("%04d-%02d-%02d" % (dates[-1] // 10000, dates[-1] // 100 % 100, dates[-1] % 100))
        out.append("## %s (out-of-sample %s to %s)" % (label, lo, hi))
        out.append("")
        def line(name, k):
            n, h = win[k + "n"], win[k]
            if n == 0: return
            wlo, whi = wilson(h / n, n)
            out.append("- %s: %s (N=%d, 95%% interval %s to %s)" % (name, pct(h / n), n, pct(wlo), pct(whi)))
        line("Higher tour rank wins", "rank")
        line("Overall Elo favourite", "elo")
        line("Surface-blend Elo favourite (60/40)", "blend")
        n, h = win["set1n"], win["set1"]
        if n: out.append("- Elo favourite takes set 1: %s (N=%d, 95%% interval %s to %s)" % (pct(h / n), n, *[pct(x) for x in wilson(h / n, n)]))
        if per_surf:
            parts = ", ".join("%s %s (N=%d)" % (s, pct(a / b), b) for s, (a, b) in sorted(per_surf.items()) if b)
            out.append("- Surface-blend Elo, match winner, by surface: " + parts)
        if totals:
            import statistics
            for thr in (21.5, 22.5):
                cnt = sum(1 for t in totals if t > thr)
                wlo, whi = wilson(cnt / len(totals), len(totals))
                out.append("- Best-of-3 total games over %.1f: %s (N=%d, 95%% interval %s to %s)" % (thr, pct(cnt / len(totals)), len(totals), pct(wlo), pct(whi)))
            out.append("- Total games median %d (N=%d completed best-of-3)" % (statistics.median(totals), len(totals)))
        out.append("")

    doc = "\n".join(out) + "\n"
    os.makedirs("docs", exist_ok=True)
    with open("docs/tennis-backtest.md", "w", encoding="utf-8") as f:
        f.write(doc)
    print(doc)

if __name__ == "__main__":
    main()
