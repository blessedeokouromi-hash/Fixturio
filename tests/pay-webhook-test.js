// Tests for api/pay.js: Paystack webhook signature verification, idempotent
// crediting, and fail-closed behaviour on a failed wallet credit. Also the
// server-side atomic free-use claim in charge(). All Supabase calls are
// stubbed, so nothing touches the real database.
const path = require("path");
const crypto = require("crypto");
process.env.PAYSTACK_SECRET_KEY = "sk_test_fakesecretkey_0123456789abcdef";
process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://stub.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "stub-service-key";

const supaPath = require.resolve(path.join(__dirname, "..", "lib", "supa.js"));
// Force a fresh module and swap in a stub before pay.js loads it.
delete require.cache[supaPath];
const calls = [];
const stub = {
  configured: () => true,
  sameToken: (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)),
  clientIp: () => "1.2.3.4",
  who: async () => ({ id: "11111111-1111-1111-1111-111111111111", email: "test@example.com" }),
  hitRate: async () => false,
  sbSelect: async () => ({ ok: true, data: [{ balance: 500 }] }),
  sbRpc: async (fn, args) => { calls.push([fn, args]); return RPC_SHAPES[fn] ? RPC_SHAPES[fn]() : { ok: true, data: [] }; },
};
let RPC_SHAPES = {};
require.cache[supaPath] = { id: supaPath, filename: supaPath, loaded: true, exports: stub };
const pay = require(path.join(__dirname, "..", "api", "pay.js"));

function fakeReq(method, headers, raw, query) {
  return {
    method, headers: headers || {}, query: query || {},
    body: raw ? JSON.parse(raw) : {},
    async *[Symbol.asyncIterator]() { if (raw) yield Buffer.from(raw); },
  };
}
function fakeRes() {
  const r = { statusCode: 200, headers: {}, body: "" };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (o) => { r.body = JSON.stringify(o); return r; };
  r.end = (s) => { r.body = String(s || ""); return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
}
const KEY = process.env.PAYSTACK_SECRET_KEY;
const UID = "11111111-1111-1111-1111-111111111111";
function event(status, currency, ref, uid) {
  return JSON.stringify({ event: "charge.success", data: { status, amount: 50000, currency, reference: ref, metadata: { user_id: uid } } });
}
async function runWebhook(raw, sig) {
  const res = fakeRes();
  await pay(fakeReq("POST", { "x-paystack-signature": sig }, raw, { op: "webhook" }), res);
  return res;
}
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log("PASS", name); }
  else { fail++; console.log("FAIL", name, detail || ""); }
}

(async () => {
  // 1. bad signature rejected
  calls.length = 0;
  let res = await runWebhook(event("success", "NGN", "ref-bad-sig", UID), "deadbeef");
  check("bad signature -> 401 and no credit call", res.statusCode === 401 && calls.length === 0);

  // 2. good signature, credit succeeds -> 200, credit_wallet called with ps-ref
  calls.length = 0;
  RPC_SHAPES.credit_wallet = () => ({ ok: true, data: [12345] });
  const rawOk = event("success", "NGN", "ref-ok", UID);
  res = await runWebhook(rawOk, crypto.createHmac("sha512", KEY).update(rawOk).digest("hex"));
  check("valid event -> 200", res.statusCode === 200, res.body);
  const cw = calls.find((c) => c[0] === "credit_wallet");
  check("credit_wallet called once with ps-<reference> and amount", !!cw && cw[1].p_ref === "ps-ref-ok" && cw[1].p_amount === 50000 && cw[1].p_user === UID, JSON.stringify(cw && cw[1]));

  // 3. duplicate event (reference already credited -> RPC returns null) -> 200 ack
  calls.length = 0;
  RPC_SHAPES.credit_wallet = () => ({ ok: true, data: [null] });
  const rawDup = event("success", "NGN", "ref-dup", UID);
  res = await runWebhook(rawDup, crypto.createHmac("sha512", KEY).update(rawDup).digest("hex"));
  check("duplicate reference -> 200 (acknowledged, not retried)", res.statusCode === 200, res.body);

  // 4. wallet credit fails -> 502 so Paystack retries
  calls.length = 0;
  RPC_SHAPES.credit_wallet = () => ({ ok: false, data: null });
  const rawFail = event("success", "NGN", "ref-fail", UID);
  res = await runWebhook(rawFail, crypto.createHmac("sha512", KEY).update(rawFail).digest("hex"));
  check("failed credit -> 502 (retryable)", res.statusCode === 502, "got " + res.statusCode);

  // 5. non-NGN currency ignored, no credit attempted
  calls.length = 0;
  const rawUsd = event("success", "USD", "ref-usd", UID);
  res = await runWebhook(rawUsd, crypto.createHmac("sha512", KEY).update(rawUsd).digest("hex"));
  check("non-NGN ignored -> 200, no credit call", res.statusCode === 200 && calls.length === 0);

  // 6. failed transaction status ignored
  calls.length = 0;
  const rawFailed = event("failed", "NGN", "ref-failed", UID);
  res = await runWebhook(rawFailed, crypto.createHmac("sha512", KEY).update(rawFailed).digest("hex"));
  check("failed status ignored -> 200, no credit call", res.statusCode === 200 && calls.length === 0);

  // 7. free-use claim refused -> 429 need_payment (server-side enforcement)
  calls.length = 0;
  RPC_SHAPES.claim_daily_free = () => ({ ok: true, data: { allowed: false, n: 1 } });
  const res2 = fakeRes();
  await pay(fakeReq("POST", {}, JSON.stringify({ token: "tok", amount: 0, kind: "convert" }), { op: "charge" }), res2);
  check("free use exhausted -> 429 need_payment", res2.statusCode === 429 && JSON.parse(res2.body).need_payment === true, res2.body);
  check("refused claim did not bump the counter", !calls.some((c) => c[0] === "bump_daily_free"));

  // 8. free-use claim allowed -> 200, claim incremented once
  calls.length = 0;
  RPC_SHAPES.claim_daily_free = () => ({ ok: true, data: { allowed: true, n: 1 } });
  const res3 = fakeRes();
  await pay(fakeReq("POST", {}, JSON.stringify({ token: "tok", amount: 0, kind: "convert" }), { op: "charge" }), res3);
  check("free use granted -> 200 charged:false", res3.statusCode === 200 && JSON.parse(res3.body).charged === false, res3.body);
  const cl = calls.find((c) => c[0] === "claim_daily_free");
  check("claim called with p_max 1 and no extra bump", !!cl && cl[1].p_max === 1 && !calls.some((c) => c[0] === "bump_daily_free"));

  // 9. paid use still bumps and charges the wallet
  calls.length = 0;
  RPC_SHAPES.charge_wallet = () => ({ ok: true, data: [400] });
  RPC_SHAPES.bump_daily_free = () => ({ ok: true, data: [2] });
  const res4 = fakeRes();
  await pay(fakeReq("POST", {}, JSON.stringify({ token: "tok", amount: 5000, kind: "convert" }), { op: "charge" }), res4);
  check("paid use -> 200 charged:true", res4.statusCode === 200 && JSON.parse(res4.body).charged === true, res4.body);
  check("paid use charged wallet and bumped counter", calls.some((c) => c[0] === "charge_wallet") && calls.some((c) => c[0] === "bump_daily_free"));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("test crashed:", e); process.exit(1); });
