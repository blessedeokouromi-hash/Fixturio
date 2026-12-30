// One-off probe v2: half-time data and team shots. Print the list row's own
// score/linescore fields, then a covered (Premier League) match's
// /statistics sub-resource shape.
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
  const j = await get("/matches?date=2026-12-29&limit=200");
  const rows = j.data || j.matches || (Array.isArray(j) ? j : []);
  console.log("list rows:", rows.length);
  const fin = rows.find((r) => String(r.status) === "FT");
  if (fin) {
    console.log("ROW KEYS:", Object.keys(fin).join(","));
    console.log("ROW score:", JSON.stringify(fin.score).slice(0, 300));
    console.log("ROW linescore:", JSON.stringify(fin.linescore).slice(0, 500));
  }
  const pl = rows.find((r) => String(r.status) === "FT" && /premier/i.test(String(r.league && r.league.name || "")));
  console.log("premier pick:", pl ? (pl.home && pl.home.name) + " v " + (pl.away && pl.away.name) : "none");
  if (pl) {
    const st = await get("/matches/" + pl.id + "/statistics");
    console.log("STATS TYPE:", Array.isArray(st) ? "array" : typeof st, "len:", (st.data || st || []).length);
    const arr = Array.isArray(st) ? st : (st.data || []);
    const flat = JSON.stringify(arr).slice(0, 1800);
    console.log("STATS RAW:", flat);
  }
})().catch((e) => { console.log("FAILED: " + e.message); });
