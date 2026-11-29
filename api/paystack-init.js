// Start a Paystack deposit.
// POST { amount (kobo), token } -> { authorization_url, reference }
// Min N500 (50000 kobo), max N20,000. Sign-in required. The payment itself
// runs on Paystack's hosted page; this endpoint only opens it.
const supa = require("../lib/supa");

const MIN = 50000, MAX = 2000000; // kobo
const SITE = "https://fixturio.vercel.app";

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
    const key = process.env.PAYSTACK_SECRET_KEY || "";
    if (key.length < 20) return res.status(503).json({ error: "Payments are not open yet. Try again soon." });

    const b = typeof req.body === "object" ? req.body : {};
    const amount = Math.floor(Number(b.amount));
    if (!amount || amount < MIN || amount > MAX) return res.status(400).json({ error: "Choose an amount between ₦500 and ₦20,000." });
    if (typeof b.token !== "string" || !b.token) return res.status(401).json({ error: "Sign in to deposit." });

    const me = await supa.who(b.token, req.headers.host);
    if (!me) return res.status(401).json({ error: "Sign in to deposit." });

    const ip = supa.clientIp(req);
    if (await supa.hitRate("payinit", ip, 10, 3600)) return res.status(429).json({ error: "Too many attempts right now. Try again in a little while." });

    const reference = "fxdep-" + String(me.id).replace(/-/g, "").slice(0, 12) + "-" + Date.now();
    const r = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        email: me.email,
        amount: amount,
        currency: "NGN",
        reference: reference,
        callback_url: SITE + "/wallet.html",
        metadata: { user_id: me.id, kind: "deposit" }
      })
    });
    const d = await r.json().catch(function () { return null; });
    if (!r.ok || !d || !d.status || !d.data || !d.data.authorization_url) {
      return res.status(502).json({ error: "Could not start the payment. Try again shortly." });
    }
    return res.status(200).json({ authorization_url: d.data.authorization_url, reference: reference });
  } catch (e) {
    return res.status(500).json({ error: "Could not start the payment." });
  }
};
