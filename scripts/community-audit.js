// Read-only audit: who exists, who owns the community rows, who holds wallets.
const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: key, Authorization: "Bearer " + key };
async function get(path) {
  const r = await fetch(url.replace(/\/$/, "") + path, { headers: H });
  const t = await r.text();
  try { return JSON.parse(t); } catch (e) { return { raw: t.slice(0, 200), status: r.status }; }
}
(async () => {
  const users = await get("/auth/v1/admin/users?per_page=50");
  const list = (users.users || users.data || []).map(u => ({ id: u.id, email: u.email, created: u.created_at }));
  const posts = await get("/rest/v1/community_posts?select=uid,name,kind,code,created&order=created.desc&limit=30");
  const wallets = await get("/rest/v1/wallets?select=user_id,balance");
  const profs = await get("/rest/v1/community_profiles?select=uid,bio");
  const follows = await get("/rest/v1/community_follows?select=*");
  console.log(JSON.stringify({ users: list, posts, wallets, profiles: profs, follows }, null, 1));
})().catch(e => { console.error("AUDIT_FAIL", e && e.message); process.exit(1); });
