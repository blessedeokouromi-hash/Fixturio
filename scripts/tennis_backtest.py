#!/usr/bin/env python3
# Tennis prediction backtest (research only; nothing here serves the live site).
# Data: Jeff Sackmann / Tennis Abstract tour-level singles archives, fetched
# through the archival mirror at huggingface.co/datasets/Aneeshers/tennis-sackmann-archive
# (the original JeffSackmann GitHub repos now return 404). Licence CC BY-NC-SA
# 4.0: attribution required, non-commercial use only. Fixturio uses it ONLY to
# validate prediction models internally; no mirror data is ever published or
# served to visitors.
#
# Strictly chronological walk: every prediction uses only information that
# existed before that match. Measured:
#   1. Match winner: higher tour rank, overall Elo, surface-blend Elo (60/40),
#      head-to-head record (standalone, needs 2+ prior meetings), recent form
#      (last-10 win rate, needs 5+ each), and a fixed blend of Elo + form.
#   2. Calibration: Elo's predicted win probability vs actual, in buckets.
#   3. First-set winner and games totals base rates.
# Every accuracy figure carries its sample size, exact window and a Wilson 95%
# interval. A figure without N and period never leaves this script.
#
# Usage: python3 scripts/tennis_backtest.py [--years 2019-2026] [--oos 2026]
#         [--cache /tmp/tnarch]
import csv, math, os, statistics, sys, urllib.request
from collections import deque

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
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))

def g(r, k, cast=None):
    v = (r.get(k) or "").strip()
    if v == "": return None
    try: return cast(v) if cast else v
    except ValueError: return None

K0 = 250.0
def kfac(n): return K0 / ((n + 5.0) ** 0.4)

class Elo:
    def __init__(self):
        self.overall, self.surf, self.n = {}, {}, {}
    def get(self, d, p): return d.get(p, 1500.0)
    def update(self, w, l, s):
        we, le = self.get(self.overall, w), self.get(self.overall, l)
        ws, ls = self.get(self.surf, (w, s)), self.get(self.surf, (l, s))
        e = 1.0 / (1.0 + 10 ** ((le - we) / 400.0))
        self.overall[w] = we + kfac(self.n.get(w, 0)) * (1 - e)
        self.overall[l] = le - kfac(self.n.get(l, 0)) * (1 - e)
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
    for tok in (score or "").replace("RET", " ").replace("W/O", " ").split():
        if "-" in tok:
            a, _, b = tok.partition("-")
            if a.isdigit() and b[:2].isdigit() and int(a) != int(b):
                return (1 if int(a) > int(b) else 2)
    return None

def total_games(score):
    toks = [t for t in (score or "").replace("RET", " ").replace("W/O", " ")
             .replace("DEF", " ").split() if "-" in t]
    if not toks: return None
    tot = 0
    for t in toks:
        a = t.split("-")[0]; b = t.split("-")[1].split("(")[0]
        if not (a.isdigit() and b.isdigit()): return None
        tot += int(a) + int(b)
    return tot

