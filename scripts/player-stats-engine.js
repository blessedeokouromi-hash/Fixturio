// Folds data/store-player.json into data/player-stats.json: per-player
// averages over the banked matches and a per-team player index so match
// pages can show each squad's watched players. Every figure carries its
// sample size; a player seen once shows n=1, never a smoothed fiction.
const fs = require("fs");
(async () => {
  let store = {};
  try { store = JSON.parse(fs.readFileSync("data/store-player.json", "utf8")); } catch (e) { console.log("store unreadable"); process.exit(0); }
  const recs = Object.values(store.players || {});
  const byId = {};
  for (const r of recs) {
    if (!r || !r.playerId) continue;
    const k = String(r.playerId);
    if (!byId[k]) byId[k] = { playerId: r.playerId, name: r.name, pos: r.pos, matches: [] };
    byId[k].matches.push(r);
    // keep the most frequent name/team
  }
  const out = { generated: new Date().toISOString(), players: {}, teams: {} };
  for (const k of Object.keys(byId)) {
    const p = byId[k];
    p.matches.sort((a, b) => (a.date < b.date ? 1 : -1));
    const nameCount = {};
    for (const m of p.matches) nameCount[m.name] = (nameCount[m.name] || 0) + 1;
    p.name = Object.entries(nameCount).sort((a, b) => b[1] - a[1])[0][0];
    const last5 = p.matches.slice(0, 5);
    const avg = (arr, f) => {
      const v = arr.map((m) => m[f]).filter((x) => x != null);
      return { n: v.length, avg: v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : null };
    };
    const stats = {};
    for (const f of ["shots", "sot", "yellow", "red", "goals", "assists", "passes", "passes_key", "duels", "tackles"]) stats[f] = avg(last5, f);
    const ratings = last5.map((m) => m.rating).filter((x) => x != null);
    stats.rating = { n: ratings.length, avg: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 100) / 100 : null };
    out.players[k] = { name: p.name, pos: p.pos, team: p.matches[0].team, n: p.matches.length, last5_dates: last5.map((m) => m.date), stats };
    const tk = p.matches[0].team;
    if (!out.teams[tk]) out.teams[tk] = [];
    out.teams[tk].push({ id: k, name: p.name, pos: p.pos, n: p.matches.length, minutes: p.matches.reduce((a, b) => a + (b.min || 0), 0) });
  }
  for (const tk of Object.keys(out.teams)) {
    out.teams[tk].sort((a, b) => b.minutes - a.minutes);
    out.teams[tk] = out.teams[tk].slice(0, 15);
  }
  fs.writeFileSync("data/player-stats.json", JSON.stringify(out));
  fs.writeFileSync("player-stats.json", JSON.stringify(out));
  console.log("player-stats: " + Object.keys(out.players).length + " players across " + Object.keys(out.teams).length + " teams");
})();
