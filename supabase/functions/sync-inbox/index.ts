// Returns the signed-in user's staged inbox. Legacy token verification is
// temporary compatibility; never expose the service-role key to clients.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const projectUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const phoneOk = (v: unknown) => /^[0-9]{7,15}$/.test(String(v ?? ""));
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: cors });

async function db(path: string) {
  const response = await fetch(projectUrl + "/rest/v1/" + path, {
    headers: {
      apikey: serviceKey,
      Authorization: "Bearer " + serviceKey,
      "Content-Type": "application/json",
    },
  });
  const raw = await response.text();
  if (!response.ok) throw new Error("database_error_" + response.status);
  return raw ? JSON.parse(raw) : [];
}
async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function tokenMatches(credential: unknown, token: string, tokenHash: string) {
  if (typeof credential === "string") return credential === token;
  if (!credential || typeof credential !== "object") return false;
  const c = credential as Record<string, unknown>;
  return (typeof c.tokenHash === "string" && c.tokenHash === tokenHash) ||
    (Array.isArray(c.tokenHashes) && c.tokenHashes.includes(tokenHash));
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!projectUrl || !serviceKey) return json({ error: "service_not_configured" }, 503);
  try {
    const b = await request.json();
    const me = String(b.me ?? "");
    const tok = String(b.tok ?? "");
    if (!phoneOk(me) || tok.length < 32) return json({ error: "invalid_session" }, 403);
    const users = await db("snichat_users?select=credential&phone=eq." + encodeURIComponent(me));
    if (!Array.isArray(users) || !users.length ||
      !tokenMatches(users[0].credential, tok, await sha256(tok))) {
      return json({ error: "invalid_session" }, 403);
    }
    const rows = await db("snichat_inbox?select=payload,created_at&recipient_phone=eq." +
      encodeURIComponent(me) + "&order=created_at.asc&limit=300");
    const messages = Array.isArray(rows) ? rows.map(row => row.payload).filter(Boolean) : [];
    return json({ ok: true, messages });
  } catch (error) {
    console.error("sync-inbox:", error instanceof Error ? error.message : "unknown_error");
    return json({ error: "sync_failed" }, 500);
  }
});