def main():
    args = sys.argv[1:]
    def opt(name, dflt): return args[args.index(name) + 1] if name in args else dflt
    y1, y2 = (int(x) for x in opt("--years", "2019-2026").split("-"))
    oos_year = int(opt("--oos", "2026"))
    cache = opt("--cache", "/tmp/tnarch")

    out = ["# Tennis backtest: baselines, head-to-head, form, calibration", "",
      "Research artifact for the tennis prediction stage. Nothing here serves the",
      "live site. Data: Jeff Sackmann / Tennis Abstract tour-level singles archives",
      "(via the Aneeshers/tennis-sackmann-archive mirror; the original GitHub repos",
      "now 404). Licence CC BY-NC-SA 4.0: internal research use only, nothing",
      "republished. Every figure carries its sample size and exact window."]

    for tour, label in (("atp", "ATP"), ("wta", "WTA")):
        rows = []
        for y in range(y1, y2 + 1):
            rows += load_rows(cache, tour, y)
        rows = [r for r in rows if r.get("tourney_date")]
        rows.sort(key=lambda r: (int(r["tourney_date"]), int(r.get("match_num") or 0)))
        el = Elo()
        h2h = {}                     # frozenset pair -> [wins_a, wins_b] keyed (lo,hi)
        form = {}                    # player -> deque of last 10 results (1/0)
        win = dict.fromkeys(("rank", "rankn", "elo", "elon", "blend", "blendn",
                             "h2h", "h2hn", "form", "formn", "combo", "combon",
                             "set1", "set1n"), 0)
        per_surf = {}
        cal = {}                     # prob bucket -> [wins, n]
        totals = []
        for r in rows:
            w, l = (r.get("winner_name") or "").strip(), (r.get("loser_name") or "").strip()
            s = (r.get("surface") or "").strip() or None
            if not w or not l or not s: continue
            wr, lr = g(r, "winner_rank", float), g(r, "loser_rank", float)
            we, le = el.get(el.overall, w), el.get(el.overall, l)
            ws, ls = el.get(el.surf, (w, s)), el.get(el.surf, (l, s))
            blendw, blendl = 0.6 * ws + 0.4 * we, 0.6 * ls + 0.4 * le
            is_oos = int(r["tourney_date"]) // 10000 == oos_year
            if is_oos:
                if wr and lr:
                    win["rankn"] += 1
                    if wr < lr: win["rank"] += 1
                win["elon"] += 1
                if we > le: win["elo"] += 1
                win["blendn"] += 1
                bw = blendw > blendl
                if bw: win["blend"] += 1
                # calibration bucket on the blend Elo probability
                e2 = 1.0 / (1.0 + 10 ** ((blendl - blendw) / 400.0))
                p_fav = max(e2, 1.0 - e2)          # favourite's predicted win chance
                b = min(9, int((p_fav - 0.5) / 0.05))
                a = cal.setdefault(b, [0, 0]); a[1] += 1
                if bw: a[0] += 1
                # head-to-head (standalone)
                pair = (w, l) if w < l else (l, w)
                hw = h2h.get(pair, [0, 0])
                if hw[0] + hw[1] >= 2:
                    fav_w = hw[0] > hw[1] if w == pair[0] else hw[1] > hw[0]
                    win["h2hn"] += 1
                    if fav_w: win["h2h"] += 1
                # recent form (standalone): last-10 win rate, needs 5+ each
                fw = form.get(w); fl = form.get(l)
                if fw and fl and len(fw) >= 5 and len(fl) >= 5:
                    win["formn"] += 1
                    if sum(fw) / len(fw) > sum(fl) / len(fl): win["form"] += 1
                # fixed blend of surface Elo and form (weights set a priori, no fitting)
                if fw and fl and len(fw) >= 5 and len(fl) >= 5:
                    sw, sl = sum(fw) / len(fw), sum(fl) / len(fl)
                    win["combon"] += 1
                    if 0.7 * blendw + 0.3 * sw > 0.7 * blendl + 0.3 * sl: win["combo"] += 1
                fs = parse_first_set(r.get("score") or "")
                if fs:
                    fav = 1 if blendw > blendl else 2
                    win["set1n"] += 1
                    if fav == fs: win["set1"] += 1
                bo = g(r, "best_of", int)
                if bo == 3 and fs is not None:
                    tg = total_games(r.get("score") or "")
                    if tg is not None: totals.append(tg)
                a, b2 = per_surf.get(s, [0, 0]); per_surf[s] = [a + (blendw > blendl), b2 + 1]
            el.update(w, l, s)
            hw = h2h.setdefault((w, l) if w < l else (l, w), [0, 0])
            hw[0 if w == ((w, l) if w < l else (l, w))[0] else 1] += 1
            form.setdefault(w, deque(maxlen=10)).append(1)
            form.setdefault(l, deque(maxlen=10)).append(0)

        oos = [r for r in rows if int(r["tourney_date"]) // 10000 == oos_year]
        ds = sorted(int(r["tourney_date"]) for r in oos)
        lo = "%04d-%02d-%02d" % (ds[0] // 10000, ds[0] // 100 % 100, ds[0] % 100)
        hi = "%04d-%02d-%02d" % (ds[-1] // 10000, ds[-1] // 100 % 100, ds[-1] % 100)
        out += ["", "## %s (out-of-sample %s to %s)" % (label, lo, hi), ""]
        for name, k in (("Higher tour rank wins", "rank"), ("Overall Elo favourite", "elo"),
                        ("Surface-blend Elo favourite (60/40)", "blend"),
                        ("Head-to-head record (2+ prior meetings)", "h2h"),
                        ("Last-10 form (5+ matches each)", "form"),
                        ("Elo + form blend (70/30)", "combo")):
            n, h = win[k + "n"], win[k]
            if n:
                wlo, whi = wilson(h / n, n)
                out.append("- %s: %s (N=%d, 95%% interval %s to %s)" % (name, pct(h / n), n, pct(wlo), pct(whi)))
        n, h = win["set1n"], win["set1"]
        if n: out.append("- Elo favourite takes set 1: %s (N=%d, 95%% interval %s to %s)"
                         % (pct(h / n), n, pct(wilson(h / n, n)[0]), pct(wilson(h / n, n)[1])))
        if per_surf:
            out.append("- Surface-blend Elo, match winner, by surface: " + ", ".join(
                "%s %s (N=%d)" % (s, pct(a / b2), b2) for s, (a, b2) in sorted(per_surf.items()) if b2))
        if cal:
            out.append("- Calibration of Elo favourite probability (bucket: predicted range, actual, N): " +
                ", ".join("%d-%d%%: %s (N=%d)" % (50 + 5 * b, 55 + 5 * b, pct(a / c), c)
                          for b, (a, c) in sorted(cal.items()) if c >= 30))
        if totals:
            for thr in (21.5, 22.5):
                cnt = sum(1 for t in totals if t > thr)
                w3 = wilson(cnt / len(totals), len(totals))
                out.append("- Best-of-3 total games over %.1f: %s (N=%d, 95%% interval %s to %s)"
                           % (thr, pct(cnt / len(totals)), len(totals), pct(w3[0]), pct(w3[1])))
            out.append("- Total games median %d (N=%d completed best-of-3)" % (statistics.median(totals), len(totals)))

    out += ["", "## Validation gates for tennis prediction markets (proposal)",
      "",
      "A market ships only when, on a full out-of-sample season with the mirror",
      "archive refreshed, it clears its gate. In-sample results never count.",
      "",
      "- Match winner: beats the surface-blend Elo baseline by at least 1.5 points",
      "  with N of at least 1,000 and the 95% interval of the lift excluding zero.",
      "- Set-1 winner: same rule against the 62% baseline; small margins here are",
      "  expected, so the interval test does the work.",
      "- Games totals: needs calibrated pricing first (predicted over/under rates",
      "  within 2 points of actual across buckets) before any tip; base rates above",
      "  are descriptive only.",
      "- Every published figure keeps its N and window, and thin slices (N under",
      "  200) are never quoted on the site.",
      "- Refresh: rerun this script each time the archive updates; a market that",
      "  stops clearing its gate is retired, not defended."]
    doc = "\n".join(out) + "\n"
    os.makedirs("docs", exist_ok=True)
    with open("docs/tennis-backtest.md", "w", encoding="utf-8") as f:
        f.write(doc)
    print(doc)

if __name__ == "__main__":
    main()
