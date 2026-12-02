// Shape probe for the BigBalls detail endpoints used by the Live Match
// Centre. Prints compact shapes; run via the Community audit workflow with
// script=bbs-probe.js (BIGBALLS_KEY comes from the workflow env).
const BASE = "https://api.bigballsdata.com/v1";
const KEY = process.env.BIGBALLS_KEY || "";
const H = { Authorization: "Bearer " + KEY };

function show(label, j, depth) {
  const lim = depth || 700;
  console.log("----", label);
  console.log(JSON.stringify(j, function (k, v) {
    if (typeof v === "string" && v.length > 90) return v.slice(0, 90) + "...";
    return v;
  }).slice(0, lim));
}

async function get(path) {
  const r = await fetch(BASE + path, { headers: H, signal: AbortSignal.timeout(12000) });
  let j = null;
  try { j = await r.json(); } catch (e) {}
  return { status: r.status, j: j };
}

async function main() {
  if (!KEY) { console.log("NO KEY"); return; }
  const u = await get("/usage");
  show("usage", u.j, 400);

  const lv = await get("/matches?sport=football&date=today&status=live&limit=3");
  console.log("live-list status:", lv.status, "n:", lv.j && lv.j.data && lv.j.data.length);
  if (lv.j && lv.j.data && lv.j.data[0]) show("live row keys", lv.j.data[0], 900);

  const al = await get("/matches?sport=football&date=today&limit=5");
  const rows = (al.j && al.j.data) || [];
  const live = (lv.j && lv.j.data) || [];
  const done = rows.find(m => /finish/i.test(String(m.status || "")));
  const any = live[0] || rows[0];
  console.log("sample ids: live=", any && any.id, "done=", done && done.id);

  if (any) {
    const md = await get("/matches/" + any.id + "?fields=scores,events,stats,lineups");
    show("match detail fields=" + (md.j && md.j.data ? Object.keys(md.j.data).join(",") : "?"), md.j, 1600);
  }
  if (any) {
    const ev = await get("/matches/" + any.id + "/events?type=goals");
    show("events goals (status " + ev.status + ")", ev.j, 700);
    const evAll = await get("/matches/" + any.id + "/events?type=all");
    show("events all (status " + evAll.status + ")", evAll.j && evAll.j.error ? evAll.j.error : evAll.j, 300);
    const st = await get("/matches/" + any.id + "/statistics");
    show("statistics (status " + st.status + ")", st.j, 1200);
  }
  if (done) {
    const md2 = await get("/matches/" + done.id + "?fields=scores,events,stats");
    show("finished detail", md2.j, 1200);
    const st2 = await get("/matches/" + done.id + "/statistics");
    show("finished statistics (status " + st2.status + ")", st2.j, 1200);
  }
  const sd = await get("/standings?league=epl");
  show("standings epl (status " + sd.status + ")", sd.j, 1000);
  const lg = await get("/leagues?sport=football");
  console.log("leagues status:", lg.status, "n:", lg.j && lg.j.data && lg.j.data.length);
  if (lg.j && lg.j.data && lg.j.data[0]) show("league row", lg.j.data[0], 300);
}
main().catch(function (e) { console.error("probe failed:", e && e.message); process.exit(1); });
