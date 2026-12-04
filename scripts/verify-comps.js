// One-off: bind every LLIE registry slug to verified KickoffAPI league ids
// (the provider that feeds teamdata/all.json). Prints RESULT_JSON line.
const fs = require("fs"), https = require("https");
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
function get(path) {
  return new Promise((res, rej) => {
    https.get({ host: "api.kickoffapi.com", path: "/api/v2" + path, headers: { "x-api-key": process.env.KICKOFF_KEY } }, r => {
      let b = ""; r.on("data", d => b += d); r.on("end", () => { try { res(JSON.parse(b)); } catch (e) { rej(new Error("bad json " + b.slice(0, 80))); } });
    }).on("error", rej);
  });
}
(async () => {
  const reg = JSON.parse(fs.readFileSync("data/llie-competitions.json", "utf8"));
  const comps = reg.competitions || reg.comps || [];
  const byName = {};
  for (const date of ["2026-12-03", "2026-12-04"]) {
    let j; try { j = await get("/fixtures?date=" + date + "&limit=500"); } catch (e) { console.log("FETCH_FAIL " + date + " " + e.message); continue; }
    for (const it of (j.response || j.fixtures || j.matches || [])) {
      const L = it.league || it.competition || {};
      const ids = { id: L.id, name: L.name || "", country: L.country || "" };
      for (const k of [L.name, L.slug]) if (k) byName[norm(k)] = byName[norm(k)] || [];
      const key = norm(L.slug || L.name || "");
      if (key) { const a = byName[key]; if (!a.some(x => x.id === ids.id)) a.push(ids); }
    }
  }
  const out = {};
  for (const c of comps) {
    out[c.id] = {};
    for (const s of (c.kickoff_slugs || [])) {
      const hits = byName[norm(s)] || [];
      out[c.id][s] = hits.length ? hits.slice(0, 4) : "UNMATCHED_IN_DAILY_FIXTURES";
    }
  }
  console.log("RESULT_JSON " + JSON.stringify(out));
})();
