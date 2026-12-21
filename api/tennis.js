// Tennis scores and fixtures, served from files the scheduled job keeps fresh,
// so any number of visitors costs the tennis API nothing. ?date= serves a
// past day (data/tn-<date>.json). No key, no provider name here.
module.exports = async (req, res) => {
  try {
    const u = new URL(req.url, "https://x");
    const dt = (u.searchParams.get("date") || "").match(/^\d{4}-\d{2}-\d{2}$/);
    const file = dt ? "/data/tn-" + dt[0] + ".json" : "/data/tennis.json";
    const base = "https://" + req.headers.host;
    const r = await fetch(base + file, { headers: { "Cache-Control": "no-cache" } });
    if (!r.ok) return res.status(200).json({ date: dt ? dt[0] : null, n: 0, tiers: {}, live: [], m: [], empty: true });
    const d = await r.json();
    res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
    return res.status(200).json(d);
  } catch (e) {
    return res.status(200).json({ date: null, n: 0, tiers: {}, live: [], m: [], empty: true });
  }
};
