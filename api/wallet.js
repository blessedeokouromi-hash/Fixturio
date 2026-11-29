// Wallet balance and history.
// GET /api/wallet?token=<supabase access token> -> { balance, txns[] }
// Amounts are kobo. Sign-in required; the service role reads, the user never
// touches the tables directly.
const supa = require("../lib/supa");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method !== "GET") return res.status(405).json({ error: "Use GET" });
    if (!supa.configured()) return res.status(503).json({ error: "The wallet is warming up. Try again shortly." });
    const token = String(req.query.token || String(req.headers.authorization || "").replace(/^Bearer /i, ""));
    const me = await supa.who(token, req.headers.host);
    if (!me) return res.status(401).json({ error: "Sign in to see your wallet." });

    const w = await supa.sbSelect("wallets", { select: "balance", user_id: "eq." + me.id, limit: "1" });
    const balance = w.ok && Array.isArray(w.data) && w.data[0] ? (w.data[0].balance || 0) : 0;
    let txns = [];
    try {
      const t = await supa.sbSelect("wallet_txns", { select: "kind,amount,note,created_at", user_id: "eq." + me.id, order: "created_at.desc", limit: "20" });
      if (t.ok && Array.isArray(t.data)) txns = t.data;
    } catch (e) {}
    return res.status(200).json({ balance: balance, txns: txns });
  } catch (e) {
    return res.status(500).json({ error: "Could not load the wallet. Try again shortly." });
  }
};
