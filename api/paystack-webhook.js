// Paystack webhook receiver.
// POST /api/paystack-webhook — verifies the x-paystack-signature header
// (HMAC-SHA512 of the raw body with the secret key) before touching anything,
// then credits successful deposits. Idempotent: the same reference can never
// credit twice (credit_wallet refuses an already-seen ref). Always answers 200
// once the signature check passes, so Paystack does not retry forever.
const crypto = require("crypto");
const supa = require("../lib/supa");

module.exports = async (req, res) => {
  try {
    const key = process.env.PAYSTACK_SECRET_KEY || "";
    if (req.method !== "POST") { res.statusCode = 405; return res.end("Use POST"); }
    if (key.length < 20) { res.statusCode = 503; return res.end("not configured"); }

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    const sig = String(req.headers["x-paystack-signature"] || "");
    const expect = crypto.createHmac("sha512", key).update(raw).digest("hex");
    if (!sig || !supa.sameToken(sig, expect)) { res.statusCode = 401; return res.end("bad signature"); }

    let ev = null;
    try { ev = JSON.parse(raw); } catch (e) { res.statusCode = 400; return res.end("bad json"); }

    if (ev && ev.event === "charge.success" && ev.data) {
      const tx = ev.data;
      const uid = tx.metadata && tx.metadata.user_id ? String(tx.metadata.user_id) : "";
      if (tx.status === "success" && tx.amount > 0 && (tx.currency || "NGN") === "NGN" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uid)) {
        try {
          await supa.sbRpc("credit_wallet", { p_user: uid, p_amount: tx.amount, p_ref: "ps-" + tx.reference, p_note: "Paystack deposit" });
        } catch (e) {}
      }
    }
    return res.status(200).json({ ok: true });
  } catch (e) {
    // Signature already verified; never make Paystack retry a handled event.
    return res.status(200).json({ ok: true });
  }
};
