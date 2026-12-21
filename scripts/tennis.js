// Tennis daily build. Powered by api-tennis.com (server-side key from the
// API_TENNIS_KEY secret; the provider name never appears on the site).
// Stage 1: scores and fixtures only. No odds, no probabilities, no invented
// values: a missing score or time stays missing on the page.
// Writes data/tennis.json (today) and data/tn-<date>.json so the page can
// browse previous days, same pattern as football and basketball.
// Budget: 1 get_fixtures call + 1 get_livescore call per run. MOCK=1 writes
// to /tmp on sample data and never touches the repo.
const fs = require("fs");
const KEY = process.env.API_TENNIS_KEY;
const HOST = "https://api.api-tennis.com/tennis/";
const TZ = "Africa/Lagos";
const MOCK = process.env.MOCK === "1";
const OUT = MOCK ? "/tmp/tennis.json" : "data/tennis.json";
const dated = (o) => { const p = MOCK ? "/tmp/tn-" + o.date + ".json" : "data/tn-" + o.date + ".json"; try { fs.writeFileSync(p, JSON.stringify(o)); } catch (e) {} };
const lagosDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

function shift(date, days) { const d = new Date(date + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
function tierOf(t) {
  const s = String(t || "");
  if (/^ATP\b/i.test(s)) return "ATP";
  if (/^WTA\b/i.test(s)) return "WTA";
  if (/Challenger/i.test(s)) return "Challenger";
  if (/\bITF\b/i.test(s) || /\bItf\b/i.test(s)) return "ITF";
  if (/Exhibition/i.test(s)) return "Exhibition";
  return "Other";
}
function row(e) {
  return {
    id: e.event_key, date: e.event_date || "", time: e.event_time || "",
    p1: e.event_first_player || "", p2: e.event_second_player || "",
    k1: e.first_player_key || null, k2: e.second_player_key || null,
    tour: String(e.tournament_name || "").trim(), round: e.tournament_round || "",
    tier: tierOf(e.event_type_type), type: /Doubles/i.test(String(e.event_type_type || "")) ? "Doubles" : "Singles",
    status: e.event_status || "", sets: e.event_final_result || "",
    games: e.event_game_result || "", serve: e.event_serve || "",
    live: e.event_live === "1" || e.event_live === 1, winner: e.event_winner || "",
    pbp: Array.isArray(e.pointbypoint) && e.pointbypoint.length > 0
  };
}
let nCalls = 0;
async function call(method, params) {
  if (!KEY) { console.log("Tennis key missing; skipping the build."); process.exit(0); }
  if (++nCalls > 3) throw new Error("tennis call cap reached");
  const q = new URLSearchParams(Object.assign({ method: method, APIkey: KEY, timezone: TZ }, params || {}));
  const r = await fetch(HOST + "?" + q.toString());
  const d = await r.json();
  if (process.env.TENNIS_DEBUG) console.log("  call " + method + " status=" + r.status + " result=" + (Array.isArray(d.result) ? d.result.length : JSON.stringify(d.result)) + " url=" + q.toString().replace(KEY, "KEY").slice(0, 120));
  if (d && String(d.error) === "1" && Array.isArray(d.result)) throw new Error("api rejected " + method + ": " + JSON.stringify(d.result).slice(0, 200));
  return d && d.result != null ? d.result : [];
}
function sample() {
  const e = (id, p1, p2, tour, tier, status, sets, time, live, winner) => ({ event_key: id, event_date: lagosDate(), event_time: time, event_first_player: p1, first_player_key: id * 3, event_second_player: p2, second_player_key: id * 3 + 1, event_final_result: sets, event_game_result: "-", event_serve: live ? "First Player" : "", event_winner: winner, event_status: status, event_type_type: tier, tournament_name: tour, tournament_round: tour + " - QF", tournament_season: "2026", event_live: live ? "1" : "0", pointbypoint: [] });
  return [
    e(901, "Carlos Alcaraz", "Jannik Sinner", "Exhibition - Abu Dhabi", "Exhibition Men", "Finished", "2 - 0", "16:00", 0, "First Player"),
    e(902, "Iga Swiatek", "Coco Gauff", "United Cup", "WTA", "In Progress", "1 - 1", "18:30", 1, ""),
    e(903, "Taylor Fritz", "Alex de Minaur", "United Cup", "ATP", "Scheduled", "", "03:00", 0, ""),
    e(904, "Player A", "Player B", "ITF M15 Monastir", "Itf Men Singles", "Scheduled", "", "11:00", 0, "")
  ];
}
async function main() {
  const date = lagosDate();
  const start = shift(date, -1), stop = shift(date, 2);
  const fx = MOCK ? sample() : await call("get_fixtures", { date_start: start, date_stop: stop });
  let lives = [];
  if (!MOCK) { try { lives = await call("get_livescore", {}); } catch (e) { console.log("livescore unavailable this run:", String(e).slice(0, 120)); } }
  const rows = [];
  (Array.isArray(fx) ? fx : []).forEach(e => { if (e && e.event_key != null) rows.push(row(e)); });
  const byId = new Map(); rows.forEach(r => byId.set(String(r.id), r));
  (Array.isArray(lives) ? lives : []).forEach(e => {
    if (!e || e.event_key == null) return;
    const hit = byId.get(String(e.event_key));
    if (hit) {
      if (e.event_final_result) hit.sets = e.event_final_result;
      if (e.event_status) hit.status = e.event_status;
      if (e.event_game_result) hit.games = e.event_game_result;
      if (e.event_serve) hit.serve = e.event_serve;
      hit.live = true;
    } else rows.push(row(e));
  });
  const byDay = {};
  rows.forEach(r => { (byDay[r.date] = byDay[r.date] || []).push(r); });
  const dayKeys = Object.keys(byDay).sort();
  dayKeys.forEach(d => {
    const rowsD = byDay[d].sort((a, b) => (a.tour + a.time).localeCompare(b.tour + b.time) || String(a.id).localeCompare(String(b.id)));
    const tiers = {}; rowsD.forEach(r => { tiers[r.tier] = (tiers[r.tier] || 0) + 1; });
    const out = { date: d, generated: new Date().toISOString(), source: "build", n: rowsD.length, tiers: tiers, live: rowsD.filter(r => r.live).map(r => r.id), m: rowsD };
    if (MOCK) { out.m = rowsD.filter(r => r.date === date); out.n = out.m.length; }
    try { fs.writeFileSync(d === date ? OUT : (MOCK ? "/tmp/tn-" + d + ".json" : "data/tn-" + d + ".json"), JSON.stringify(out)); } catch (e) {}
  });
  const today = byDay[date] || [];
  const tiers = {}; today.forEach(r => { tiers[r.tier] = (tiers[r.tier] || 0) + 1; });
  fs.writeFileSync(OUT, JSON.stringify({ date: date, generated: new Date().toISOString(), source: "build", n: today.length, tiers: tiers, live: today.filter(r => r.live).map(r => r.id), m: today }));
  if (!MOCK) { try { require("./tennis-elo.js").daily(__dirname + "/.."); } catch (e) { console.log("Elo step skipped: " + String(e).slice(0, 120)); } }
  const summ = dayKeys.map(d => d + ": " + (byDay[d] || []).length).join(", ");
  console.log("Tennis build (" + dayKeys.length + " days: " + summ + "). Live now: " + rows.filter(r => r.live).length + ".");
}
main().catch(e => { console.log("Tennis build failed:", String(e).slice(0, 300)); process.exit(1); });
