// One-off probe: can BigBalls give us (1) per-half scores (for both-halves,
// highest-scoring-half and win-either-half markets) and (2) team-level shots
// and shots-on-target per finished match? Prints raw shapes only.
const KEY = process.env.BIGBALLS_KEY;
const BASE = "https://api.bigballsdata.com/v1";
const H = { Authorization: "Bearer " + KEY };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (p) => {
  const r = await fetch(BASE + p, { headers: H, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(p + " HTTP " + r.status);
  await sleep(700);
  return r.json();
};
(async () => {
  const j = await get("/matches?date=2026-12-29&limit=60");
  const rows = j.data || j.matches || (Array.isArray(j) ? j : []);
  console.log("list rows:", rows.length);
  const fin = rows.find((r) => String(r.status) === "FT") || rows[0];
  if (!fin) { console.log("no rows"); return; }
  console.log("picked:", fin.id, fin.home, "v", fin.away, fin.status);
  const m = await get("/matches/" + fin.id + "?fields=scores,statistics");
  console.log("SCORES RAW:", JSON.stringify(m.scores || {}).slice(0, 900));
  const st = m.statistics || {};
  console.log("STATS TYPE:", Array.isArray(st) ? "array" : typeof st);
  console.log("STATS RAW:", JSON.stringify(st).slice(0, 1600));
})().catch((e) => { console.log("FAILED: " + e.message); });
