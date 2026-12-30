// Fills missing half-time scores in teamdata.json. Oldest incomplete day
// first, one provider call per day, capped per run so every free quota stays
// safe. A half-time score is written only when the provider's full-time score
// matches the stored row exactly.
// Sources, tried in order for each day:
//   1. api-sports fixtures (the historical source; currently suspended, so it
//      usually errors out and the script falls through)
//   2. KickoffAPI fixtures by date (fresh quota at the overnight build; the
//      half-time field is read defensively and simply yields nothing if the
//      plan does not return one).
const fs = require("fs");
const API_KEY = process.env.API_FOOTBALL_KEY;
const KO_KEY = process.env.KICKOFF_KEY;
if (!API_KEY && !KO_KEY) { console.error("no backfill source key set"); process.exit(0); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function apiSports(path) {
  const r = await fetch("https://v3.football.api-sports.io" + path, { headers: { "x-apisports-key": API_KEY } });
  const d = await r.json();
  await sleep(7000);
  return d;
}
async function kickoff(path) {
  const r = await fetch("https://api.kickoffapi.com/api/v2" + path, { headers: { "x-api-key": KO_KEY } });
  if (r.status === 429) throw new Error("kickoff rate limited");
  const d = await r.json();
  await sleep(2500);
  return d;
}

function normName(s) { let t = String(s || ""); try { t = t.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); } catch (e) {} return t.toLowerCase().replace(/[^a-z]/g, ""); }

// Pull a full-time + half-time pair out of a fixture in either provider's shape.
function pairOf(f) {
  if (!f || !f.score) return null;
  const s = f.score;
  const ft = s.fulltime || s;
  const ht = s.halftime || s.half_time || s.ht || null;
  if (!ft || ft.home == null || ft.away == null) return null;
  if (!ht || ht.home == null || ht.away == null) return null;
  return [ht.home, ht.away, ft.home, ft.away];
}

async function fetchDay(src, d) {
  if (src === "apisports") {
    const res = await apiSports("/fixtures?date=" + d + "&status=FT");
    if (res.errors && Object.keys(res.errors).length) throw new Error("apisports: " + JSON.stringify(res.errors).slice(0, 120));
    const rows = res.response || [];
    return rows.filter((f) => pairOf(f)).map((f) => ({ f, p: pairOf(f) }));
  }
  const res = await kickoff("/fixtures?date=" + d + "&limit=500");
  const rows = (res && res.response) || (res && res.data) || [];
  return rows.filter((f) => pairOf(f)).map((f) => ({ f, p: pairOf(f) }));
}

function keyOf(f, src) {
  const t = f.teams || {};
  return [normName(f.league && (f.league.name || f.league)), normName(t.home && t.home.name), normName(t.away && t.away.name)].join("|");
}

(async () => {
  const db = JSON.parse(fs.readFileSync("teamdata.json", "utf8"));
  const days = Object.keys(db.days).sort();
  const sources = [];
  if (API_KEY) sources.push("apisports");
  if (KO_KEY) sources.push("kickoff");
  let filled = 0, calls = { apisports: 0, kickoff: 0 };
  const CAPS = { apisports: 8, kickoff: 6 };
  const dead = {};
  for (const d of days) {
    const rows = db.days[d] || [];
    if (!rows.length) continue;
    if (rows.every((r) => r[5] != null && r[6] != null)) continue;
    if (sources.every((s) => calls[s] >= CAPS[s] || dead[s])) { console.log("call caps reached at " + d); break; }
    let dF = 0, tried = 0;
    for (const src of sources) {
      if (calls[src] >= CAPS[src] || dead[src]) continue;
      tried++;
      try {
        const hits = await fetchDay(src, d);
        calls[src]++;
        const by = {};
        for (const { f, p } of hits) by[keyOf(f, src)] = p;
        rows.forEach((r) => {
          if (r[5] != null && r[6] != null) return;
          const k = [normName(r[0]), normName(r[1]), normName(r[2])].join("|");
          const hit = by[k];
          if (hit && hit[2] === r[3] && hit[3] === r[4]) { if (r.length === 5) r.push(hit[0], hit[1]); else { r[5] = hit[0]; r[6] = hit[1]; } filled++; dF++; }
        });
        if (dF > 0) break;
      } catch (e) {
        calls[src]++;
        const msg = String(e.message || e);
        console.log("skip " + d + " via " + src + ": " + msg);
        if (/rate limit/i.test(msg)) break;
        if (src === "apisports" && /subscription|suspended|plan|key/i.test(msg)) dead[src] = true;
      }
    }
    console.log(d + ": " + dF + " filled (total " + filled + ")");
    if (!tried) { console.log("no source with calls left; stopping"); break; }
  }
  fs.writeFileSync("teamdata.json", JSON.stringify(db));
  console.log("DONE: filled " + filled + " half-time scores, calls: " + JSON.stringify(calls));
})();
