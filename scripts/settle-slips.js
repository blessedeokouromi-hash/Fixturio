// Settles tracked community slips (data/slips.json) against real results.
// The bot writes the slip's legs at post time; this job, running in the
// daily build, grades every leg against the actual final scores and stores
// the outcome back into the same file. One API request per leg date, shared
// across slips. Never guesses: a leg whose match cannot be found on its
// date stays unresolved and the slip stays pending until it can be settled.
// Postponed, cancelled, suspended and abandoned matches grade as void, the
// way bookmakers treat them.
const fs = require("fs");
const KEY = process.env.API_FOOTBALL_KEY;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function load(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return fallback; }
}
function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }

// The bot books 1X2 and double-chance legs only; grade them from (h, a).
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

(async () => {
  const today = new Date().toISOString().slice(0, 10);
  const db = load("data/slips.json", null);
  if (!db || !Array.isArray(db.slips)) { console.log("settle-slips: no slips file"); return; }
  const open = db.slips.filter((s) => s.legs && s.legs.length && (!s.result || s.result.status === "pending"));
  if (!open.length) { console.log("settle-slips: nothing to settle"); return; }
  const dates = new Set();
  open.forEach((s) => s.legs.forEach((l) => { if ((l.d || "") && l.d < today) dates.add(l.d); }));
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
  let touched = 0;
  for (const s of open) {
    const legRes = [];
    let won = 0, lost = 0, voided = 0, unknown = 0;
    for (const l of s.legs) {
      if (!(l.d || "") || l.d >= today) { legRes.push({ r: "pending" }); continue; }
      const pool = fxByDate[l.d];
      if (!pool) { legRes.push({ r: "pending" }); continue; }
      const hn = norm(l.h), an = norm(l.a);
      let hit = null;
      for (const m of pool) {
        if (norm(m.teams.home.name) === hn && norm(m.teams.away.name) === an) { hit = m; break; }
      }
      if (!hit) for (const m of pool) {
        const fh = norm(m.teams.home.name), fa = norm(m.teams.away.name);
        if ((fh.indexOf(hn) >= 0 || hn.indexOf(fh) >= 0) && (fa.indexOf(an) >= 0 || an.indexOf(fa) >= 0)) { hit = m; break; }
      }
      if (!hit) { legRes.push({ r: "pending" }); unknown++; continue; }
      const st = hit.fixture.status.short;
      if (VOID[st]) { legRes.push({ r: "void" }); voided++; continue; }
      if (!FIN[st]) { legRes.push({ r: "pending" }); continue; }
      const h = hit.goals.home, a = hit.goals.away;
      if (h == null || a == null) { legRes.push({ r: "pending" }); continue; }
      const g = gradeLeg(l, h, a);
      if (g === null) { legRes.push({ r: "pending" }); continue; }
      legRes.push({ r: g ? "won" : "lost", score: h + "-" + a });
      if (g) won++; else lost++;
    }
    // An accumulator is lost as soon as one leg loses; a slip with an
    // unresolved leg keeps pending until that leg can be settled.
    let status = "pending";
    if (lost > 0) status = "lost";
    else if (unknown === 0 && won + voided === s.legs.length) status = won > 0 ? "won" : "void";
    const next = { status, legs: legRes, won, lost, voided, updated: new Date().toISOString() };
    if (status !== "pending") next.settled_at = next.updated;
    const prev = s.result || {};
    if (prev.status !== status || JSON.stringify(prev.legs || []) !== JSON.stringify(legRes)) {
      s.result = next; touched++;
    }
  }
  if (touched) {
    db.updated = new Date().toISOString();
    fs.writeFileSync("data/slips.json", JSON.stringify(db));
  }
  console.log("settle-slips: " + touched + " slip(s) updated, " + open.length + " open");
})();
