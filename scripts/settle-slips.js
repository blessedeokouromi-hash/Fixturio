// Settles tracked slips (data/slips.json) against real results.
// Two leg sources:
//  - Bot slips record their legs at booking time with kickoff dates; this
//    job grades them against the results feed's final scores (one request
//    per leg date, shared across slips).
//  - Community slips posted by members are read back from the bookmaker
//    through Fixturio's own slip reader (the same free server-verified read
//    used when the post was accepted) and settled from the bookmaker's own
//    leg statuses, re-read each run until every leg is decided. A code the
//    bookmaker no longer serves stays untracked. Nothing is guessed and no
//    result is ever invented: an unsettled slip stays pending.
const fs = require("fs");
const SITE = (process.env.SLIPS_SITE || "https://fixturio.vercel.app").replace(/\/+$/, "");
const KEY = process.env.API_FOOTBALL_KEY;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function load(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return fallback; }
}
function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }

// Bot legs carry the bot's canonical market and outcome labels.
function gradeLeg(leg, h, a) {
  const m = leg.m, o = leg.o;
  if (m === "1X2") {
    if (o === "Home") return h > a;
    if (o === "Draw") return h === a;
    if (o === "Away") return a > h;
  } else if (m === "Double chance") {
    if (o === "1X") return h >= a;
    if (o === "2X") return a >= h;
    if (o === "12") return h !== a;
  }
  return null;
}

const VOID = { PST: 1, CANC: 1, SUSP: 1, ABD: 1 };
const FIN = { FT: 1, AET: 1, PEN: 1, AWD: 1 };

function bkResult(st) {
  st = String(st || "").toUpperCase();
  if (/WON/.test(st)) return "won";
  if (/LOST/.test(st)) return "lost";
  if (/CUT|VOID|CANCEL|REFUND|RETURN/.test(st)) return "void";
  return "";
}

// The posts store the bookmaker's display name ("1xBet"); the slip reader
// wants its key ("onexbet"). Map once per run from the public bookmaker list.
let BKMAP = null;
async function bookieKey(name) {
  if (BKMAP === null) {
    try {
      const r = await fetch(SITE + "/api/mbc?action=bookies");
      const j = await r.json();
      const list = (j && (j.bookies || (j.data && j.data.bookies))) || [];
      BKMAP = {};
      list.forEach((b) => { if (b && b.name) BKMAP[String(b.name).toLowerCase()] = b.key; });
    } catch (e) { BKMAP = {}; }
  }
  const n = String(name || "").toLowerCase();
  return BKMAP[n] || n;
}

async function readSlip(code, bk) {
  try {
    const hd = { "Content-Type": "application/json" };
    const bot = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "");
    if (bot) hd["x-bot-key"] = bot;
    const r = await fetch(SITE + "/api/mbc", { method: "POST", headers: hd, body: JSON.stringify({ action: "view", code: code, bookmaker: await bookieKey(bk) }) });
    const j = await r.json();
    if (!j || j.error) {
      const det = j.detail && j.detail.error && j.detail.error.code;
      console.log("settle-slips: reader refused " + code + " (" + (j.left == null ? "" : j.left + " left; ") + (det || "no detail") + ")");
      return null;
    }
    const d = j.data || j;
    if (d && Array.isArray(d.selections) && d.selections.length) return d;
  } catch (e) {}
  return null;
}

function applyResult(s, legRes) {
  let won = 0, lost = 0, voided = 0, pending = 0;
  legRes.forEach((x) => { if (x.r === "won") won++; else if (x.r === "lost") lost++; else if (x.r === "void") voided++; else pending++; });
  let status = "pending";
  if (lost > 0) status = "lost";
  else if (pending === 0) status = won > 0 ? "won" : "void";
  const next = { status: status, legs: legRes, won: won, lost: lost, voided: voided, updated: new Date().toISOString() };
  if (status !== "pending") next.settled_at = next.updated;
  const prev = s.result || {};
  if (prev.status !== status || JSON.stringify(prev.legs || []) !== JSON.stringify(legRes)) { s.result = next; return true; }
  return false;
}

