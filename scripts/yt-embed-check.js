// Flags clips that YouTube blocks from embedding (rights-holder claim) so the
// site shows a clean "can't play here" card instead of YouTube's error box.
// Detection reads the real embed page (exactly what an <iframe> gets) and looks
// for its UNPLAYABLE markers. Runs in daily.yml after the video feeds are built.
// No API key, no quota. A canary (a known blocked clip) must be detected before
// anything is written, so a throttled run can never mislabel clips. Flags are
// only ever set, never cleared, so one bad run cannot undo good data.
const fs = require("fs");

const UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36";
const MARKERS = ["UNPLAYABLE", "blocked it from display", "Embedding disabled by the video owner"];
const CANARY = "6kxiTQhYCzk"; // Malaga 0-6 Barcelona, embed-blocked by LaLiga (confirmed Dec 13)
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function walk(obj, out) {
  if (Array.isArray(obj)) { obj.forEach(x => walk(x, out)); return; }
  if (!obj || typeof obj !== "object") return;
  let vid = null;
  if (typeof obj.embed === "string") {
    const m = obj.embed.match(/youtube\.com\/embed\/([A-Za-z0-9_-]{11})/);
    if (m) vid = m[1];
  }
  if (!vid && typeof obj.id === "string" && /^[A-Za-z0-9_-]{11}$/.test(obj.id) && typeof obj.title === "string") vid = obj.id;
  if (vid) out.push({ obj: obj, vid: vid });
  Object.keys(obj).forEach(k => walk(obj[k], out));
}

async function check(id) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 20000);
      const r = await fetch("https://www.youtube.com/embed/" + id + "?enablejsapi=1", { headers: { "user-agent": UA }, signal: ctl.signal });
      clearTimeout(t);
      const body = await r.text();
      return MARKERS.some(m => body.includes(m));
    } catch (e) { await sleep(1500); }
  }
  return null; // unknown: leave any existing flag untouched
}

(async () => {
  let canary = null;
  for (let i = 0; i < 3 && canary !== true; i++) {
    canary = await check(CANARY);
    if (canary !== true) await sleep(20000);
  }
  if (canary !== true) { console.log("canary not detected (throttled); no flags written"); return; }
  for (const f of ["highlights.json", "videos.json"]) {
    if (!fs.existsSync(f)) continue;
    let data;
    try { data = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { console.log(f + ": unreadable, skipped"); continue; }
    const cands = [];
    walk(data, cands);
    const uniq = [];
    cands.forEach(c => { if (uniq.indexOf(c.vid) < 0) uniq.push(c.vid); });
    const res = {};
    for (const id of uniq) {
      const v = await check(id);
      if (v !== null) res[id] = v;
      await sleep(250);
    }
    let flagged = 0;
    for (const c of cands) {
      if (res[c.vid] === true) { if (!c.obj.blocked) flagged++; c.obj.blocked = true; }
    }
    fs.writeFileSync(f, JSON.stringify(data));
    console.log(f + ": " + uniq.length + " clips, " + Object.values(res).filter(Boolean).length + " blocked, " + flagged + " newly flagged");
  }
})();
