// One-off probe v5: soccer only. Do finished soccer rows carry per-half
// linescores, and does /statistics still expose team shots on target?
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
  const sports = {};
  for (const r of rows) sports[String(r.sport)] = (sports[String(r.sport)] || 0) + 1;
  console.log("sports:", JSON.stringify(sports));
  const fin = rows.filter((r) => String(r.status) === "finished" && /soccer|football/i.test(String(r.sport)));
  const withLS = fin.filter((r) => r.linescore);
  console.log("soccer finished:", fin.length, "with linescore:", withLS.length);
  const s = withLS[0] || fin[0];
  if (s) {
    console.log("SAMPLE league:", String(s.league && s.league.name || s.league));
    console.log("SAMPLE match:", (s.home && (s.home.name || s.home)) + " " + JSON.stringify(s.score));
    console.log("SAMPLE linescore:", JSON.stringify(s.linescore));
    const st = await get("/matches/" + s.id + "/statistics");
    const arr = Array.isArray(st) ? st : (st.data || st || []);
    console.log("STATS len:", arr.length, "RAW:", JSON.stringify(arr).slice(0, 1200));
  }
})().catch((e) => { console.log("FAILED: " + e.message); });