(async () => {
  const today = new Date().toISOString().slice(0, 10);
  const db = load("data/slips.json", null);
  if (!db || !Array.isArray(db.slips)) { console.log("settle-slips: no slips file"); return; }
  const byCode = {};
  db.slips.forEach((s) => { if (s && s.code) byCode[String(s.code).toUpperCase()] = s; });
  let changed = 0;

  // 1) Community backfill: slip posts not yet tracked get their legs read
  //    back from the bookmaker, so every posted slip can carry a record.
  let posts = null;
  try {
    const r = await fetch(SITE + "/api/community");
    const j = await r.json();
    posts = (j && (j.posts || (j.data && j.data.posts))) || null;
  } catch (e) {}
  if (Array.isArray(posts)) {
    for (const p of posts) {
      if (!p || (p.kind || "slip") !== "slip" || !p.code || !p.bk) continue;
      const code = String(p.code).toUpperCase();
      if (byCode[code]) { if (!byCode[code].uid && p.uid) { byCode[code].uid = p.uid; changed++; } continue; }
      const d = await readSlip(p.code, p.bk);
      if (!d) { console.log("settle-slips: " + code + " unreadable on " + p.bk + ", leaving untracked"); continue; }
      const legs = d.selections.map((s) => ({ h: s.home || "", a: s.away || "", ml: s.market || "", sel: s.selection || "", od: s.odds ? String(s.odds) : "", d: "", src: "bookmaker" }));
      const entry = { code: code, created: p.created || "", name: p.name || "Member", uid: p.uid || "", bk: p.bk || "", games: p.games || legs.length, odds: p.odds || d.total_odds || "", legs: legs, src: "community" };
      db.slips.push(entry); byCode[code] = entry; changed++;
      console.log("settle-slips: tracked community slip " + code + " (" + legs.length + " legs)");
      await sleep(1500);
    }
  } else {
    console.log("settle-slips: community feed unavailable this run");
  }

  // 2) Bot slips: grade dated legs against the results feed.
  const dated = db.slips.filter((s) => s.legs && s.legs.length && s.legs.some((l) => l.d) && (!s.result || s.result.status === "pending"));
  const dates = new Set();
  dated.forEach((s) => s.legs.forEach((l) => { if ((l.d || "") && l.d < today) dates.add(l.d); }));
  const fxByDate = {};
  for (const d of dates) {
    try {
      const r = await fetch("https://v3.football.api-sports.io/fixtures?date=" + d, { headers: { "x-apisports-key": KEY } });
      const j = await r.json();
      if ((j.errors && Object.keys(j.errors).length) || !j.response) {
        console.log("settle-slips: results unavailable for " + d + ": " + JSON.stringify(j.errors || {}).slice(0, 160));
        continue;
      }
      fxByDate[d] = j.response.filter((m) => FIN[m.fixture.status.short] || VOID[m.fixture.status.short]);
    } catch (e) { console.log("settle-slips: fetch failed for " + d + ": " + (e && e.message || e)); }
    if (dates.size > 1) await sleep(8000);
  }
  for (const s of dated) {
    const legRes = [];
    for (const l of s.legs) {
      if (!(l.d || "") || l.d >= today || !fxByDate[l.d]) { legRes.push({ r: "pending" }); continue; }
      const pool = fxByDate[l.d];
      const hn = norm(l.h), an = norm(l.a);
      let hit = null;
      for (const m of pool) { if (norm(m.teams.home.name) === hn && norm(m.teams.away.name) === an) { hit = m; break; } }
      if (!hit) for (const m of pool) {
        const fh = norm(m.teams.home.name), fa = norm(m.teams.away.name);
        if ((fh.indexOf(hn) >= 0 || hn.indexOf(fh) >= 0) && (fa.indexOf(an) >= 0 || an.indexOf(fa) >= 0)) { hit = m; break; }
      }
      if (!hit) { legRes.push({ r: "pending" }); continue; }
      const st = hit.fixture.status.short;
      if (VOID[st]) { legRes.push({ r: "void" }); continue; }
      if (!FIN[st]) { legRes.push({ r: "pending" }); continue; }
      const h = hit.goals.home, a = hit.goals.away;
      if (h == null || a == null) { legRes.push({ r: "pending" }); continue; }
      const g = gradeLeg(l, h, a);
      if (g === null) { legRes.push({ r: "pending" }); continue; }
      legRes.push({ r: g ? "won" : "lost", score: h + "-" + a });
    }
    if (applyResult(s, legRes)) changed++;
  }

  // 3) Community slips: settle from the bookmaker's own leg statuses.
  const comm = db.slips.filter((s) => s.src === "community" && s.legs && s.legs.length && (!s.result || s.result.status === "pending"));
  for (const s of comm) {
    const d = await readSlip(s.code, s.bk);
    if (!d) { console.log("settle-slips: " + s.code + " unreadable this run, keeping previous state"); continue; }
    const legRes = s.legs.map((l, i) => {
      const sel = d.selections[i] || {};
      const r0 = bkResult(sel.status);
      return r0 ? { r: r0, score: sel.score || "" } : { r: "pending" };
    });
    if (applyResult(s, legRes)) changed++;
    await sleep(1500);
  }

  if (changed) { db.updated = new Date().toISOString(); fs.writeFileSync("data/slips.json", JSON.stringify(db)); }
  console.log("settle-slips: " + changed + " update(s), " + db.slips.length + " slip(s) tracked");
})();
