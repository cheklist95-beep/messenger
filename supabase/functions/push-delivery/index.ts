// Internal Firebase Cloud Messaging delivery for Snichat.
// This endpoint is not a public client API: it requires a shared internal secret.
const cors = { "Cache-Control": "no-store" };
const projectUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const internalSecret = Deno.env.get("SNICHAT_INTERNAL_PUSH_SECRET") ?? "";
const accountJson = Deno.env.get("FCM_SERVICE_ACCOUNT_JSON") ?? "";
let cachedAccessToken = "";
let cachedAccessUntil = 0;

function b64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function encodeText(value: string) {
  return b64url(new TextEncoder().encode(value));
}
function pemBytes(pem: string) {
  const clean = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = atob(clean);
  return Uint8Array.from(binary, ch => ch.charCodeAt(0));
}
async function accessToken(account: Record<string, unknown>) {
  if (cachedAccessToken && cachedAccessUntil > Date.now() + 60_000) return cachedAccessToken;
  const email = String(account.client_email ?? "");
  const privateKey = String(account.private_key ?? "");
  if (!email || !privateKey) throw new Error("invalid_fcm_service_account");
  const now = Math.floor(Date.now() / 1000);
  const header = encodeText(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = encodeText(JSON.stringify({
    iss: email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = header + "." + claim;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemBytes(privateKey),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned),
  ));
  const assertion = unsigned + "." + b64url(signature);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.access_token !== "string") {
    throw new Error("fcm_oauth_failed_" + response.status);
  }
  cachedAccessToken = data.access_token;
  cachedAccessUntil = Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000;
  return cachedAccessToken;
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return new Response("method_not_allowed", { status: 405, headers: cors });
  if (!internalSecret || request.headers.get("x-snichat-internal-secret") !== internalSecret) {
    return new Response("forbidden", { status: 403, headers: cors });
  }
  if (!projectUrl || !serviceKey || !accountJson) {
    return Response.json({ ok: false, skipped: "push_not_configured" }, { status: 503, headers: cors });
  }
  try {
    const body = await request.json();
    const recipients: string[] = Array.isArray(body.recipients)
      ? [...new Set<string>(body.recipients.map((v: unknown) => String(v)).filter((v: string) => /^[0-9]{7,15}$/.test(v)))].slice(0, 50)
      : [];
    const title = String(body.title ?? "Snichat").slice(0, 60);
    const messageBody = String(body.body ?? "Новое сообщение").slice(0, 180);
    if (!recipients.length) return Response.json({ ok: true, sent: 0 }, { headers: cors });

    const account = JSON.parse(accountJson) as Record<string, unknown>;
    const projectId = String(account.project_id ?? "");
    if (!projectId) throw new Error("missing_fcm_project_id");
    const rowsResponse = await fetch(projectUrl + "/rest/v1/snichat_push?select=phone,fcm_tokens&phone=in.(" +
      recipients.map(encodeURIComponent).join(",") + ")", {
        headers: {
          apikey: serviceKey,
          Authorization: "Bearer " + serviceKey,
        },
      });
    if (!rowsResponse.ok) throw new Error("push_token_lookup_failed_" + rowsResponse.status);
    const rows = await rowsResponse.json();
    const targets = (Array.isArray(rows) ? rows : []).flatMap((row: Record<string, unknown>) =>
      Array.isArray(row.fcm_tokens) ? row.fcm_tokens.filter((token: unknown) =>
        typeof token === "string" && token.length >= 20 && token.length <= 4096) : []
    );
    if (!targets.length) return Response.json({ ok: true, sent: 0 }, { headers: cors });

    const bearer = await accessToken(account);
    const results = await Promise.allSettled(targets.map(async (token: string) => {
      const response = await fetch("https://fcm.googleapis.com/v1/projects/" + encodeURIComponent(projectId) + "/messages:send", {
        method: "POST",
        headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: {
            token,
            notification: { title, body: messageBody },
            android: { priority: "HIGH" },
          },
        }),
      });
      if (!response.ok) throw new Error("fcm_send_failed_" + response.status);
      return true;
    }));
    const sent = results.filter(result => result.status === "fulfilled").length;
    return Response.json({ ok: true, sent, failed: results.length - sent }, { headers: cors });
  } catch (error) {
    console.error("push-delivery:", error instanceof Error ? error.message : "unknown_error");
    return Response.json({ ok: false, error: "push_delivery_failed" }, { status: 500, headers: cors });
  }
});
