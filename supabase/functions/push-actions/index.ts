// Staging push registration compatibility. Delivery is intentionally separate.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Cache-Control": "no-store",
};
const projectUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const phoneOk = (v: unknown) => /^[0-9]{7,15}$/.test(String(v ?? ""));
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: cors });

async function db(path: string, init: RequestInit = {}) {
  const response = await fetch(projectUrl + "/rest/v1/" + path, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: "Bearer " + serviceKey,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const raw = await response.text();
  if (!response.ok) throw new Error("database_error_" + response.status);
  return raw ? JSON.parse(raw) : null;
}
async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function tokenMatches(credential: unknown, token: string, hash: string) {
  if (typeof credential === "string") return credential === token;
  if (!credential || typeof credential !== "object") return false;
  const c = credential as Record<string, unknown>;
  return (typeof c.tokenHash === "string" && c.tokenHash === hash) ||
    (Array.isArray(c.tokenHashes) && c.tokenHashes.includes(hash));
}
async function authenticate(me: string, token: string) {
  if (!phoneOk(me) || token.length !== 64) return false;
  const rows = await db("snichat_users?select=credential&phone=eq." + encodeURIComponent(me));
  return Array.isArray(rows) && rows.length > 0 &&
    tokenMatches(rows[0].credential, token, await sha256(token));
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method === "GET") {
    const key = Deno.env.get("VAPID_PUBLIC") ?? "";
    if (!key) return new Response("push_not_configured", { status: 503, headers: cors });
    return new Response(key, { status: 200, headers: { ...cors, "Content-Type": "text/plain; charset=utf-8" } });
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!projectUrl || !serviceKey) return json({ error: "service_not_configured" }, 503);
  try {
    const b = await request.json();
    const me = String(b.me ?? "");
    const tok = String(b.tok ?? "");
    if (!await authenticate(me, tok)) return json({ error: "invalid_session" }, 403);
    const action = String(b.action ?? "");
    const rows = await db("snichat_push?select=web_subscription,fcm_tokens&phone=eq." + encodeURIComponent(me));
    const current = Array.isArray(rows) && rows.length ? rows[0] : {};
    let subscription = current.web_subscription ?? null;
    let tokens = Array.isArray(current.fcm_tokens) ? current.fcm_tokens.filter((v: unknown) => typeof v === "string") : [];

    if (action === "fcm.register") {
      const token = String(b.token ?? "").trim();
      if (token.length < 20 || token.length > 4096) return json({ error: "invalid_push_token" }, 400);
      tokens = [...tokens.filter((v: string) => v !== token), token].slice(-10);
    } else if (action === "web.subscribe") {
      const sub = b.sub;
      if (!sub || typeof sub !== "object" || typeof sub.endpoint !== "string" ||
          !sub.endpoint.startsWith("https://") || sub.endpoint.length > 4096) {
        return json({ error: "invalid_subscription" }, 400);
      }
      subscription = sub;
    } else {
      return json({ error: "unknown_action" }, 400);
    }

    await db("snichat_push?on_conflict=phone", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({
        phone: me,
        web_subscription: subscription,
        fcm_tokens: tokens,
        updated_at: new Date().toISOString(),
      }),
    });
    return json({ ok: true });
  } catch (error) {
    console.error("push-actions:", error instanceof Error ? error.message : "unknown_error");
    return json({ error: "push_registration_failed" }, 500);
  }
});
