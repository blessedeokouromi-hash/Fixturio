#!/usr/bin/env python3
# Fixturio Bot: the daily 10-leg 1xBet slip, posted to the community board.
# Runs in bot.yml (daily 00:40 UTC + manual dispatch), after the nightly
# build has pushed its fresh daily.json.
# Steps: read daily.json (repo root) -> take each match's highest-probability
# market (1X2 or double chance) -> resolve candidates against 1xBet through
# /api/mbc with the bot key (0 upstream credits) -> book the top 10 exact legs (2 credits) ->
# insert the slip into Supabase community_posts. Idempotent: skips if a
# "Fixturio Bot" post already exists for today. No fabricated data: only
# matches and prices the bet-code service actually resolved and booked.
import json, os, sys, time, secrets, string
import urllib.request, urllib.error, urllib.parse
from datetime import datetime, timezone

SITE = os.environ.get("FIXTURIO_URL", "https://fixturio.vercel.app")
BOT_NAME = "Fixturio Bot"
BOT_UID = "e9e2addc-eeaa-4462-9916-37662cce9ac3"  # Fixturio owner's community uid (house account)
NOTE = "Fixturio Bot: 10 model picks from today's engine. Estimates, not promises. 18+"
AFF_URL = "https://refpa-65760.com/L?tag=d_6390619m_1599c_&site=6390619&ad=1599"
TARGET = 10
CHUNK = 8

def utcnow(): return datetime.now(timezone.utc)
def day_start(): return utcnow().replace(hour=0, minute=0, second=0, microsecond=0).isoformat()

SUPA_URL = (os.environ.get("SUPABASE_URL") or "").rstrip("/")
SUPA_KEY = (os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or "").strip()
if not SUPA_URL or not SUPA_KEY:
    print("bot: Supabase env missing, skipping"); sys.exit(0)

