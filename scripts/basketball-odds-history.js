// Appends the day's priced basketball odds (from the dated build file the
// picks build just wrote) plus the captured extra markets to an append-only
// odds history. Zero API calls. This is the training record that future
// spread, team-total and half-market models will be validated on; without it
// those markets can never be backtested.
const fs = require("fs");
const today = new Date().toISOString().slice(0, 10);
const SRC = "data/bb-" + today + ".json";
const OUT = "data/basketball-odds-history.json";

(async () => {
  fs.mkdirSync("data", { recursive: true });
  let src = null;
  try { src = JSON.parse(fs.readFileSync(SRC, "utf8")); } catch (e) {
    console.log("No basketball build file for " + today + "; nothing to record");
    return;
  }
  let out = { updated: null, n: 0, rows: [] };
  try { out = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch (e) {}
  out.rows = Array.isArray(out.rows) ? out.rows : [];
  const seen = new Set(out.rows.map((r) => r.d + "|" + r.gid + "|" + (r.market || "x")));
  let added = 0;
  (src.m || []).forEach((r) => {
    const key = today + "|" + r.game_id + "|" + r.market;
    if (seen.has(key)) return;
    seen.add(key);
    out.rows.push({ d: today, gid: r.game_id, lg: r.league, h: r.h, a: r.a, market: r.market, odd: r.odd, prob: r.probability });
    added++;
  });
  (src.x || []).forEach((x) => {
    const key = today + "|" + x.game_id + "|x";
    if (seen.has(key)) return;
    seen.add(key);
    out.rows.push({ d: today, gid: x.game_id, lg: x.league, h: x.home, a: x.away, market: "x", hc: x.hc, tt: x.tt, fh: x.fh, fq: x.fq });
    added++;
  });
  out.n = out.rows.length;
  out.updated = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log("Basketball odds history: +" + added + " rows for " + today + ", store now " + out.n + " rows");
})().catch((e) => { console.error("Basketball odds history failed: " + (e && e.message ? e.message : e)); process.exit(1); });
