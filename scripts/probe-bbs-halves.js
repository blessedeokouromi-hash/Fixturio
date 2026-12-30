// One-off probe v4: do finished rows carry per-half scores, and does a
// covered match's /statistics include team shots and shots on target?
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
  const fin = rows.filter((r) => String(r.status) === "finished");
  console.log("finished:", fin.length, "of", rows.length);
  let half = 0;
  for (const r of fin) if (r.linescore) half++;
  console.log("finished rows with linescore:", half);
  const withLS = fin.find((r) => r.linescore);
  console.log("SAMPLE linescore:", JSON.stringify(withLS ? withLS.linescore : null).slice(0, 500));
  console.log("SAMPLE score:", JSON.stringify(withLS ? withLS.score : null).slice(0, 300));
  console.log("SAMPLE league:", withLS && JSON.stringify(withLS.league).slice(0, 200));
  const big = fin.find((r) => /premier|serie|bundes|laliga|la liga|ligue|champions/i.test(JSON.stringify(r.league || {})));
  console.log("big pick:", big ? (big.home && (big.home.name || big.home)) + " v " + (big.away && (big.away.name || big.away)) : "none");
  if (big) {
    const st = await get("/matches/" + big.id + "/statistics");
    const arr = Array.isArray(st) ? st : (st.data || st || []);
    console.log("STATS len:", arr.length, "RAW:", JSON.stringify(arr).slice(0, 1400));
  }
})().catch((e) => { console.log("FAILED: " + e.message); });