def supa(method, path, body=None):
    req = urllib.request.Request(SUPA_URL + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"apikey": SUPA_KEY, "Authorization": "Bearer " + SUPA_KEY,
                 "Content-Type": "application/json", "Prefer": "return=minimal"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.status, r.read()

# 5) insert the community post (columns match community_posts exactly)
def insert_post(code, games, odds):
    row = {"id": "".join(secrets.choice(string.ascii_lowercase + string.digits) for _ in range(16)),
           "uid": BOT_UID,  # community_posts.uid is NOT NULL; the bot posts under the house account
           "name": BOT_NAME, "code": code, "games": games, "odds": round(odds, 2),
           "note": NOTE, "bk": "1xBet", "likes": [], "reports": 0,
           "created": utcnow().isoformat()}
    try:
        st, body2 = supa("POST", "/rest/v1/community_posts", row)
        if st in (200, 201):
            print("bot: post inserted", row["id"]); return True
        print("bot: insert status", st, body2[:160]); return False
    except urllib.error.HTTPError as e:
        try: print("bot: insert failed:", e.read()[:200])
        except Exception: print("bot: insert failed", e.code)
        return False

# 1) idempotence: already posted today?
try:
    st, body = supa("GET", "/rest/v1/community_posts?name=eq." + urllib.parse.quote(BOT_NAME)
                    + "&created=gte." + urllib.parse.quote(day_start()) + "&select=id&limit=1")
    if st == 200 and json.loads(body or b"[]"):
        print("bot: post for today already exists, skipping"); sys.exit(0)
except Exception as e:
    print("bot: idempotence check failed (continuing):", str(e)[:120])

POST_CODE = os.environ.get("BOT_POST_CODE", "").strip()
if POST_CODE:
    # Re-post an already-booked code (e.g. the first insert failed after
    # booking): no resolve, no book, no new credits.
    try: tot = float(os.environ.get("BOT_POST_ODDS", "") or 0)
    except Exception: tot = 0.0
    try: games = max(1, int(os.environ.get("BOT_POST_GAMES", "") or 10))
    except Exception: games = 10
    print("bot: re-posting booked %s (%d legs, odds %.2f), no new booking" % (POST_CODE, games, tot))
    sys.exit(0 if insert_post(POST_CODE, games, tot) else 1)

# 2) candidates from today's daily.json
try:
    d = json.load(open("daily.json"))
except Exception as e:
    print("bot: no daily.json readable:", str(e)[:120]); sys.exit(0)
if str(d.get("date")) != utcnow().strftime("%Y-%m-%d"):
    print("bot: daily.json is for", d.get("date"), "not today; skipping"); sys.exit(0)

SINGLE = {"Home win": ("1X2", "Home"), "Draw": ("1X2", "Draw"), "Away win": ("1X2", "Away")}
DCKEY = {"1X": "1X", "X2": "2X", "12": "12"}

def best_market(m):
    out = []
    for x in m.get("markets") or []:
        if x.get("kind") == "single" and x.get("market") in SINGLE:
            mk, oc = SINGLE[x["market"]]
            try: out.append((float(x.get("prob") or 0), mk, oc))
            except Exception: pass
        elif x.get("kind") == "dc":
            oc = str(x.get("outcome") or "")
            key = oc if oc in DCKEY else None
            if not key:
                t = str(x.get("market") or "")
                if "1X (" in t: key = "1X"
                elif "X2 (" in t: key = "X2"
                elif "12 (" in t: key = "12"
            if key:
                try: out.append((float(x.get("prob") or 0), "Double chance", DCKEY[key]))
                except Exception: pass
    out.sort(key=lambda t: -t[0])
    return out[0] if out else None

cands = []
for m in d.get("matches") or []:
    b = best_market(m)
    if b:
        cands.append({"prob": b[0], "home_team": m.get("home"), "away_team": m.get("away"),
                      "market": b[1], "outcome": b[2], "date": str(m.get("kickoff") or "")[:10]})
cands.sort(key=lambda c: -c["prob"])
print("bot: %d candidate matches" % len(cands))
if not cands: sys.exit(0)

def call_bot(payload):
    data = json.dumps(payload).encode()
    for attempt in range(2):
        req = urllib.request.Request(SITE + "/api/mbc", data=data, method="POST",
            headers={"Content-Type": "application/json", "x-bot-key": SUPA_KEY})
        try:
            with urllib.request.urlopen(req, timeout=150) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            try: err = json.load(e)
            except Exception: err = {}
            print("bot: attempt %d failed %s %s" % (attempt + 1, e.code, json.dumps(err)[:160]))
            time.sleep(8)
        except Exception as e:
            print("bot: attempt %d failed %s" % (attempt + 1, str(e)[:120]))
            time.sleep(8)
    return None

def picks_of(res):
    if not isinstance(res, dict): return []
    d = res.get("data") if isinstance(res.get("data"), dict) else res
    ps = d.get("picks")
    if not isinstance(ps, list) and isinstance(d.get("summary"), dict): ps = d["summary"].get("picks")
    return ps if isinstance(ps, list) else []

def wire(res, pool):
    # keep each resolved pick's model probability by matching on home team
    prob = {c["home_team"]: c["prob"] for c in pool}
    out = []
    for p in res:
        if p.get("bookable") is True and p.get("confidence") == "exact":
            h = (p.get("event") or {}).get("home") or p.get("requested", "").split(" vs ")[0]
            best = None
            for name, pv in prob.items():
                hn = name.lower()
                if hn in h.lower() or h.lower() in hn:
                    if best is None or pv > best[1]: best = (name, pv)
            out.append({"pick": {"home_team": h,
                                 "away_team": (p.get("event") or {}).get("away") or p.get("requested", "").split(" vs ")[-1],
                                 "market": (p.get("market") or {}).get("canonical"),
                                 "outcome": (p.get("outcome") or {}).get("canonical")},
                        "prob": best[1] if best else 0.0})
    return out

def canon_mkt(v):
    v = str(v or "").lower()
    if "1x2" in v or "winner" in v: return "1X2"
    if "double" in v: return "Double chance"
    return str(v or "")

def canon_out(v):
    v = str(v or "").lower()
    if v in ("home", "draw", "away"): return v.capitalize()
    return str(v or "")

def save_slip(code, games, tot, legrows):
    # Slip legs live in the repo (data/slips.json), not Supabase: the daily
    # build grades them against real results and the community page reads
    # the file straight off the static deployment. No fabricated data.
    path = "data/slips.json"
    try: db = json.load(open(path))
    except Exception: db = {}
    slips = db.get("slips") if isinstance(db, dict) and isinstance(db.get("slips"), list) else []
    slips = [x for x in slips if x.get("code") != code]
    slips.append({"code": code, "created": utcnow().isoformat(), "name": BOT_NAME,
                  "odds": round(tot, 2), "games": games, "bk": "1xBet", "legs": legrows})
    db["updated"] = utcnow().isoformat(); db["slips"] = slips[-200:]
    json.dump(db, open(path, "w"))
    print("bot: saved %d legs for %s" % (len(legrows), code))

def leg_meta(leg, cands, bps):
    # date from our own candidate list, per-leg odds from the booking response
    h = str(leg["pick"]["home_team"] or ""); hl = h.lower()
    date = ""
    for c in cands:
        n = str(c.get("home_team") or "").lower()
        if n and (n in hl or hl in n):
            date = c.get("date") or ""; break
    od = None
    for p in bps or []:
        bh = str(((p.get("event") or {}).get("home")) or "").lower()
        if bh and (bh in hl or hl in bh):
            try: od = float((p.get("outcome") or {}).get("odds"))
            except Exception: od = None
            break
    return date, od

# 3) resolve candidates in chunks (free), keep exact bookable legs
legs, seen = [], set()
for i in range(0, len(cands), CHUNK):
    if len(legs) >= TARGET: break
    chunk = cands[i:i + CHUNK]
    res = call_bot({"action": "resolve", "bookmaker": "onexbet",
                    "picks": [{k: v for k, v in c.items() if k != "prob"} for c in chunk]})
    if res is None: continue
    legs.extend(x for x in wire(picks_of(res), chunk) if x["prob"])
seen = set()
uniq = []
for x in sorted(legs, key=lambda x: -x["prob"]):
    k = (x["pick"]["home_team"], x["pick"]["outcome"])
    if k not in seen: seen.add(k); uniq.append(x)
legs = uniq
print("bot: %d bookable legs found" % len(legs))
if len(legs) < TARGET:
    print("bot: fewer than %d clean legs today, no post" % TARGET); sys.exit(0)
top = legs[:TARGET]

# 4) resolve the final 10 as one plan, then book it (2 credits)
res = call_bot({"action": "resolve", "bookmaker": "onexbet",
                "picks": [x["pick"] for x in top]})
if res is None: print("bot: final resolve failed, no post"); sys.exit(0)
final = wire(picks_of(res), [{"home_team": x["pick"]["home_team"], "prob": x["prob"]} for x in top])
rd = res.get("data") if isinstance(res.get("data"), dict) else res
plan = rd.get("plan_id") if isinstance(rd, dict) else None
if len(final) < TARGET or not plan:
    print("bot: final plan incomplete (%s legs, plan=%s), no post" % (len(final), plan or "none")); sys.exit(0)

res2 = call_bot({"action": "book", "bookmaker": "onexbet", "plan_id": plan})
if res2 is None: print("bot: booking failed, no post"); sys.exit(0)
rd2 = res2.get("data") if isinstance(res2.get("data"), dict) else res2
code = str((rd2.get("code") if isinstance(rd2, dict) else "") or "")
bps = rd2.get("picks") or [] if isinstance(rd2, dict) else []
fails = rd2.get("failures") or [] if isinstance(rd2, dict) else []
if not code or fails:
    print("bot: booking incomplete (code=%s failures=%s), no post" % (code or "none", json.dumps(fails)[:160])); sys.exit(0)
try: tot = float(rd2.get("total_odds"))
except Exception:
    tot = 1.0
    for p in bps:
        try: tot *= float((p.get("outcome") or {}).get("odds"))
        except Exception: pass
games = len(bps)
print("bot: booked %s (%d legs, odds %.2f)" % (code, games, tot))

try:
    legrows = []
    for lg in final:
        date, od = leg_meta(lg, cands, bps)
        row = {"h": lg["pick"]["home_team"], "a": lg["pick"]["away_team"],
               "m": canon_mkt(lg["pick"]["market"]), "o": canon_out(lg["pick"]["outcome"]),
               "pr": round(float(lg.get("prob") or 0), 3), "d": date}
        if od: row["od"] = od
        legrows.append(row)
    save_slip(code, games, tot, legrows)
except Exception as e:
    print("bot: slip save failed:", str(e)[:160])

insert_post(code, games, tot)
