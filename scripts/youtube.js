// Adds big-league highlights from the OFFICIAL league YouTube channels to
// highlights.json. These leagues (Premier League, LaLiga, Serie A,
// Bundesliga) sit outside Highlightly's free plan, but every league posts
// its own highlights on its own channel; their RSS feeds are free, keyless
// and uncapped. Videos play through YouTube's own embed only, which is the
// provider's own playback surface, so no footage is downloaded or hosted.
// Runs after scripts/highlightly.js in the daily build and merges into the
// same highlights.json (no per-visitor API calls anywhere).
const fs = require("fs");

const CHANNELS = [
  { comp: "Premier League", id: "UCG5qGWdu8nIRZqJ_GgDwQ-w" },
  { comp: "LaLiga", id: "UCTv-XvfzLX3i4IGWAm4sbmA" },
  { comp: "Serie A", id: "UCBJeMCIeLQos7wacox4hmLQ" },
  { comp: "Bundesliga", id: "UC6UL29enLNe4mqwTfAyeNuw" }
];

const KEEP_DAYS = 21;

// Non-match content the league channels publish between matchdays.
const SKIP = /press|conference|presser|interview|training|behind|vlog|tour\b|watch.?along|e-?sports|top 5|top 10|best of|goal of|skills|transfer|documentary|unfiltered|podcast|episode|q&a|fan|rueda de prensa|previa|entrevista|sorteo|palco/i;

