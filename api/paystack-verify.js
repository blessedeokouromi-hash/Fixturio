// Confirm a deposit when the user returns from Paystack.
// GET /api/paystack-verify?reference=<ref>&token=<token> -> { ok, balance, already }
// The webhook credits too; this endpoint credits with the SAME ref
// ("ps-" + reference), so whichever lands first wins and the second is a no-op.
const supa = require("../lib/supa");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method !== "GET") return res.status(405).json({ error: "Use GET" });
    const key = process.env.PAYSTACK_SECRET_KEY || "";
    if (key.length < 20) return res.status(503).json({ error: "Payments are not open yet." });

    const reference = String(req.query.reference || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120);
    if (!reference) return res.status(400).json({ error: "reference required" });
    const me = await supa.who(String(req.query.token || ""), req.headers.host);
    if (!me) return res.status(401).json({ error: "Sign in to check your payment." });

    const r = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(reference), {
      headers: { "Authorization": "Bearer " + key }
    });
    const d = await r.json().catch(function () { return null; });
    if (!r.ok || !d || !d.status || !d.data) {
      return res.status(502).json({ error: "Could not confirm the payment yet. If you were charged, the wallet will update automatically; check back in a minute." });
    }
    const tx = d.data;
    if (tx.status !== "success") return res.status(200).json({ ok: false, status: tx.status });
    const uid = tx.metadata && tx.metadata.user_id ? String(tx.metadata.user_id) : "";
    if (uid !== String(me.id)) return res.status(403).json({ error: "This payment belongs to a different account." });
    if ((tx.currency || "NGN") !== "NGN" || !(tx.amount > 0)) return res.status(200).json({ ok: false });

    const credited = await supa.sbRpc("credit_wallet", { p_user: me.id, p_amount: tx.amount, p_ref: "ps-" + tx.reference, p_note: "Paystack deposit" });
    if (!credited.ok) return res.status(502).json({ error: "Payment confirmed but the wallet did not update. It will be credited automatically; check back shortly." });
    const rv = Array.isArray(credited.data) ? credited.data[0] : credited.data;
    const w = await supa.sbSelect("wallets", { select: "balance", user_id: "eq." + me.id, limit: "1" });
    const balance = w.ok && Array.isArray(w.data) && w.data[0] ? w.data[0].balance : null;
    return res.status(200).json({ ok: true, balance: balance, already: rv === null || rv === undefined });
  } catch (e) {
    return res.status(500).json({ error: "Verification failed. Try again shortly." });
  }
};
