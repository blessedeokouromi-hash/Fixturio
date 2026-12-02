// Unit tests for the Live Match Centre data layer (lib/football.js).
// Everything runs against mock provider payloads; no network, no keys, no
// real fixtures. Run: node tests/live.js
const fb = require("../lib/football");
let pass = 0, fail = 0;
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; }
  else { fail++; console.error("FAIL", name, "\n  got ", g, "\n  want", w); }
}
function ok(name, cond) { if (cond) pass++; else { fail++; console.error("FAIL", name); } }

// 1. Status map: every short the provider can send maps to a label + phase.
const WANT = {
  NS: ["Not started", "pre"], "1H": ["First half", "live"], HT: ["Half-time", "live"],
  "2H": ["Second half", "live"], ET: ["Extra time", "live"], BT: ["Break in extra time", "live"],
  P: ["Penalties", "live"], LIVE: ["In play", "live"], FT: ["Full-time", "done"],
  AET: ["After extra time", "done"], PEN: ["Finished after penalties", "done"],
  PST: ["Postponed", "bad"], CANC: ["Cancelled", "bad"], ABD: ["Abandoned", "bad"], SUSP: ["Suspended", "bad"]
};
for (const k of Object.keys(WANT)) {
  const m = fb.statusMeta(k);
  eq("status " + k, [m.label, m.phase], WANT[k]);
}
eq("unknown status falls back", fb.statusMeta("WEIRD").short, "NS");

// 2. Category buckets for the filters.
eq("live cat", fb.categoryOf("1H"), "live");
eq("ht cat", fb.categoryOf("HT"), "live");
eq("done cat", fb.categoryOf("FT"), "finished");
eq("aet cat", fb.categoryOf("AET"), "finished");
eq("upcoming cat", fb.categoryOf("NS"), "upcoming");
eq("postponed is not finished", fb.categoryOf("PST"), "other");
eq("abandoned is not finished", fb.categoryOf("ABD"), "other");

// 3. Events: normalization + dedupe (the same goal arriving twice stays one).
const evMock = { data: [
  { minute: 12, type: "goal", team_side: "home", player: "A. Player" },
  { minute: 12, type: "goal", team_side: "home", player: "A. Player" }, // duplicate
  { minute: 27, type: "yellow_card", team_side: "away", player: "B. Defender" },
  { minute: 45, type: "second_half_start" },                           // unclassifiable -> dropped
  { type: "goal", player: "No Minute" },                               // kept, minute unknown
  { minute: 66, type: "penalty_goal", team_side: "home", player: "C. Taker" },
  { minute: 80, type: "own_goal", team_side: "home", player: "D. Unlucky" }
]};
const ev = fb.normalizeEvents(evMock);
eq("events count", ev.length, 5);
eq("no duplicates", ev.filter(function (e) { return e.minute === 12; }).length, 1);
eq("sorted", ev.map(function (e) { return e.minute == null ? -1 : e.minute; }), [12, 27, 66, 80, -1]);
eq("own goal is a goal entry", ev[4].kind, "goal");
eq("penalty is a goal entry", ev[3].kind, "goal");

// 4. Events envelope with no coverage: empty list, never invented.
eq("empty events", fb.normalizeEvents({ data: [], meta: { coverage: false } }), []);
eq("null events", fb.normalizeEvents(null), []);

// 5. Timeline milestones come from real status only.
eq("milestones NS", fb.statusMilestones({ status: { short: "NS" }, timestamp: 1 }), []);
eq("milestones live", fb.statusMilestones({ status: { short: "1H" }, timestamp: 1 }).map(function (x) { return x.kind; }), ["kickoff"]);
eq("milestones ht", fb.statusMilestones({ status: { short: "HT" }, timestamp: 1 }).map(function (x) { return x.kind; }), ["kickoff", "ht"]);
eq("milestones ft", fb.statusMilestones({ status: { short: "FT" }, timestamp: 1 }).map(function (x) { return x.kind; }), ["kickoff", "ft"]);
eq("milestones pst", fb.statusMilestones({ status: { short: "PST" }, timestamp: 1 }), []);

// 6. Statistics: known keys normalize, missing sides stay null (N/A), rows
// missing on both sides are dropped.
const statsMock = { data: {
  home: { possession: "58%", total_shots: 14, shots_on_target: 6, corners: 7, fouls: null },
  away: { possession: "42%", total_shots: 9, shots_on_target: null, corners: 3 }
}};
const st = fb.normalizeStatistics(statsMock);
eq("stats rows", st.map(function (r) { return r.label; }), ["Possession", "Total shots", "Shots on target", "Corners"]);
eq("possession values", [st[0].home.num, st[0].away.num], [58, 42]);
eq("missing away stays null", st[2].away, null);
eq("both-missing dropped", st.some(function (r) { return r.label === "Fouls"; }), false);
eq("no stats -> empty", fb.normalizeStatistics({ data: { home: null, away: null } }), []);

// 7. Standings: provider rows map to pos/club/P/W/D/L/GF/GA/GD/Pts.
const sdMock = { data: { standings: [{ league_name: "EPL", season: "2026-27", updated_at: "2026-12-02T17:12:48Z", rows: [
  { rank: 1, team_name: "Arsenal", logo_url: "https://x/a.png", games_played: 12, wins: 9, ties: 2, losses: 1, points_for: 19, points_against: 9 },
  { rank: 2, team_name: "Manchester City", logo_url: "", games_played: 12, wins: 7, ties: 2, losses: 3, points_for: 24, points_against: 16 }
]}]}};
const sd = fb.normalizeStandings(sdMock);
eq("standings rows", sd.rows.length, 2);
eq("arsenal gd", sd.rows[0].gd, 10);
eq("arsenal pts", sd.rows[0].pts, 29);
eq("city gd", sd.rows[1].gd, 8);
ok("logo kept", sd.rows[0].logo.indexOf("https://") === 0);
eq("no standings", fb.normalizeStandings({ data: { standings: [] } }), null);

// 8. League name -> code matching for standings.
eq("epl name", fb.matchLeagueCode("English Premier League").code, "epl");
eq("epl short", fb.matchLeagueCode("Premier League").code, "epl");
eq("laliga", fb.matchLeagueCode("La Liga").code, "laliga");
eq("cl", fb.matchLeagueCode("UEFA Champions League").code, "cl");
eq("nigerian league not covered", fb.matchLeagueCode("Nigeria Professional League"), null);

// 9. nameKey stability for id resolution.
eq("namekey", fb.nameKey({ teams: { home: { name: "Real Sociedad" }, away: { name: "Real Madrid" } } }), "realsociedad|realmadrid");

console.log("tests/live.js: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
