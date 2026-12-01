/* Fixturio smoke test: checks the live site's key endpoints and pages.
   Run: node tests/smoke.js  (BASE env var optional, default https://fixturio.vercel.app) */
const BASE = process.env.BASE || "https://fixturio.vercel.app";
let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log("PASS", name); }
  catch (e) { failed++; console.log("FAIL", name, "-", (e && e.message) || e); }
}
function ok(cond, msg) { if (!cond) throw new Error(msg || "check failed"); }
const j = (r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); };
const page = async (path, needle) => {
  const r = await fetch(BASE + path);
  ok(r.ok, "HTTP " + r.status);
  const t = await r.text();
  ok(t.includes(needle), path + " missing " + JSON.stringify(needle));
};

(async () => {
  await check("homepage 200", () => page("/", "Fixturio"));
  await check("picks page 200 + design tokens", () => page("/picks.html", "0B1220"));
  await check("match page 200", () => page("/match.html?id=1557491", "Fixturio"));
  await check("community page 200", () => page("/community.html", "Fixturio"));
  await check("standings 200", () => page("/standings.html", "Fixturio"));
  await check("api/matches returns matches for a date", async () => {
    const d = await j(await fetch(BASE + "/api/matches?date=" + new Date().toISOString().slice(0,10)));
    ok(Array.isArray(d.response), "no response array");
    ok(d.response.length > 0, "empty response");
  });
  await check("daily.json has today's picks", async () => {
    const d = await j(await fetch(BASE + "/daily.json"));
    ok(Array.isArray(d.picks) && d.picks.length >= 5, "fewer than 5 picks");
    ok(d.acca && d.acca.legs && d.acca.legs.length >= 2, "acca missing");
    ok(d.picks.every(p => p.probability > 0 && p.probability <= 100), "bad probability");
  });
  await check("track.json history shape", async () => {
    const d = await j(await fetch(BASE + "/track.json"));
    ok(d.d7 && d.d30, "missing d7/d30");
    ok(typeof d.d7.rate === "number", "no rate");
  });
  await check("api/community returns posts+chat", async () => {
    const d = await j(await fetch(BASE + "/api/community"));
    ok(Array.isArray(d.posts), "no posts");
    ok(Array.isArray(d.chat), "no chat");
  });
  await check("theme.css serves new palette", async () => {
    const t = await (await fetch(BASE + "/theme.css")).text();
    ok(t.includes("#16A66A"), "no emerald token");
  });
  process.exit(failed ? 1 : 0);
})();
