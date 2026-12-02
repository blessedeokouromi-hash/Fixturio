// Removes every name-rule test trace: the fake rival and the owner's test
// save (their display name then falls back to their email prefix, which is
// the same name they have now).
const SURL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SK = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
async function main() {
  const gr = await fetch("https://fixturio.vercel.app/api/community");
  const ext = (await gr.json()).ext || {};
  delete ext["namecheck-fake"];
  delete ext["e9e2addc-eeaa-4462-9916-37662cce9ac3"];
  delete ext["86b23b85-c3f4-49aa-a714-5cc63aa1f7c3"];
  const pa = await fetch(SURL + "/rest/v1/admin_settings?id=eq.2", {
    method: "PATCH",
    headers: { apikey: SK, Authorization: "Bearer " + SK, "Content-Type": "application/json" },
    body: JSON.stringify({ config: ext })
  });
  const chk = await fetch("https://fixturio.vercel.app/api/community");
  console.log("cleanup:", pa.status, "ext now:", JSON.stringify((await chk.json()).ext));
}
main().catch(function (e) { console.error("cleanup failed:", e && e.message); process.exit(1); });
