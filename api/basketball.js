// Basketball picks, served from files the daily job keeps fresh, so any
// number of visitors costs the basketball API nothing.
// ?action=tennis serves the tennis scores/fixtures files the same way
// (Hobby plan caps serverless functions at 12, so tennis shares this file).
// ?action=live serves the 30-minute live-scores file; ?action=standings
// serves the weekly NBA/Euroleague tables. No live fallback: basketball
// data only exists when a build ran with a key.
module.exports = async (req, res) => {
  try {
    const u = new URL(req.url, "https://x");
    const act = u.searchParams.get("action");
    if (act === "tennis") {
      const tdt = (u.searchParams.get("date") || "").match(/^\d{4}-\d{2}-\d{2}$/);
      const base = "https://" + req.headers.host;
      const r = await fetch(base + (tdt ? "/data/tn-" + tdt[0] + ".json" : "/data/tennis.json"), { headers: { "Cache-Control": "no-cache" } });
      if (!r.ok) return res.status(200).json({ date: tdt ? tdt[0] : null, n: 0, tiers: {}, live: [], m: [], empty: true });
      const d = await r.json();
      // Attach the tennis Elo predictions (today only) to this board.
      try {
        const pr = await fetch(base + "/data/tennis-predictions.json", { headers: { "Cache-Control": "no-cache" } });
        if (pr.ok) {
          const pj = await pr.json();
          if (pj && pj.date && pj.date === (tdt ? tdt[0] : d.date)) d.preds = { model: pj.model, generated: pj.generated, n: pj.n, skipped_n: pj.skipped_n, m: pj.m, skipped: pj.skipped, accuracy: pj.accuracy };
        }
      } catch (e) {}
      res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
      return res.status(200).json(d);
    }
    if (act === "live" || act === "standings" || act === "engine" || act === "quarters") {
      const file = act === "live" ? "/data/basketball-live.json" : act === "engine" ? "/data/basketball-engine.json" : act === "quarters" ? "/data/basketball-quarters.json" : "/data/basketball-standings.json";
      const base = "https://" + req.headers.host;
      const r = await fetch(base + file, { headers: { "Cache-Control": "no-cache" } });
      if (!r.ok) return res.status(200).json(act === "live" ? { generated: null, games: [] } : act === "engine" || act === "quarters" ? { generated: null, games: {} } : { generated: null, leagues: [] });
      const d = await r.json();
      res.setHeader("Cache-Control", act === "live" ? "s-maxage=60, stale-while-revalidate=120" : act === "engine" ? "s-maxage=600, stale-while-revalidate=1200" : "s-maxage=3600, stale-while-revalidate=7200");
      return res.status(200).json(d);
    }
    const dt = (u.searchParams.get("date") || "").match(/^\d{4}-\d{2}-\d{2}$/);
    const file = dt ? "/data/bb-" + dt[0] + ".json" : "/data/basketball.json";
    const base = "https://" + req.headers.host;
    const r = await fetch(base + file, { headers: { "Cache-Control": "no-cache" } });
    if (!r.ok) return res.status(200).json({ date: dt ? dt[0] : null, picks: [], acca: null, m: [], empty: true });
    const d = await r.json();
    // Past days: the daily snapshot froze mid-game statuses and partial
    // scores. Merge the final results the history job already stores, so
    // browsing back shows real final scores. No extra API cost.
    const today = new Date().toISOString().slice(0, 10);
    if (dt && dt[0] < today) {
      try {
        const rr = await fetch(base + "/data/basketball-results.json", { headers: { "Cache-Control": "no-cache" } });
        if (rr.ok) {
          const R = await rr.json();
          const fin = {};
          (R.games || []).forEach(g => { if (g && g.gid != null && g.st) fin[g.gid] = g; });
          (d.m || []).forEach(p => { const g = fin[p.game_id]; if (g) { if (g.st) p.status = g.st; if (g.hs != null) { p.sc_h = g.hs; p.sc_a = g.as; } if (g.qs) p.qs = g.qs; } });
        }
      } catch (e) {}
    }
    res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate=1200");
    return res.status(200).json(d);
  } catch (e) {
    return res.status(200).json({ date: null, picks: [], acca: null, m: [], empty: true });
  }
};
