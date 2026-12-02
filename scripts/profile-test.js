// Live test of the profile name + photo write paths (run via the Community
// audit workflow with script=profile-test.js). Uses the agent's own harness
// account, then cleans everything back off.
const BASE = "https://fixturio.vercel.app/api/community";
const SURL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SK = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const TEST_UID = "86b23b85-c3f4-49aa-a714-5cc63aa1f7c3";
const TEST_EMAIL = "blessedeokouromi@fo.wajo.ai";
const JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAYABgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDTooorzT8CCiiigAooooAKKKKAP//Z";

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
  const nr = await fetch(BASE, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: tok, action: "profile", name: "Fixturio Fan" }) });
  console.log("name-write:", nr.status, JSON.stringify(await nr.json()).slice(0, 200));
  const av = await fetch(BASE, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: tok, action: "avatar", data: "data:image/jpeg;base64," + JPEG }) });
  console.log("avatar-write:", av.status, JSON.stringify(await av.json()).slice(0, 300));
  const gr = await fetch(BASE);
  const gj = await gr.json();
  console.log("readback:", JSON.stringify(gj.ext && gj.ext[TEST_UID]));
  const ext2 = gj.ext || {};
  delete ext2[TEST_UID];
  await fetch(SURL + "/rest/v1/admin_settings?id=eq.2", { method: "PATCH", headers: { apikey: SK, Authorization: "Bearer " + SK, "Content-Type": "application/json" }, body: JSON.stringify({ config: ext2 }) });
  const del = await fetch(SURL + "/storage/v1/object/avatars/" + TEST_UID + "/avatar.jpg", { method: "DELETE", headers: { apikey: SK, Authorization: "Bearer " + SK } });
  console.log("cleanup:", del.status);
}
main().catch(function (e) { console.error("test failed:", e && e.message); process.exit(1); });
