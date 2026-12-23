// One-call probe: does the free plan return per-quarter scores for the prior
// season (2024-2025)? Prints the raw scores block of the first finished game
// so the quarter capture can be sized before any backfill runs.
const KEY = process.env.BASKETBALL_KEY;
const HOST = "https://v1.basketball.api-sports.io";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  if (!KEY) { console.log("no key"); return; }
  const rem = { v: null };
  for (const q of ["league=132&season=2024-2025", "league=132&season=2024"]) {
    const r = await fetch(HOST + "/games?" + q, { headers: { "x-apisports-key": KEY } });
    rem.v = parseInt(r.headers.get("x-ratelimit-remaining") || "", 10);
    const d = await r.json();
    const rows = d.response || [];
    const fin = rows.filter((g) => g.scores && g.scores.home && g.scores.home.total != null);
    console.log("QUERY " + q + " -> " + rows.length + " games, " + fin.length + " with totals, quota left " + rem.v);
    const s = fin[0];
    if (s) console.log("SAMPLE scores: " + JSON.stringify(s.scores).slice(0, 400) + " | date " + s.date);
    let withQ = 0;
    for (const g of fin) {
      const sc = g.scores;
      if (sc.home.quarter_1 != null && sc.away.quarter_1 != null) withQ++;
    }
    console.log("games with quarter_1 present: " + withQ + "/" + fin.length);
    await sleep(8000);
  }
})().catch((e) => { console.error("probe failed: " + e.message); process.exit(1); });
