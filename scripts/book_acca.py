#!/usr/bin/env python3
# Fixturio Bot: book the "Acca of the day" through /api/mbc and attach its
# 1xBet booking code to daily.json so the acca card can show it.
# Runs in bot.yml right after bot_post.py, so the Top 10 slip keeps credit
# priority (book costs 2 upstream credits; resolve is free).
# Rules: idempotent (skips when daily.json already carries today's code);
# every leg must resolve exactly and bookable, or nothing is booked and no
# code is shown; a leg that has already kicked off is never booked.
import json, os, re, sys, time, subprocess
import urllib.request, urllib.error
from datetime import datetime, timezone

SITE = (os.environ.get("FIXTURIO_URL") or "https://fixturio.vercel.app").rstrip("/")
KEY = (os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or "").strip()
DRY = os.environ.get("BOOK_ACCA_DRY", "").strip() not in ("", "0")

if not KEY:
    print("acca: service key missing, skipping"); sys.exit(0)

def utcnow(): return datetime.now(timezone.utc)

try:
    d = json.load(open("daily.json"))
except Exception as e:
    print("acca: no daily.json readable:", str(e)[:120]); sys.exit(0)

if str(d.get("date")) != utcnow().strftime("%Y-%m-%d"):
    print("acca: daily.json is for", d.get("date"), "not today; skipping"); sys.exit(0)

acca = d.get("acca") or {}
legs = acca.get("legs") or []
if acca.get("code") or acca.get("booked"):
    print("acca: today's acca already carries a code (%s), skipping" % (acca.get("code") or "")); sys.exit(0)
if not legs or len(legs) < 2:
    print("acca: no usable acca today, skipping"); sys.exit(0)

MK = {
    "home win": ("1X2", "Home"), "draw": ("1X2", "Draw"), "away win": ("1X2", "Away"),
    "double chance 1x (home or draw)": ("Double Chance", "1X"),
    "double chance x2 (away or draw)": ("Double Chance", "2X"),
    "double chance 12 (no draw)": ("Double Chance", "12"),
    "both teams to score": ("Both Teams To Score", "Yes"),
    "both teams not to score": ("Both Teams To Score", "No"),
}

def pick_of(leg):
    home, _, away = str(leg.get("match") or "").partition(" vs ")
    home, away = home.strip(), away.strip()
    if not home or not away: return None
    m = str(leg.get("market") or "").strip()
    k = m.lower()
    base = {"home_team": home, "away_team": away}
    if k in MK:
        base["market"], base["outcome"] = MK[k]; return base
    mv = re.match(r"^(over|under) ([0-9.]+) corners?$", k)
    if mv:
        # Corner legs map to Corners Total (football:full:corners:total:any,
        # resolved exact+bookable on 1xBet and SportyBet, live check Dec 13);
        # they must be caught before the generic over/under goals branch.
        base["market"], base["outcome"], base["line"] = "Corners Total", mv.group(1).capitalize(), mv.group(2)
        return base
    mv = re.match(r"^(over|under) ([0-9.]+)", k)
    if mv:
        base["market"], base["outcome"], base["line"] = "Over/Under", mv.group(1).capitalize(), mv.group(2)
        return base
    return None

picks = []
for leg in legs:
    p = pick_of(leg)
    if not p:
        print("acca: cannot map leg %s (%s) to a bookmaker market, skipping booking"
              % (leg.get("match"), leg.get("market"))); sys.exit(0)
    picks.append(p)

# A leg whose kickoff has passed can no longer be booked pre-match.
now = utcnow()
for leg in legs:
    try: ko = datetime.fromisoformat(str(leg.get("kickoff")).replace("Z", "+00:00"))
    except Exception: continue
    if ko <= now:
        print("acca: leg %s kicked off at %s already, no booking today" % (leg.get("match"), leg.get("kickoff")))
        sys.exit(0)

def call_bot(payload):
    data = json.dumps(payload).encode()
    for attempt in range(2):
        req = urllib.request.Request(SITE + "/api/mbc", data=data, method="POST",
            headers={"Content-Type": "application/json", "x-bot-key": KEY})
        try:
            with urllib.request.urlopen(req, timeout=150) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            try: err = json.load(e)
            except Exception: err = {}
            print("acca: attempt %d failed %s %s" % (attempt + 1, e.code, json.dumps(err)[:160]))
            if err.get("quota"): return {"__quota__": True}
            time.sleep(8)
        except Exception as e:
            print("acca: attempt %d failed %s" % (attempt + 1, str(e)[:120])); time.sleep(8)
    return None

# 1) resolve every leg (free, 0 credits)
res = call_bot({"action": "resolve", "bookmaker": "onexbet", "picks": picks})
if res is None or res.get("__quota__"):
    print("acca: resolve unavailable, no booking"); sys.exit(0)
rd = res.get("data") if isinstance(res.get("data"), dict) else res
rps = rd.get("picks") if isinstance(rd, dict) else None
if not isinstance(rps, list) or len(rps) != len(picks):
    print("acca: resolve returned %s picks for %s legs, no booking" % (len(rps) if isinstance(rps, list) else "no", len(picks)))
    sys.exit(0)
ok = all(p.get("bookable") is True and p.get("confidence") == "exact" for p in rps)
plan = rd.get("plan_id") if isinstance(rd, dict) else None
if not ok or not plan:
    print("acca: legs did not all resolve exact+bookable (plan=%s), no booking" % (plan or "none")); sys.exit(0)

if DRY:
    print("acca: DRY run, all %d legs resolved exact+bookable (plan %s). Not booking." % (len(picks), plan))
    sys.exit(0)

# 2) book the exact acca (2 credits)
res2 = call_bot({"action": "book", "bookmaker": "onexbet", "plan_id": plan})
if res2 is None or res2.get("__quota__"):
    print("acca: booking unavailable, no code stored"); sys.exit(0)
rd2 = res2.get("data") if isinstance(res2.get("data"), dict) else res2
code = str((rd2.get("code") if isinstance(rd2, dict) else "") or "")
fails = rd2.get("failures") or [] if isinstance(rd2, dict) else []
if not code or fails:
    print("acca: booking incomplete (code=%s failures=%s), no code stored"
          % (code or "none", json.dumps(fails)[:160])); sys.exit(0)

acca["code"] = code
acca["bk"] = "1xBet"
acca["booked"] = utcnow().isoformat()
d["acca"] = acca
with open("daily.json", "w") as f:
    json.dump(d, f, separators=(",", ":"))
print("acca: booked %s (total odds %s), stored in daily.json" % (code, rd2.get("total_odds")))

for cmd in (["git", "add", "daily.json"],
            ["git", "commit", "-m", "Acca of the day: attach 1xBet booking code %s" % code],
            ["git", "pull", "--rebase", "origin", "main"],
            ["git", "push", "origin", "HEAD:main"]):
    r = subprocess.run(cmd, capture_output=True, text=True)
    out = (r.stdout + r.stderr).strip().replace("\n", " | ")
    print("acca: %s -> rc=%s %s" % (" ".join(cmd[1:2] + cmd[2:3]), r.returncode, out[:200]))
    if r.returncode != 0 and cmd[1] in ("add", "commit"):
        print("acca: git step failed, stopping"); sys.exit(1)
