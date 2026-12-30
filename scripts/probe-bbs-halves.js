// One-off probe v3: what status strings and score fields does the BigBalls
// day list actually carry, and does any finished row hold per-half scores?
const KEY = process.env.BIGBALLS_KEY;
const BASE = "https://api.bigballsdata.com/v1";
const H = { Authorization: "Bearer " + KEY };
const get = async (p) => {
  const r = await fetch(BASE + p, { headers: H, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(p + " HTTP " + r.status);
  return r.json();
};
(async () => {
  const j = await get("/matches?date=2026-12-29&limit=200");
  const rows = j.data || j.matches || (Array.isArray(j) ? j : []);
  console.log("list rows:", rows.length);
  const st = {};
  for (const r of rows) st[String(r.status)] = (st[String(r.status)] || 0) + 1;
  console.log("statuses:", JSON.stringify(st));
  const any = rows[0];
  if (any) {
    console.log("ROW KEYS:", Object.keys(any).join(","));
    console.log("ROW sample score/linescore:", JSON.stringify({ score: any.score, linescore: any.linescore, status: any.status }).slice(0, 600));
  }
})().catch((e) => { console.log("FAILED: " + e.message); });
