// Pay and wallet, one function (Vercel Hobby allows 12 serverless functions
// and Fixturio was at the limit). The old four URLs still work via rewrites
// in vercel.json, so the page and Paystack never notice the move:
//   /api/wallet?token=           GET  -> balance + last 20 txns
//   /api/paystack-init           POST -> open a Paystack checkout
//   /api/paystack-verify         GET  -> confirm a deposit after returning
//   /api/paystack-webhook        POST -> Paystack event receiver (HMAC-verified)
// Amounts are kobo. Sign-in required for wallet routes; the service role does
// all reads/writes, users never touch the tables directly.
const crypto = require("crypto");
const supa = require("../lib/supa");

const MIN = 50000, MAX = 2000000; // kobo: N500 .. N20,000
const SITE = "https://fixturio.vercel.app";

async function balance(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "Use GET" });
  if (!supa.configured()) return res.status(503).json({ error: "The wallet is warming up. Try again shortly." });
  const token = String(req.query.token || String(req.headers.authorization || "").replace(/^Bearer /i, ""));
  const me = await supa.who(token, req.headers.host);
  if (!me) return res.status(401).json({ error: "Sign in to see your wallet." });

  const w = await supa.sbSelect("wallets", { select: "balance", user_id: "eq." + me.id, limit: "1" });
  const bal = w.ok && Array.isArray(w.data) && w.data[0] ? (w.data[0].balance || 0) : 0;
  let txns = [];
  try {
    const t = await supa.sbSelect("wallet_txns", { select: "kind,amount,note,created_at", user_id: "eq." + me.id, order: "created_at.desc", limit: "20" });
    if (t.ok && Array.isArray(t.data)) txns = t.data;
  } catch (e) {}
  return res.status(200).json({ balance: bal, txns: txns });
}

async function init(req, res) {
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
}

async function verify(req, res) {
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
  const bal = w.ok && Array.isArray(w.data) && w.data[0] ? w.data[0].balance : null;
  return res.status(200).json({ ok: true, balance: bal, already: rv === null || rv === undefined });
}

async function webhook(req, res) {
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
  // Signature already verified; never make Paystack retry a handled event.
  return res.status(200).json({ ok: true });
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const op = String(req.query.op || "");
    if (op === "balance") return await balance(req, res);
    if (op === "init") return await init(req, res);
    if (op === "verify") return await verify(req, res);
    if (op === "webhook") return await webhook(req, res);
    return res.status(404).json({ error: "Unknown endpoint" });
  } catch (e) {
    return res.status(500).json({ error: "Something went wrong. Try again shortly." });
  }
};
