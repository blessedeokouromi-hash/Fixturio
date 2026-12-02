// Live test of the name rules (one name per member + 30-day rename
// cooldown), run via the Community audit workflow with script=name-rules-test.js.
// Uses the agent harness account, then cleans every trace off.
const BASE = "https://fixturio.vercel.app/api/community";
const SURL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SK = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const TEST_UID = "86b23b85-c3f4-49aa-a714-5cc63aa1f7c3";
const TEST_EMAIL = "blessedeokouromi@fo.wajo.ai";

async function post(tok, name) {
  const r = await fetch(BASE, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: tok, action: "profile", name: name }) });
  return r.status + " " + JSON.stringify(await r.json()).slice(0, 160);
}

async function main() {
  const pw = "Fx" + Math.random().toString(36).slice(2) + "!7Aa";
  const pr = await fetch(SURL + "/auth/v1/admin/users/" + TEST_UID, {
    method: "PUT",
    headers: { apikey: SK, Authorization: "Bearer " + SK, "Content-Type": "application/json" },
    body: JSON.stringify({ password: pw })
  });
  console.log("set-password:", pr.status);
  const sr = await fetch(SURL + "/auth/v1/token?grant_type=password", {
    method: "POST",
    headers: { apikey: SK, "Content-Type": "application/json" },
    body: JSON.stringify({ email: TEST_EMAIL, password: pw })
  });
  const sj = await sr.json();
  console.log("sign-in:", sr.status, sj.access_token ? "got token" : JSON.stringify(sj).slice(0, 200));
  const tok = sj.access_token;
  if (!tok) return;

  console.log("1 first change        :", await post(tok, "Pilot One"), "(want 200 ok)");
  console.log("2 same name re-save   :", await post(tok, " pilot  one "), "(want 200 ok, no-op)");
  const gr = await fetch(BASE);
  const gj = await gr.json();
  const ext = gj.ext || {};
  ext["namecheck-fake"] = { n: "pilot two", t: new Date().toISOString() };
  const pa = await fetch(SURL + "/rest/v1/admin_settings?id=eq.2", {
    method: "PATCH",
    headers: { apikey: SK, Authorization: "Bearer " + SK, "Content-Type": "application/json", Prefer: "return=representation" },
    body: JSON.stringify({ config: ext })
  });
  console.log("3 fake rival planted  :", pa.status, "(want 200/204)");

  console.log("4 duplicate name      :", await post(tok, "Pilot Two"), "(want 409 taken)");
  console.log("5 unique name         :", await post(tok, "Pilot Three"), "(want 429 cooldown with a date)");
  console.log("6 reserved name       :", await post(tok, "Fixturio Team"), "(want 409 reserved)");
  console.log("7 own name re-save    :", await post(tok, "Pilot One"), "(want 200 ok, no-op)");

  const gr2 = await fetch(BASE);
  const ext2 = (await gr2.json()).ext || {};
  delete ext2[TEST_UID];
  delete ext2["namecheck-fake"];
  delete ext2["e9e2addc-eeaa-4462-9916-37662cce9ac3"]; // owner: drop the test-save clock from earlier today
  const pc = await fetch(SURL + "/rest/v1/admin_settings?id=eq.2", {
    method: "PATCH",
    headers: { apikey: SK, Authorization: "Bearer " + SK, "Content-Type": "application/json" },
    body: JSON.stringify({ config: ext2 })
  });
  console.log("8 cleanup             :", pc.status, "ext keys left:", Object.keys(ext2).length);
}
main().catch(function (e) { console.error("test failed:", e && e.message); process.exit(1); });
