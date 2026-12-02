// Wallet ops: queued admin jobs that run on GitHub Actions with the
// service-role key (the same way community-alerts.js already writes to
// admin_settings). The queue lives in data/wallet-ops.json; the workflow
// applies it, saves data/wallet-ops-log.json, and clears the queue so a
// rerun is a no-op.
//
// Supported op: { action: "refund_daily_first", user: "<uuid>" }
//   For each (UTC day, kind) in the user's wallet history where the day's
//   free use was NOT honored (daily_free.n equals the number of charge rows
//   for that day and kind), refund the earliest charge via credit_wallet
//   and delete that daily_free row so the free try is restored.
//   Idempotent: the refund ref is derived from the charge row id and
//   credit_wallet returns null for a ref it has already credited.
// Caps per op: max 10 refunds and 500000 kobo total, as a runaway guard.
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
const SB_URL = (process.env.SUPABASE_URL || "https://ncpquoviqczrxupiihvv.supabase.co").replace(/\/$/, "");
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const H = { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json", Prefer: "return=representation" };
const KIND_BY_NOTE = { "Extra conversion": "convert", "Booking-code generation": "book" };
const MAX_REFUNDS = 10, MAX_TOTAL_KOBO = 500000;

async function rest(path, method, body) {
  const r = await fetch(SB_URL + path, { method: method || "GET", headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let d = null; try { d = t ? JSON.parse(t) : null; } catch (e) {}
  if (!r.ok) throw new Error(path + " -> " + r.status + " " + String(t).slice(0, 200));
  return d;
}

async function refundDailyFirst(op, log) {
  const uid = String(op.user || "");
  if (!/^[0-9a-f-]{36}$/i.test(uid)) { log.push({ op, error: "bad user id" }); return; }
  const txns = await rest("/rest/v1/wallet_txns?user_id=eq." + uid + "&order=created_at.asc,id.asc&limit=100");
  const frees = await rest("/rest/v1/daily_free?user_id=eq." + uid + "&order=day.asc&limit=200");
  const freeN = {};
  for (const f of frees || []) freeN[f.day + "|" + f.kind] = f.n || 0;
  const groups = {};
  for (const t of txns || []) {
    if (t.kind !== "charge") continue;
    const kind = KIND_BY_NOTE[t.note];
    if (!kind) continue;
    const day = String(t.created_at).slice(0, 10);
    (groups[day + "|" + kind] = groups[day + "|" + kind] || []).push(t);
  }
  const refunds = [];
  let total = 0;
  for (const key of Object.keys(groups).sort()) {
    const [day, kind] = key.split("|");
    const charges = groups[key];
    const n = freeN[key] || 0;
    if (n !== charges.length || n < 1) continue; // free use was honored (or the row is gone): nothing wrongly charged
    if (refunds.length >= MAX_REFUNDS || total >= MAX_TOTAL_KOBO) break;
    const victim = charges[0];
    const ref = "rf-" + day + "-" + kind + "-" + victim.id;
    const out = await rest("/rest/v1/rpc/credit_wallet", "POST",
      { p_user: uid, p_amount: victim.amount, p_ref: ref, p_note: "Refund: the day's first " + kind + " use should have been free" });
    const bal = Array.isArray(out) ? out[0] : out;
    let freed = null;
    if (bal != null) {
      const del = await rest("/rest/v1/daily_free?user_id=eq." + uid + "&day=eq." + day + "&kind=eq." + kind, "DELETE");
      freed = Array.isArray(del) ? del.length : 0;
    }
    refunds.push({ day, kind, txn_id: victim.id, amount: victim.amount, ref, credited: bal != null, already_done: bal == null, daily_free_deleted: freed, balance_after: bal });
    if (bal != null) total += victim.amount;
  }
  const w = await rest("/rest/v1/wallets?user_id=eq." + uid + "&select=balance&limit=1");
  log.push({ op: { action: op.action, user: uid }, refunds, balance_after: w && w[0] ? w[0].balance : null });
}

(async () => {
  if (!SB_KEY) { console.error("SUPABASE_SERVICE_ROLE_KEY missing"); process.exit(1); }
  const fs = require("fs");
  let queue = { ops: [] };
  try { queue = JSON.parse(fs.readFileSync("data/wallet-ops.json", "utf8")); } catch (e) {
    console.log("No wallet-ops queue to apply (" + e.message + "). Nothing to do.");
    process.exit(0);
  }
  const log = [];
  for (const op of queue.ops || []) {
    if (op.action === "refund_daily_first") await refundDailyFirst(op, log);
    else log.push({ op, error: "unknown action" });
  }
  fs.writeFileSync("data/wallet-ops-log.json", JSON.stringify({ ran_at: new Date().toISOString(), results: log }, null, 2) + "\n");
  console.log(JSON.stringify({ ran_at: new Date().toISOString(), results: log }, null, 2));
})().catch((e) => { console.error("wallet-ops failed:", e.message); process.exit(1); });
