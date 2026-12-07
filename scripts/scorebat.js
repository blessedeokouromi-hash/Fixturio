// Builds highlights.json from the ScoreBat Video API (v3 free feed).
// The API token stays in the build environment (SCOREBAT_TOKEN secret):
// it is never written into the JSON or committed to the repository.
// Visitors only ever read the static highlights.json file, so the site
// makes zero per-visitor calls to ScoreBat. Upgrading the plan later
// only means putting a new token in the same secret.
const fs = require("fs");
const crypto = require("crypto");
const supa = require("../lib/supa");

const FEED_URL = "https://www.scorebat.com/video-api/v3/free-feed/";
const KEEP_DAYS = 21; // highlights older than ~3 weeks are not useful on the page

// Competitions treated as "popular" for the Popular matches section.
const POPULAR = ["premier league", "champions league", "europa league", "conference league",
  "la liga", "laliga", "serie a", "bundesliga", "ligue 1", "eredivisie", "liga portugal",
  "mls", "saudi", "world cup", "european championship", "copa libertadores", "fa cup",
  "carabao", "efl cup", "copa del rey", "dfb pokal", "supercopa", "community shield", "mexico: liga bbva mx"];

function norm(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 :.-]/g, " ").replace(/\s+/g, " ").trim();
}

function vidId(title, date) {
  return "sb-" + crypto.createHash("sha1").update(String(title) + "|" + String(date)).digest("hex").slice(0, 10);
}

// ScoreBat delivers embed codes as small HTML snippets. Keep only the src of
// the iframe so our player can render a clean, responsive embed of theirs.
function embedSrc(embedHtml) {
  const m = String(embedHtml || "").match(/src=['"]([^'"]+)['"]/i);
  return m ? m[1] : "";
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

(async () => {
  const meta = { provider: "scorebat", plan: "free-feed", fetched_at: new Date().toISOString(), error: null };
  let items = [];
  const token = process.env.SCOREBAT_TOKEN || "";
  if (!token) {
    meta.error = "SCOREBAT_TOKEN is not set in the build environment.";
    console.log(meta.error);
  } else {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 20000);
      const r = await fetch(FEED_URL + "?token=" + encodeURIComponent(token), { signal: ctl.signal });
      clearTimeout(t);
      const body = await r.text();
      if (!r.ok) {
        meta.error = "ScoreBat API returned HTTP " + r.status + (body.slice(0, 200) || "");
        console.log(meta.error);
      } else {
        const d = JSON.parse(body);
        const raw = (d && d.response) || [];
        const cutoff = Date.now() - KEEP_DAYS * 86400000;
        raw.forEach(it => {
          const title = String(it.title || "").trim();
          const date = String(it.date || it.matchdate || "");
          const ts = date ? Date.parse(date.replace(" ", "T").replace(/(\+0000)$/, "Z")) : 0;
          if (!title || !ts || ts < cutoff) return;
          const vlist = Array.isArray(it.videos) ? it.videos : [];
          const embed = embedSrc(vlist.length ? vlist[0].embed : "");
          if (!embed) return;
          const comp = it.competition && it.competition.name ? String(it.competition.name) : "";
          const teams = [];
          if (it.side1 && it.side1.name) teams.push(String(it.side1.name));
          if (it.side2 && it.side2.name) teams.push(String(it.side2.name));
          if (!teams.length) {
            const parts = title.split(/\s+-\s+/);
            if (parts.length === 2) teams.push(parts[0].trim(), parts[1].trim());
          }
          const isGoals = /goal/i.test(vlist.map(v => v.title).join(" ") + " " + title);
          items.push({
            id: vidId(title, date),
            title: title,
            teams: teams,
            competition: comp,
            date: date,
            ts: ts,
            thumb: it.thumbnail || "",
            embed: embed,
            kind: isGoals ? "goals" : "highlights",
            popular: POPULAR.some(p => norm(comp).includes(p))
          });
        });
        items.sort((a, b) => b.ts - a.ts);
        console.log("ScoreBat: " + items.length + " videos kept of " + raw.length + " returned");
      }
    } catch (e) {
      meta.error = "ScoreBat API request failed: " + (e && e.message ? e.message : String(e));
      console.log(meta.error);
    }
  }

  const admin = await adminVideoConfig();
  const hide = new Set(admin.hidden.concat(admin.broken));
  const feat = new Set(admin.featured);
  items = items.filter(v => !hide.has(v.id));
  items.forEach(v => { if (feat.has(v.id)) v.featured = true; });

  const out = Object.assign({ generated: new Date().toISOString(), count: items.length }, meta, { items: items });
  fs.writeFileSync("highlights.json", JSON.stringify(out));
  console.log("Saved highlights.json: " + items.length + " videos" + (meta.error ? " (feed error)" : ""));
})();
