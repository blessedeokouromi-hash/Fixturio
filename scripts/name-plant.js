// Plants a temporary rival display name so the duplicate-name alert can be
// tested in the live UI. Removed again by name-cleanup.js.
const BASE = "https://fixturio.vercel.app/api/community";
const SURL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SK = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
async function main() {
  const gr = await fetch(BASE);
  const ext = (await gr.json()).ext || {};
  ext["namecheck-fake"] = { n: "Rival Qz", t: new Date().toISOString() };
  const pa = await fetch(SURL + "/rest/v1/admin_settings?id=eq.2", {
    method: "PATCH",
    headers: { apikey: SK, Authorization: "Bearer " + SK, "Content-Type": "application/json" },
    body: JSON.stringify({ config: ext })
  });
  console.log("plant:", pa.status, "rival=Rival Qz");
}
main().catch(function (e) { console.error("plant failed:", e && e.message); process.exit(1); });
