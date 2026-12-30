// One-off probe: does Highlightly /statistics/{matchId} give team-level
// stats (shots, shots on target, corners) for a finished match?
const fs = require("fs");
const KEY = process.env.HIGHLIGHTLY_KEY;
const BASE = "https://soccer.highlightly.net";
const H = { "x-rapidapi-key": KEY };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(path) {
  const r = await fetch(BASE + path, { headers: H, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error("HTTP " + r.status + " " + path);
  await sleep(400);
  return r.json();
}
(async () => {
  const d = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const j = await get("/matches?date=" + d + "&limit=100&offset=0");
  const rows = (j && j.data) || [];
  console.log("rows:", rows.length);
  const fin = rows.filter((x) => /finish/i.test(String((x.state && x.state.description) || "")));
  const pick = fin.find((x) => /championship|eredivisie|primeira/i.test(String((x.league && x.league.name) || ""))) || fin[0];
  if (!pick) { console.log("no finished match"); return; }
  console.log("picked:", pick.id, pick.homeTeam && pick.homeTeam.name, "v", pick.awayTeam && pick.awayTeam.name, "|", pick.league && pick.league.name);
  const st = await get("/statistics/" + pick.id);
  console.log("STATS TYPE:", Array.isArray(st) ? "array" : typeof st, Array.isArray(st) ? st.length : Object.keys(st).join(","));
  console.log("STATS RAW:", JSON.stringify(st).slice(0, 2000));
})().catch((e) => { console.log("FAILED: " + e.message); });
