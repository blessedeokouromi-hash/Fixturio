// Normalized football-data layer for the Live Match Centre.
// Pure functions only: no fetch, no env, no state. Providers map their raw
// payloads into this shape (lib/bbs.js for the day list, api/live.js for
// match detail and standings), and the pages render only this shape, so no
// view depends on one provider's wording. Missing data stays missing: the
// layer returns null / N/A rather than inventing anything.
const LIVE_SHORTS = ["1H", "2H", "HT", "ET", "BT", "P", "LIVE"];
const DONE_SHORTS = ["FT", "AET", "PEN"];
const BAD_SHORTS = ["PST", "CANC", "ABD", "SUSP"];

// The internal status format every provider maps into. Labels are what the
// site shows; phase drives colours and grouping.
const STATUS_META = {
  NS:   { label: "Not started", phase: "pre" },
  "1H": { label: "First half", phase: "live" },
  HT:   { label: "Half-time", phase: "live" },
  "2H": { label: "Second half", phase: "live" },
  ET:   { label: "Extra time", phase: "live" },
  BT:   { label: "Break in extra time", phase: "live" },
  P:    { label: "Penalties", phase: "live" },
  LIVE: { label: "In play", phase: "live" },
  FT:   { label: "Full-time", phase: "done" },
  AET:  { label: "After extra time", phase: "done" },
  PEN:  { label: "Finished after penalties", phase: "done" },
  PST:  { label: "Postponed", phase: "bad" },
  CANC: { label: "Cancelled", phase: "bad" },
  ABD:  { label: "Abandoned", phase: "bad" },
  SUSP: { label: "Suspended", phase: "bad" }
};

function statusMeta(short) {
  const s = STATUS_META[short] ? short : "NS";
  const m = STATUS_META[s];
  return {
    short: s, label: m.label, phase: m.phase,
    live: m.phase === "live", done: m.phase === "done", bad: m.phase === "bad"
  };
}

// Which filter bucket a match belongs in. "other" (postponed / cancelled /
// suspended / abandoned) only shows under All; those are not finished and
// not upcoming, so they never pretend to be either.
function categoryOf(short) {
  if (LIVE_SHORTS.indexOf(short) >= 0) return "live";
  if (short === "ABD") return "other";
  if (DONE_SHORTS.indexOf(short) >= 0) return "finished";
  if (BAD_SHORTS.indexOf(short) >= 0) return "other";
  return "upcoming";
}

function nameKey(m) {
  const t = m && m.teams || {};
  const n = function (x) { return String((x && x.name) || "").toLowerCase().replace(/[^a-z]/g, ""); };
  return n(t.home) + "|" + n(t.away);
}

// Events: the provider returns an Envelope {data:[...]} (or data:null when
// nothing is covered). Shapes vary by source, so this reads every plausible
// field name and drops anything it cannot place. Deduped on the way out.
function normalizeEvents(env) {
  const rows = env && Array.isArray(env.data) ? env.data : [];
  const out = [];
  const seen = {};
  for (const e of rows) {
    if (!e || typeof e !== "object") continue;
    const rawType = String(e.type || e.type_key || e.event_type || e.kind || "").toLowerCase();
    if (!rawType) continue;
    const t = rawType.replace(/[\s-]+/g, "_");
    let kind = "other";
    if (t.indexOf("own") >= 0 && t.indexOf("goal") >= 0) kind = "goal";
    else if (t.indexOf("pen") >= 0 && t.indexOf("miss") >= 0) kind = "penmiss";
    else if (t.indexOf("pen") >= 0 && t.indexOf("goal") >= 0) kind = "goal";
    else if (t.indexOf("goal") >= 0 || t === "score" || t === "scores") kind = "goal";
    else if (t.indexOf("yellow") >= 0) kind = "yellow";
    else if (t.indexOf("red") >= 0 && t.indexOf("card") >= 0) kind = "red";
    else if (t.indexOf("sub") >= 0 || t.indexOf("substitut") >= 0) kind = "sub";
    else if (t.indexOf("var") >= 0) kind = "var";
    else if (t.indexOf("kick") >= 0 || t === "period_start" || t === "start") kind = "kickoff";
    else if (t.indexOf("half") >= 0 && t.indexOf("time") >= 0) kind = "ht";
    else if (t.indexOf("full") >= 0 || t.indexOf("match_end") >= 0 || t.indexOf("game_end") >= 0) kind = "ft";
    if (kind === "other") continue; // only render what we can classify
    let minute = null;
    for (const c of [e.minute, e.elapsed, e.game_minute, e.time, e.clock]) {
      if (c == null) continue;
      const n = parseInt(String(c).replace(/[^0-9]/g, ""), 10);
      if (!isNaN(n)) { minute = n; break; }
    }
    let side = null;
    const sideRaw = String(e.team_side || e.side || "").toLowerCase();
    if (sideRaw.indexOf("home") >= 0) side = "home";
    else if (sideRaw.indexOf("away") >= 0) side = "away";
    const player = String(e.player || e.player_name || e.author || "").trim() || null;
    const detail = String(e.detail || e.description || e.comment || "").trim() || null;
    const key = [minute == null ? "" : minute, kind, side || "", player || ""].join("|");
    if (seen[key]) continue;
    seen[key] = 1;
    out.push({ minute, kind, side, player, detail });
  }
  out.sort(function (a, b) { return (a.minute == null ? 999 : a.minute) - (b.minute == null ? 999 : b.minute); });
  return out;
}

