// One-off probe: what does BigBalls return for a given date, with paging?
const BASE = "https://api.bigballsdata.com/v1";
const KEY = process.env.BIGBALLS_KEY;
const date = process.argv[2] || new Date().toISOString().slice(0, 10);
async function call(qs) {
  const r = await fetch(BASE + "/matches?" + qs, {
    headers: { Authorization: "Bearer " + KEY },
    signal: AbortSignal.timeout(15000),
  });
  const d = await r.json().catch(() => null);
  const rows = (d && d.data) || [];
  const src = (d && d.meta && d.meta.source) || "?";
  const total = d && d.meta && (d.meta.total ?? d.meta.total_rows ?? d.meta.count);
  const st = {};
  rows.forEach((m) => {
    const s = String(m.status || "").toLowerCase();
    st[s] = (st[s] || 0) + 1;
  });
  console.log(qs, "->", r.status, "rows", rows.length, "total", total, "src", src, "statuses", JSON.stringify(st));
}
(async () => {
  await call("sport=football&date=" + date);
  await call("sport=football&date=" + date + "&status=finished");
  await call("sport=football&date=" + date + "&status=live");
  await call("sport=football&date=" + date + "&limit=200");
  await call("sport=football&date=" + date + "&limit=200&offset=200");
  await call("sport=football&date=" + date + "&limit=200&offset=400");
})().catch((e) => { console.log("ERR", e.message); });
