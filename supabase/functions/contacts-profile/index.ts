// Staging compatibility endpoints for contact lookup, blocks and profiles.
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
  if (!phoneOk(me) || token.length < 32) return false;
  const rows = await db("snichat_users?select=credential&phone=eq." + encodeURIComponent(me));
  return Array.isArray(rows) && rows.length > 0 &&
    tokenMatches(rows[0].credential, token, await sha256(token));
}
function safeProfile(phone: string, profile: Record<string, unknown>, credential: unknown) {
  const user = credential && typeof credential === "object" ? credential as Record<string, unknown> : {};
  return {
    phone,
    name: String(profile.name ?? user.name ?? "").slice(0, 30),
    avatar: typeof profile.avatar === "string" ? profile.avatar : "",
    about: typeof profile.about === "string" ? profile.about : "",
  };
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!projectUrl || !serviceKey) return json({ error: "service_not_configured" }, 503);
  try {
    const b = await request.json();
    const me = String(b.me ?? "");
    if (!await authenticate(me, String(b.tok ?? ""))) return json({ error: "invalid_session" }, 403);
    const action = String(b.action ?? "");
    if (action === "presence.set") {
      const now = new Date().toISOString();
      await db("snichat_presence?on_conflict=phone", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ phone: me, last_seen: now, updated_at: now }),
      });
      return json({ ok: true });
    }
    if (action === "presence.list") {
      const phones: string[] = Array.isArray(b.phones)
        ? [...new Set<string>(b.phones.slice(0, 100).map((p: unknown) => String(p)).filter((p: string) => phoneOk(p)))]
        : [];
      if (!phones.length) return json({});
      const rows = await db("snichat_presence?select=phone,last_seen&phone=in.(" +
        phones.map((p: string) => encodeURIComponent(p)).join(",") + ")");
      const result: Record<string, { lastSeen: number; online: boolean }> = {};
      for (const phone of phones) result[phone] = { lastSeen: 0, online: false };
      const nowMs = Date.now();
      if (Array.isArray(rows)) for (const row of rows) {
        const lastSeen = Date.parse(String(row.last_seen ?? "")) || 0;
        result[String(row.phone)] = { lastSeen, online: lastSeen > 0 && nowMs - lastSeen < 60_000 };
      }
      return json(result);
    }
    if (action === "contacts.find") {
      const phone = String(b.phone ?? "").replace(/\D/g, "");
      if (!phoneOk(phone) || phone === me) return json({ error: "invalid_phone" }, 400);
      const users = await db("snichat_users?select=phone,credential&phone=eq." + encodeURIComponent(phone));
      if (!Array.isArray(users) || !users.length) return json({ found: false });
      const profiles = await db("snichat_profiles?select=profile&phone=eq." + encodeURIComponent(phone));
      const profile = Array.isArray(profiles) && profiles.length ? profiles[0].profile ?? {} : {};
      const contact = safeProfile(phone, profile, users[0].credential);
      return json({ found: true, contact: { phone: contact.phone, name: contact.name } });
    }
    if (action === "contacts.match") {
      const phones: string[] = Array.isArray(b.phones)
        ? [...new Set<string>(b.phones.slice(0, 100).map((p: unknown) => String(p)).filter((p: string) => phoneOk(p) && p !== me))]
        : [];
      if (!phones.length) return json({ contacts: [] });
      const users = await db("snichat_users?select=phone,credential&phone=in.(" +
        phones.map((p: string) => encodeURIComponent(String(p))).join(",") + ")");
      const result = Array.isArray(users) ? users : [];
      if (!result.length) return json({ contacts: [] });
      const profiles = await db("snichat_profiles?select=phone,profile&phone=in.(" +
        result.map((u: Record<string, unknown>) => encodeURIComponent(String(u.phone))).join(",") + ")");
      const byPhone = new Map<string, Record<string, unknown>>((Array.isArray(profiles) ? profiles : []).map((p: Record<string, unknown>) =>
        [String(p.phone), (p.profile && typeof p.profile === "object" ? p.profile : {}) as Record<string, unknown>]));
      return json({ contacts: result.map((u: Record<string, unknown>) => {
        const profile = safeProfile(String(u.phone), byPhone.get(String(u.phone)) ?? ({} as Record<string, unknown>), u.credential);
        return { phone: profile.phone, name: profile.name };
      }) });
    }
    if (action === "contacts.blocked") {
      const rows = await db("snichat_blocks?select=blocked_phone&blocker_phone=eq." + encodeURIComponent(me));
      return json({ phones: Array.isArray(rows) ? rows.map((r: Record<string, unknown>) => String(r.blocked_phone)) : [] });
    }
    if (action === "contacts.block") {
      const phone = String(b.phone ?? "");
      const blocked = Boolean(b.blocked);
      if (!phoneOk(phone) || phone === me) return json({ error: "invalid_phone" }, 400);
      if (blocked) {
        await db("snichat_blocks?on_conflict=blocker_phone,blocked_phone", {
          method: "POST",
          headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
          body: JSON.stringify({ blocker_phone: me, blocked_phone: phone }),
        });
        await db("snichat_inbox?recipient_phone=eq." + encodeURIComponent(me) +
          "&sender_phone=eq." + encodeURIComponent(phone), { method: "DELETE", headers: { Prefer: "return=minimal" } });
      } else {
        await db("snichat_blocks?blocker_phone=eq." + encodeURIComponent(me) +
          "&blocked_phone=eq." + encodeURIComponent(phone), { method: "DELETE", headers: { Prefer: "return=minimal" } });
      }
      return json({ ok: true, blocked });
    }
    if (action === "profile.get") {
      const phone = String(b.phone ?? "");
      if (!phoneOk(phone)) return json({ error: "invalid_phone" }, 400);
      const users = await db("snichat_users?select=phone,credential&phone=eq." + encodeURIComponent(phone));
      if (!Array.isArray(users) || !users.length) return json({ error: "user_not_found" }, 404);
      const profiles = await db("snichat_profiles?select=profile&phone=eq." + encodeURIComponent(phone));
      const profile = Array.isArray(profiles) && profiles.length ? profiles[0].profile ?? {} : {};
      return json(safeProfile(phone, profile, users[0].credential));
    }
    if (action === "profile.update") {
      const name = String(b.name ?? "").trim().slice(0, 30);
      const avatar = String(b.avatar ?? "");
      const about = String(b.about ?? "").trim().slice(0, 160);
      if (avatar.length > 120000 || (avatar && !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(avatar))) {
        return json({ error: "invalid_avatar" }, 400);
      }
      const profiles = await db("snichat_profiles?select=profile&phone=eq." + encodeURIComponent(me));
      const old = Array.isArray(profiles) && profiles.length ? profiles[0].profile ?? {} : {};
      const profile = { ...old, name, avatar, about, updatedAt: Date.now() };
      await db("snichat_profiles?on_conflict=phone", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ phone: me, profile, updated_at: new Date().toISOString() }),
      });
      const users = await db("snichat_users?select=credential&phone=eq." + encodeURIComponent(me));
      if (Array.isArray(users) && users.length && users[0].credential && typeof users[0].credential === "object") {
        const credential = { ...users[0].credential, name };
        await db("snichat_users?phone=eq." + encodeURIComponent(me), {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ credential, updated_at: new Date().toISOString() }),
        });
      }
      return json({ phone: me, name, avatar, about });
    }
    return json({ error: "unknown_action" }, 400);
  } catch (error) {
    console.error("contacts-profile:", error instanceof Error ? error.message : "unknown_error");
    return json({ error: "request_failed" }, 500);
  }
});