function norm(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

function noise(s) {
  return /^(highlights?|extended|resumen( del partido)?|sintesis|summary|matchday\s*\d+.*|match ?day.*|round\s*\d+.*|all goals|goals?|golos|jornada\s*\d+.*|bundesliga|serie a|la ?liga|premier league|enilive|ea sports|2026\/27.*|2025\/26.*)$/i.test(String(s || "").trim());
}

function letters(s) {
  return (String(s || "").match(/[A-Za-z\u00C0-\u024F]/g) || []).length;
}

const ALIAS = {
  "wolves": "wolverhampton",
  "spurs": "tottenham",
  "man united": "manchester united",
  "man utd": "manchester united",
  "man city": "manchester city",
  "m gladbach": "borussia monchengladbach",
  "newcastle united": "newcastle",
  "west ham united": "west ham"
};

// One canonical pool name per parsed name, standings names first, fixture
// names second. Nothing is invented: only names already on file come back.
// Exact match first; then a token match where every meaningful word of the
// parsed name is a word of the pool name, so "BAYER LEVERKUSEN" maps to
// "bayer 04 leverkusen" while a short word like "INTER" can never drift
// onto a different club (internacional is not a token match for inter).
function teamCanon(name, poolMain, poolAlt) {
  const raw = norm(name);
  if (!raw || raw.length < 4) return null;
  const n = raw.replace(/^the /, "");
  const alias = ALIAS[n] ? norm(ALIAS[n]) : n;
  const toks = (s) => s.split(" ").filter((t) => t.length >= 4);
  for (const pool of [poolMain, poolAlt]) {
    for (const p of pool) {
      if (p === n || p === alias) return p;
    }
  }
  const pt = toks(n);
  const pt2 = toks(alias);
  for (const pool of [poolMain, poolAlt]) {
    for (const p of pool) {
      const qt = toks(p);
      if (pt.length && pt.every((t) => qt.includes(t))) return p;
      if (pt2.length && pt2.every((t) => qt.includes(t))) return p;
    }
  }
  return null;
}

const clean = (s) => String(s || "")
  .replace(/\s*\d+\s*[-\u2013]\s*\d+\s*$/, "")
  .replace(/\b(Highlights?|Extended|Resumen|Resumen del partido|Sintesis|Summary|Preview|Previa|En Directo|Full Match|Every Angle)\b/gi, "")
  .replace(/\s*\b(Matchday|Match Day|Giornata|Jornada|Round|Kola)\s*\d+.*$/i, "")
  .replace(/[\u2018\u2019']/g, " ")
  .replace(/[^A-Za-z0-9 .\-&\u00C0-\u024F]/g, " ")
  .replace(/\s+/g, " ")
  .trim();

// Pull a team pair out of a title, only from an explicit "A vs B", "A v B",
// "A 2-1 B" or "A - B" pattern inside one segment of the title (the big
// leagues use all four styles). A pair only sticks when BOTH names are
// found in the standings/fixtures name pool; the attached teams are those
// canonical pool names, never invented ones. A title with no valid pair
// simply ships without team filtering.
function parseTeams(title, poolMain, poolAlt) {
  const segments = String(title || "").split(/[|\u00b7]/).map((s) => s.trim()).filter(Boolean);
  for (const seg of segments) {
    const candidates = [];
    let m = seg.match(/^(.+?)\s+\bvs\b\.?\s*(.+)$/i);
    if (m) candidates.push([m[1], m[2]]);
    if (!candidates.length) {
      m = seg.match(/^(.+?)\s+\bv\b\.?\s*(.+)$/i);
      if (m) candidates.push([m[1], m[2]]);
    }
    if (!candidates.length) {
      m = seg.match(/^(.*?)\b(\d+)\s*[-\u2013]\s*(\d+)\b\s*(.*)$/);
      if (m && letters(m[1]) >= 3 && letters(m[4]) >= 3 && !noise(m[1]) && !noise(m[4])) {
        candidates.push([m[1], m[4]]);
      }
    }
    if (!candidates.length) {
      m = seg.match(/^(.{4,}?)\s*[-\u2013]\s*(.{4,})$/);
      if (m && letters(m[1]) >= 3 && letters(m[2]) >= 3 && !noise(m[1]) && !noise(m[2])) {
        candidates.push([m[1], m[2]]);
      }
    }
    for (const pair of candidates) {
      const a = clean(pair[0]);
      const b = clean(pair[1]);
      if (!a || !b || a.toLowerCase() === b.toLowerCase()) continue;
      const ca = teamCanon(a, poolMain, poolAlt);
      const cb = teamCanon(b, poolMain, poolAlt);
      if (ca && cb && ca !== cb) return [ca, cb];
    }
  }
  return [];
}

function unescape(t) {
  return String(t || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
}

async function fetchFeed(id) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch("https://www.youtube.com/feeds/videos.xml?channel_id=" + id, { signal: ctl.signal });
    if (!r.ok) return null;
    return await r.text();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(t);
  }
}

function parseFeed(xml, comp) {
  const out = [];
  const blocks = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
  for (const block of blocks) {
    const vid = (block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/) || [])[1];
    const title = unescape((block.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
    const published = (block.match(/<published>([^<]+)<\/published>/) || [])[1];
    const thumb = (block.match(/<media:thumbnail[^>]*url="([^"]+)"/) || [])[1];
    if (!vid || !title || !published) continue;
    out.push({ vid, title, published, thumb, comp });
  }
  return out;
}

async function adminVideoConfig() {
  const empty = { hidden: [], featured: [], broken: [] };
  try {
    const supa = require("../lib/supa");
    if (!supa.configured()) return empty;
    const r = await supa.sbSelect("admin_settings", { select: "config", id: "eq.1", limit: "1" });
    const cfg = r.ok && Array.isArray(r.data) && r.data[0] ? r.data[0].config : null;
    const v = cfg && cfg.video && typeof cfg.video === "object" ? cfg.video : null;
    if (!v) return empty;
    const arr = (x) => Array.isArray(x) ? x.map(String) : [];
    return { hidden: arr(v.hidden), featured: arr(v.featured), broken: arr(v.broken) };
  } catch (e) {
    return empty;
  }
}

(async () => {
  // Sanity pools for team names: the real names already on file. Standings
  // first (English canonical names for the big leagues), fixtures second.
  const poolMain = new Set();
  const poolAlt = new Set();
  try {
    const st = JSON.parse(fs.readFileSync("standings.json", "utf8"));
    (st.leagues || []).forEach((lg) => (lg.rows || []).forEach((row) => { if (row.t && row.t.n) poolMain.add(norm(row.t.n)); }));
  } catch (e) {}
  try {
    const al = JSON.parse(fs.readFileSync("all.json", "utf8"));
    Object.values(al.m || {}).forEach((mm) => (mm.nm || []).forEach((n) => poolAlt.add(norm(n))));
  } catch (e) {}

  const cutoff = Date.now() - KEEP_DAYS * 86400000;
  const fresh = [];
  for (const ch of CHANNELS) {
    const xml = await fetchFeed(ch.id);
    if (!xml) { console.log("YouTube RSS unavailable for " + ch.comp + " (skipped)"); continue; }
    fresh.push(...parseFeed(xml, ch.comp));
  }

  const existing = (() => {
    try { return JSON.parse(fs.readFileSync("highlights.json", "utf8")); } catch (e) { return null; }
  })();
  const base = existing && Array.isArray(existing.items) ? existing : null;
  const taken = new Set();
  (base ? base.items : []).forEach((it) => {
    const m = String(it.embed || "").match(/embed\/([A-Za-z0-9_-]{6,})/);
    if (m) taken.add(m[1]);
  });

  const added = [];
  fresh.forEach((it) => {
    if (taken.has(it.vid)) return;
    const ts = Date.parse(it.published);
    if (!ts || ts < cutoff) return;
    if (SKIP.test(it.title)) return;
    const teams = parseTeams(it.title, poolMain, poolAlt);
    const highlightWord = /highlight|resumen|sintesis|summary|golos/i.test(it.title);
    if (!teams.length && !highlightWord) return; // shorts and clips without match context
    taken.add(it.vid);
    const live = /refcam|watch ?along|full match|\blive\b/i.test(it.title);
    added.push({
      id: "yt-" + it.vid,
      title: it.title,
      teams: teams,
      competition: it.comp,
      date: it.published.slice(0, 10),
      ts: ts,
      thumb: it.thumb || ("https://i.ytimg.com/vi/" + it.vid + "/hqdefault.jpg"),
      embed: "https://www.youtube.com/embed/" + it.vid,
      kind: live ? "live-coverage" : "highlights",
      verified: true,
      popular: true
    });
  });
  console.log("YouTube official channels: " + added.length + " clips kept (last " + KEEP_DAYS + " days)");

  if (!base) {
    const out = {
      generated: new Date().toISOString(), count: added.length,
      provider: "youtube", plan: "official-channels", error: null, items: added
    };
    fs.writeFileSync("highlights.json", JSON.stringify(out));
    console.log("highlights.json written: " + out.count + " items (YouTube only; Highlightly produced nothing)");
    return;
  }

  const admin = await adminVideoConfig();
  const hide = new Set(admin.hidden.concat(admin.broken));
  const feat = new Set(admin.featured);
  let items = base.items.concat(added).sort((a, b) => b.ts - a.ts);
  items = items.filter((v) => !hide.has(v.id));
  items.forEach((v) => { if (feat.has(v.id)) v.featured = true; });
  // Carry over rights-holder embed-block flags from data/youtube-blocked.json so a
  // nightly rebuild cannot lose them before yt-embed-check re-detects.
  try {
    const known = new Set(JSON.parse(fs.readFileSync("data/youtube-blocked.json", "utf8")).ids || []);
    let re = 0;
    items.forEach((v) => {
      const m = (v.embed || "").match(/youtube\.com\/embed\/([A-Za-z0-9_-]{11})/);
      if (m && known.has(m[1])) { if (!v.blocked) re++; v.blocked = true; }
    });
    if (known.size) console.log("blocked-flag carryover: " + re + " newly re-applied (" + known.size + " known ids)");
  } catch (e) { /* no sidecar yet */ }
  const out = Object.assign({}, base, {
    generated: new Date().toISOString(),
    count: items.length,
    providers: ["highlightly", "youtube"],
    yt_count: added.length,
    items: items
  });
  fs.writeFileSync("highlights.json", JSON.stringify(out));
  console.log("highlights.json written: " + out.count + " items total (Highlightly " + base.items.length + " + YouTube official channels " + added.length + ")");
})();
