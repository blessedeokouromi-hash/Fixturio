// Patches data/basketball.json's game rows (the m array) with fresh status,
// final scores and quarter splits straight from a games API response, so one
// live refresh freshens the whole day's page at no extra API cost. Never
// guesses: anything the API does not report is left exactly as it was.
const fs = require("fs");

function qArr(t) {
  if (!t) return null;
  const q = [t.quarter_1, t.quarter_2, t.quarter_3, t.quarter_4];
  if (t.over_time != null) q.push(t.over_time);
  return q.some((x) => x != null) ? q : null;
}

function patchPicksFile(file, allGames, today) {
  let d;
  try { d = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return { changed: 0, reason: "unreadable" }; }
  if (!d || d.date !== today || !Array.isArray(d.m)) return { changed: 0, reason: "not today's file" };
  const byId = new Map(allGames.map((g) => [String(g.id), g]));
  let changed = 0;
  d.m.forEach((row) => {
    const g = byId.get(String(row.game_id));
    if (!g) return;
    let touched = false;
    if (g.status && row.status !== g.status) { row.status = g.status; touched = true; }
    if (g.sh != null && row.sc_h !== g.sh) { row.sc_h = g.sh; touched = true; }
    if (g.sa != null && row.sc_a !== g.sa) { row.sc_a = g.sa; touched = true; }
    if (g.qh || g.qa) {
      const qs = { h: g.qh || [null, null, null, null], a: g.qa || [null, null, null, null] };
      if (JSON.stringify(row.qs || null) !== JSON.stringify(qs)) { row.qs = qs; touched = true; }
    }
    if (touched) changed++;
  });
  if (changed) { try { fs.writeFileSync(file, JSON.stringify(d)); } catch (e) { return { changed: 0, reason: "write failed" }; } }
  return { changed };
}

module.exports = { patchPicksFile, qArr };
