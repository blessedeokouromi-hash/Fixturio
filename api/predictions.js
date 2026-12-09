// GET: a stored engine prediction for one fixture, from the build's own store.
// POST { matches: [...] }: fresh on-demand predictions for the screenshot-to-slip
// flow (games not on today's slate), handled by lib/scan-predict.js.
const scanPredict = require("../lib/scan-predict");

module.exports = async (req, res) => {
  if (req.method === "POST") return scanPredict(req, res);
  res.setHeader("Cache-Control", "no-store");
  // Temporary diagnostic: /status returns the account plan and remaining
  // quota, so the key can be verified without any plan-restricted parameter.
  if (req.query.probe === "status") {
    try {
      const kk = { headers: { "x-apisports-key": process.env.API_FOOTBALL_KEY } };
      const r = await fetch("https://v3.football.api-sports.io/status", kk);
      const d = await r.json();
      const acc = d && d.response && d.response.account;
      return res.status(200).json({
        status: r.status,
        remaining: r.headers.get("x-ratelimit-requests-remaining"),
        errors: d && d.errors ? d.errors : null,
        plan: acc && acc.plan,
        subscribed: acc && acc.subscribed,
        requests: acc && acc.requests
      });
    } catch (e) { return res.status(200).json({ err: String(e) }); }
  }
  // Temporary diagnostic: show exactly what the form provider returns for one
  // team's last games, so the fresh-prediction refusal can be explained.
  if (req.query.probe === "team" && req.query.tid) {
    try {
      const kk = { headers: { "x-apisports-key": process.env.API_FOOTBALL_KEY } };
      const r = req.query.sport === "basketball"
        ? await fetch("https://v1.basketball.api-sports.io/status", kk)
        : await fetch("https://v3.football.api-sports.io/fixtures?team=" + req.query.tid + "&last=10", kk);
      const k = process.env.API_FOOTBALL_KEY || "";
      const d = await r.json();
      const rows = (d && d.response) || [];
      return res.status(200).json({
        status: r.status,
        klen: k.length,
        kshape: k.startsWith("sk_") ? "sk_" : (k.startsWith("{{") ? "brace" : "other"),
        remaining: r.headers.get("x-ratelimit-requests-remaining"),
        errors: d && d.errors ? d.errors : null,
        n: rows.length,
        sample: rows.slice(0, 3).map(x => ({ id: x.fixture && x.fixture.id, d: x.fixture && x.fixture.date, s: x.fixture && x.fixture.status && x.fixture.status.short, gh: x.goals && x.goals.home, ga: x.goals && x.goals.away }))
      });
    } catch (e) { return res.status(200).json({ err: String(e) }); }
  }
  res.setHeader("Cache-Control", "s-maxage=1800");
  try {
    const id = parseInt(req.query.fixture, 10);
    const base = "https://" + req.headers.host;
    const r = await fetch(base + "/all.json");
    if (!r.ok) return res.status(200).json({ response: [] });
    const all = await r.json();
    const p = id && all && all.m ? all.m[id] : null;
    if (!p) return res.status(200).json({ response: [] });
    const lean = p.o >= 50 ? "over" : "under";
    return res.status(200).json({
      response: [{
        predictions: {
          percent: { home: String(p.h), draw: String(p.d), away: String(p.a) },
          under_over: (p.o >= 50 ? "+" : "-") + "2.5",
          over: p.o,
          btts: p.b,
          advice: "The model leans " + lean + " 2.5 goals (" + Math.max(p.o, 100 - p.o) + "%)"
        }
      }]
    });
  } catch (e) {
    return res.status(200).json({ response: [] });
  }
};
