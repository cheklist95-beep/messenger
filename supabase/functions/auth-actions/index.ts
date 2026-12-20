// Snichat phone/password auth bridge for the staging compatibility API.
// Each successful login creates a separate device session. Only token hashes are stored.
import { scrypt } from "npm:scrypt-js@3.0.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const projectUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const phoneOk = (v: unknown) => /^[0-9]{7,15}$/.test(String(v ?? ""));
const attempts = new Map<string, number[]>();
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: cors });

async function db(path: string, init: RequestInit = {}) {
  if (!projectUrl || !serviceKey) throw new Error("service_not_configured");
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
function limited(key: string) {
  const now = Date.now();
  const recent = (attempts.get(key) ?? []).filter((ts) => now - ts < 15 * 60_000);
  if (recent.length >= 8) return false;
  recent.push(now);
  attempts.set(key, recent);
  return true;
}
function hex(bytes: Uint8Array) {
  return [...bytes].map((v) => v.toString(16).padStart(2, "0")).join("");
}
function fromHex(value: string) {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) return null;
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
async function sha256(value: string) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}
function equalBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
async function makePasswordHash(password: string, saltHex: string) {
  const salt = fromHex(saltHex);
  if (!salt || salt.length !== 16) throw new Error("invalid_salt");
  const derived = await scrypt(new TextEncoder().encode(password), salt, 16384, 8, 1, 64);
  return hex(derived);
}
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return hex(bytes);
}
function tokenMatches(credential: Record<string, unknown>, token: string, tokenHash: string) {
  if (typeof credential.tokenHash === "string" && credential.tokenHash === tokenHash) return true;
  return Array.isArray(credential.tokenHashes) && credential.tokenHashes.includes(tokenHash);
}
async function issueSession(phone: string, credential: Record<string, unknown>, name: string) {
  const token = randomToken();
  const hashes = Array.isArray(credential.tokenHashes)
    ? credential.tokenHashes.filter((v): v is string => typeof v === "string")
    : [];
  hashes.push(await sha256(token));
  const { tokenHash: _oldTokenHash, ...base } = credential;
  const next = { ...base, tokenHashes: hashes.slice(-20), lastLogin: Date.now() };
  await db("snichat_users?phone=eq." + encodeURIComponent(phone), {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ credential: next, updated_at: new Date().toISOString() }),
  });
  return json({ ok: true, token, mode: "login", name: String(credential.name ?? name).slice(0, 30) });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!projectUrl || !serviceKey) return json({ error: "service_not_configured" }, 503);
  try {
    const body = await request.json();
    const action = String(body.action ?? "");
    const phone = String(body.me ?? "").replace(/\D/g, "");
    const password = String(body.password ?? "");
    const token = String(body.tok ?? "");
    if (!phoneOk(phone)) return json({ error: "invalid_phone" }, 400);

    if (action === "verify" || action === "logout") {
      if (token.length !== 64) return json({ error: "invalid_session" }, 403);
      const rows = await db("snichat_users?select=credential&phone=eq." + encodeURIComponent(phone));
      if (!Array.isArray(rows) || !rows.length || !rows[0].credential || typeof rows[0].credential !== "object") {
        return json({ error: "invalid_session" }, 403);
      }
      const credential = rows[0].credential as Record<string, unknown>;
      const hash = await sha256(token);
      if (!tokenMatches(credential, token, hash)) return json({ error: "invalid_session" }, 403);
      if (action === "verify") return json({ ok: true });
      const hashes = Array.isArray(credential.tokenHashes)
        ? credential.tokenHashes.filter((v): v is string => typeof v === "string" && v !== hash)
        : [];
      const { tokenHash: _oldTokenHash, ...base } = credential;
      const next = { ...base, tokenHashes: hashes };
      await db("snichat_users?phone=eq." + encodeURIComponent(phone), {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ credential: next, updated_at: new Date().toISOString() }),
      });
      return json({ ok: true });
    }

    if (action !== "register" && action !== "login") return json({ error: "unknown_action" }, 400);
    if (password.length < 10 || password.length > 128) {
      return json({ error: "Введите пароль от 10 до 128 символов" }, 400);
    }
    if (!limited(phone)) return json({ error: "Слишком много попыток. Попробуйте позже." }, 429);

    const rows = await db("snichat_users?select=credential&phone=eq." + encodeURIComponent(phone));
    const existing = Array.isArray(rows) && rows.length ? rows[0].credential : null;
    if (action === "register") {
      if (existing && !(typeof existing === "string" && body.legacyTok === existing)) {
        return json({ error: "Аккаунт уже существует. Войдите." }, 409);
      }
      const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
      const passwordHash = await makePasswordHash(password, salt);
      const newToken = randomToken();
      const credential = {
        salt,
        passwordHash,
        tokenHashes: [await sha256(newToken)],
        name: String(body.name ?? "").trim().slice(0, 30),
        createdAt: Date.now(),
      };
      if (typeof existing === "string") {
        await db("snichat_users?phone=eq." + encodeURIComponent(phone), {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ credential, updated_at: new Date().toISOString() }),
        });
      } else {
        const response = await fetch(projectUrl + "/rest/v1/snichat_users", {
          method: "POST",
          headers: {
            apikey: serviceKey,
            Authorization: "Bearer " + serviceKey,
            "Content-Type": "application/json",
            Prefer: "return=minimal",
          },
          body: JSON.stringify({ phone, credential }),
        });
        if (response.status === 409) return json({ error: "Аккаунт уже существует. Войдите." }, 409);
        if (!response.ok) throw new Error("database_error_" + response.status);
      }
      return json({ ok: true, token: newToken, mode: "registered", name: credential.name });
    }

    if (!existing || typeof existing !== "object" || typeof existing.passwordHash !== "string" ||
      typeof existing.salt !== "string") {
      return json({ error: "Неверный номер или пароль" }, 401);
    }
    const candidate = fromHex(await makePasswordHash(password, String(existing.salt)));
    const expected = fromHex(String(existing.passwordHash));
    if (!candidate || !expected || !equalBytes(candidate, expected)) {
      return json({ error: "Неверный номер или пароль" }, 401);
    }
    return await issueSession(phone, existing as Record<string, unknown>, "");
  } catch (error) {
    console.error("auth-actions:", error instanceof Error ? error.message : "unknown_error");
    return json({ error: "auth_request_failed" }, 500);
  }
});