// Timeline markers derived from the match's own status data only: kick-off
// once the match is under way or over, half-time while it is at HT, and the
// final whistle for done matches. Nothing here is invented; when the status
// does not prove a marker, the marker is left out.
function statusMilestones(f) {
  const s = f && f.status ? statusMeta(f.status.short) : null;
  if (!s) return [];
  const out = [];
  const ko = (f.timestamp || 0) * 1000;
  const now = Date.now();
  if ((f.date || ko) && (s.live || s.done)) out.push({ minute: 0, kind: "kickoff" });
  if (f.status && f.status.short === "HT") out.push({ minute: 45, kind: "ht" });
  if (s.done) out.push({ minute: null, kind: "ft" });
  return out;
}

// Statistics: BBS returns {data:{home:{...},away:{...}}}. Values can be
// numbers or strings ("55%"). A stat missing on both sides is dropped; a
// stat missing on one side keeps null so the page shows N/A rather than 0.
const STAT_DEFS = [
  { keys: ["possession", "ball_possession"], label: "Possession", pct: true },
  { keys: ["shots", "total_shots"], label: "Total shots" },
  { keys: ["shots_on_target", "shots_on_goal", "on_target"], label: "Shots on target" },
  { keys: ["shots_off_target", "off_target"], label: "Shots off target" },
  { keys: ["corners"], label: "Corners" },
  { keys: ["fouls", "fouls_committed"], label: "Fouls" },
  { keys: ["yellow_cards", "yellows"], label: "Yellow cards" },
  { keys: ["red_cards", "reds"], label: "Red cards" },
  { keys: ["offsides"], label: "Offsides" },
  { keys: ["saves", "goalkeeper_saves"], label: "Saves" },
  { keys: ["pass_accuracy", "passes_accuracy", "pass_percentage"], label: "Pass accuracy", pct: true },
  { keys: ["passes", "total_passes"], label: "Passes" },
  { keys: ["xg", "expected_goals"], label: "Expected goals" }
];

function statValue(v) {
  if (v == null || v === "") return null;
  const s = String(v).trim();
  const n = parseFloat(s.replace(/[^0-9.]/g, ""));
  return isNaN(n) ? null : { raw: s, num: n };
}

function normalizeStatistics(env) {
  const d = env && env.data ? env.data : null;
  const h = (d && d.home) || {}, a = (d && d.away) || {};
  const pick = function (obj, keys) {
    for (const k of keys) {
      if (obj[k] != null && obj[k] !== "") return statValue(obj[k]);
    }
    return null;
  };
  const rows = [];
  for (const def of STAT_DEFS) {
    const hv = pick(h, def.keys), av = pick(a, def.keys);
    if (hv == null && av == null) continue;
    rows.push({ key: def.keys[0], label: def.label, home: hv, away: av, pct: !!def.pct });
  }
  return rows;
}

// Standings: BBS rows are rank/wins/ties/losses/games_played/points_for/
// points_against with a per-table updated_at. GD is computed, not invented.
function normalizeStandings(env) {
  const st = env && env.data && Array.isArray(env.data.standings) ? env.data.standings[0] : null;
  if (!st || !Array.isArray(st.rows)) return null;
  const rows = st.rows.map(function (r, i) {
    const p = parseInt(r.games_played, 10), w = parseInt(r.wins, 10), d = parseInt(r.ties, 10), l = parseInt(r.losses, 10);
    const gf = parseInt(r.points_for, 10), ga = parseInt(r.points_against, 10);
    const pts = (p != null && !isNaN(p) && !isNaN(w)) ? w * 3 + (isNaN(d) ? 0 : d) : null;
    return {
      pos: parseInt(r.rank, 10) || i + 1,
      team: r.team_name || "", logo: r.logo_url || "",
      played: isNaN(p) ? null : p, w: isNaN(w) ? null : w, d: isNaN(d) ? null : d, l: isNaN(l) ? null : l,
      gf: isNaN(gf) ? null : gf, ga: isNaN(ga) ? null : ga,
      gd: (!isNaN(gf) && !isNaN(ga)) ? gf - ga : null,
      pts: pts
    };
  });
  return { league: st.league_name || "", season: st.season || "", updated: st.updated_at || null, rows: rows };
}

// League codes the live provider covers for standings. The codes come from
// the provider's own /leagues list at request time; this map is just the
// display names we match against, kept small and visible.
const STANDINGS_LEAGUES = [
  { code: "epl", name: "English Premier League", short: "Premier League" },
  { code: "laliga", name: "La Liga", short: "La Liga" },
  { code: "bundesliga", name: "Bundesliga", short: "Bundesliga" },
  { code: "serie_a", name: "Serie A", short: "Serie A" },
  { code: "ligue1", name: "Ligue 1", short: "Ligue 1" },
  { code: "cl", name: "UEFA Champions League", short: "Champions League" },
  { code: "mls", name: "MLS", short: "MLS" }
];

function matchLeagueCode(leagueName) {
  const n = String(leagueName || "").toLowerCase();
  let best = null, bestScore = 0;
  for (const l of STANDINGS_LEAGUES) {
    const names = [l.name.toLowerCase(), l.short.toLowerCase(), l.code.replace(/_/g, " ")];
    for (const nm of names) {
      let score = 0;
      if (n === nm) score = 3;
      else if (nm && (n.indexOf(nm) >= 0 || nm.indexOf(n) >= 0) && n.length >= 6) score = 2;
      if (score > bestScore) { bestScore = score; best = l; }
    }
  }
  return best;
}

module.exports = {
  LIVE_SHORTS, DONE_SHORTS, BAD_SHORTS, STATUS_META,
  statusMeta, categoryOf, nameKey,
  normalizeEvents, statusMilestones, normalizeStatistics, normalizeStandings,
  STANDINGS_LEAGUES, matchLeagueCode
};
