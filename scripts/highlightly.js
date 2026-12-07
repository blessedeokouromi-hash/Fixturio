// Builds highlights.json from the Highlightly Football API (https://highlightly.net).
// The API key stays in the build environment (HIGHLIGHTLY_KEY secret):
// it is never written into the JSON or committed to the repository.
// Visitors only ever read the static highlights.json file, so the site
// makes zero per-visitor calls to Highlightly. The free Basic plan allows
// 100 requests a day; this build spends about 7-10.
// Output shape is identical to the old ScoreBat build so video.html and the
// match-page Videos tab keep working unchanged.
const fs = require("fs");
const crypto = require("crypto");
const supa = require("../lib/supa");

const BASE = "https://soccer.highlightly.net";
const DAYS_BACK = 7; // one request per day, so the feed always has fresh clips
const KEEP_DAYS = 21; // highlights older than ~3 weeks are not useful on the page

// Competitions treated as "popular" for the Featured section.
const POPULAR = ["premier league", "champions league", "europa league", "conference league",
  "la liga", "laliga", "serie a", "bundesliga", "ligue 1", "eredivisie", "liga portugal",
  "mls", "saudi", "world cup", "european championship", "copa libertadores", "fa cup",
  "carabao", "efl cup", "copa del rey", "dfb pokal", "supercopa", "community shield",
  "mexico: liga bbva mx", "championship", "super lig", "superliga"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function norm(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 :.-]/g, " ").replace(/\s+/g, " ").trim();
}

function isoDay(offset) {
  const d = new Date(Date.now() - offset * 86400000);
  return d.toISOString().slice(0, 10);
}

function kindOf(category) {
  const c = String(category || "").toLowerCase();
  if (c === "goal-clip") return "goals";
  if (c === "match-highlights") return "highlights";
  return c || "highlights";
}

async function adminVideoConfig() {
  // Filters live in the admin_settings table (row 1, config.video) so the
  // admin dashboard can change them without a redeploy.
  const empty = { hidden: [], featured: [], broken: [] };
  try {
    if (!supa.configured()) return empty;
    const r = await supa.sbSelect("admin_settings", { select: "config", id: "eq.1", limit: "1" });
    const cfg = r.ok && Array.isArray(r.data) && r.data[0] ? r.data[0].config : null;
    const v = cfg && cfg.video && typeof cfg.video === "object" ? cfg.video : null;
    if (!v) return empty;
    const arr = (x) => Array.isArray(x) ? x.map(String) : [];
    return { hidden: arr(v.hidden), featured: arr(v.featured), broken: arr(v.broken) };
  } catch (e) {
    console.log("admin config read failed (continuing without filters)");
    return empty;
  }
}

async function fetchDay(key, day, meta) {
  let url = BASE + "/highlights?date=" + day + "&limit=40";
  const out = [];
  for (let offset = 0; offset < 400; offset += 40) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    let r;
    try {
      r = await fetch(url + "&offset=" + offset, { headers: { "x-rapidapi-key": key }, signal: ctl.signal });
    } catch (e) {
      clearTimeout(t);
      meta.error = "Highlightly request failed: " + (e && e.message ? e.message : String(e));
      break;
    }
    clearTimeout(t);
    if (r.status === 429 || r.status >= 500) {
      meta.error = "Highlightly responded HTTP " + r.status + " (daily cap or hiccup); kept what was already fetched.";
      break;
    }
    if (!r.ok) {
      meta.error = "Highlightly responded HTTP " + r.status;
      break;
    }
    const d = await r.json();
    const data = Array.isArray(d.data) ? d.data : [];
    out.push(...data);
    const total = d.pagination && typeof d.pagination.totalCount === "number" ? d.pagination.totalCount : data.length;
    if (d.pagination && d.pagination.plan) {
      meta.plan = d.pagination.plan.tier || meta.plan;
    }
    if (offset + data.length >= total || data.length === 0) break;
    await sleep(400);
  }
  return out;
}

(async () => {
  const meta = { provider: "highlightly", plan: "BASIC", fetched_at: new Date().toISOString(), error: null };
  let items = [];
  const key = process.env.HIGHLIGHTLY_KEY || "";
  if (!key) {
    meta.error = "HIGHLIGHTLY_KEY is not set in the build environment.";
    console.log(meta.error);
  } else {
    const byId = new Map();
    const cutoff = Date.now() - KEEP_DAYS * 86400000;
    for (let i = 0; i < DAYS_BACK; i++) {
      const day = isoDay(i);
      const raw = await fetchDay(key, day, meta);
      raw.forEach((it) => {
        const id = it && it.id != null ? String(it.id) : "";
        if (!id || byId.has(id)) return;
        const m = it.match || {};
        const title = String(it.title || "").trim();
        const date = String(m.date || "");
        const ts = date ? Date.parse(date) : 0;
        const embed = String(it.embedUrl || "");
        if (!title || !ts || ts < cutoff || !embed) return;
        const teams = [];
        if (m.homeTeam && m.homeTeam.name) teams.push(String(m.homeTeam.name));
        if (m.awayTeam && m.awayTeam.name) teams.push(String(m.awayTeam.name));
        const comp = m.league && m.league.name ? String(m.league.name) : "";
        byId.set(id, {
          id: "hl-" + id,
          title: title,
          teams: teams,
          competition: comp,
          date: date,
          ts: ts,
          thumb: String(it.imgUrl || ""),
          embed: embed,
          kind: kindOf(it.category),
          verified: String(it.type || "") === "VERIFIED",
          popular: POPULAR.some((p) => norm(comp).includes(p))
        });
      });
      await sleep(400);
    }
    items = [...byId.values()].sort((a, b) => b.ts - a.ts);
    console.log("Highlightly: " + items.length + " videos kept (last " + DAYS_BACK + " days)"
      + (meta.error ? "; note: " + meta.error : ""));
  }

  const admin = await adminVideoConfig();
  const hide = new Set(admin.hidden.concat(admin.broken));
  const feat = new Set(admin.featured);
  items = items.filter((v) => !hide.has(v.id));
  items.forEach((v) => { if (feat.has(v.id)) v.featured = true; });

  const out = Object.assign({ generated: new Date().toISOString(), count: items.length }, meta, { items: items });
  fs.writeFileSync("highlights.json", JSON.stringify(out));
  console.log("highlights.json written: " + out.count + " items, provider " + out.provider + ", plan " + out.plan);
})();
