// One-call odds introspection: prints every bet market the feed prices for
// one game (name + sample values), so extractor coverage stays evidence-based.
// Records the request in the shared budget ledger (odds category).
const budget = require("./bb-budget.js");
const KEY = process.env.BASKETBALL_KEY;
const HOST = "https://v1.basketball.api-sports.io";
(async () => {
  const gid = process.argv[2] || "519943";
  if (!KEY) { console.log("Basketball key missing."); process.exit(0); }
  if (!budget.charge("odds", 1, "bb-introspect.js", "/odds?game=" + gid)) { console.log("budget refused the introspection call"); process.exit(0); }
  const r = await fetch(HOST + "/odds?game=" + gid, { headers: { "x-apisports-key": KEY } });
  const d = await r.json();
  if (d.errors && Object.keys(d.errors).length) { console.log("API error " + JSON.stringify(d.errors).slice(0, 300)); process.exit(0); }
  const resp = d.response || [];
  console.log("games in response: " + resp.length);
  const counts = {}, samples = {};
  resp.forEach(g => (g.bookmakers || []).forEach(b => (b.bets || []).forEach(bt => {
    counts[bt.name] = (counts[bt.name] || 0) + 1;
    if (!samples[bt.name]) samples[bt.name] = JSON.stringify(bt.values).slice(0, 240);
  })));
  Object.keys(counts).sort().forEach(k => console.log(counts[k] + "x " + k + " :: " + samples[k]));
})();
