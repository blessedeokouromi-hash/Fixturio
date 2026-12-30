// One-off probe: BigBalls day slice + what stat fields a match row carries.
const BASE = "https://api.bigballsdata.com/v1";
const KEY = process.env.BIGBALLS_KEY;
const date = process.argv[2] || new Date().toISOString().slice(0, 10);
(async () => {
  const r = await fetch(BASE + "/matches?sport=football&date=" + date, {
    headers: { Authorization: "Bearer " + KEY }, signal: AbortSignal.timeout(15000),
  });
  const d = await r.json().catch(() => null);
  const rows = (d && d.data) || [];
  console.log("day slice rows:", rows.length);
  if (!rows.length) { console.log("no rows"); return; }
  const m = rows[0];
  console.log("row keys:", Object.keys(m).join(","));
  console.log("sample:", JSON.stringify(m).slice(0, 1500));
  // try a per-match detail endpoint for stats
  const id = m.id || m.match_id;
  for (const path of ["/matches/" + id, "/matches/" + id + "/statistics", "/matches/" + id + "/stats"]) {
    try {
      const r2 = await fetch(BASE + path, { headers: { Authorization: "Bearer " + KEY }, signal: AbortSignal.timeout(10000) });
      const t = await r2.text();
      console.log(path, "->", r2.status, t.slice(0, 300));
    } catch (e) { console.log(path, "ERR", e.message); }
  }
})().catch((e) => { console.log("ERR", e.message); });
