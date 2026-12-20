// Staging compatibility endpoints for Snichat group lifecycle.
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

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!projectUrl || !serviceKey) return json({ error: "service_not_configured" }, 503);
  try {
    const b = await request.json();
    const me = String(b.me ?? "");
    if (!await authenticate(me, String(b.tok ?? ""))) return json({ error: "invalid_session" }, 403);
    const action = String(b.action ?? "");
    if (action === "list") {
      const rows = await db("snichat_groups?select=group_id,payload&order=updated_at.desc");
      const groups = Array.isArray(rows) ? rows.map(r => r.payload).filter((g: Record<string, unknown>) =>
        Array.isArray(g.members) && g.members.includes(me)) : [];
      return json({ groups });
    }
    if (action === "create") {
      const name = String(b.name ?? "").trim().slice(0, 40);
      const members: string[] = Array.isArray(b.members)
        ? [...new Set<string>(b.members.map((v: unknown) => String(v)).filter((p: string) => phoneOk(p) && p !== me))].slice(0, 49)
        : [];
      if (name.length < 2 || !members.length) return json({ error: "invalid_group" }, 400);
      const users = await db("snichat_users?select=phone&phone=in.(" +
        members.map(p => encodeURIComponent(p)).join(",") + ")");
      if (!Array.isArray(users) || users.length !== members.length) return json({ error: "member_not_found" }, 400);
      const id = crypto.randomUUID();
      const now = Date.now();
      const group = { id, name, owner: me, members: [me, ...members], createdAt: now, updatedAt: now };
      await db("snichat_groups", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ group_id: id, owner_phone: me, payload: group, updated_at: new Date(now).toISOString() }),
      });
      return json({ group });
    }
    const id = String(b.groupId ?? "");
    if (!id) return json({ error: "invalid_group" }, 400);
    const rows = await db("snichat_groups?select=payload&group_id=eq." + encodeURIComponent(id));
    if (!Array.isArray(rows) || !rows.length) return json({ error: "group_not_found" }, 404);
    const group = rows[0].payload ?? {};
    const members: string[] = Array.isArray(group.members) ? group.members.map(String) : [];
    if (!members.includes(me)) return json({ error: "not_a_group_member" }, 403);
    if (action === "leave") {
      if (String(group.owner) === me) return json({ error: "owner_cannot_leave" }, 403);
      group.members = members.filter(p => p !== me);
    } else {
      if (String(group.owner) !== me) return json({ error: "owner_only" }, 403);
      if (action === "delete") {
        await db("snichat_groups?group_id=eq." + encodeURIComponent(id), {
          method: "DELETE", headers: { Prefer: "return=minimal" },
        });
        return json({ ok: true });
      }
      if (action === "rename") {
        const name = String(b.name ?? "").trim().slice(0, 40);
        if (name.length < 2) return json({ error: "invalid_name" }, 400);
        group.name = name;
      } else if (action === "add") {
        const phone = String(b.phone ?? "");
        if (!phoneOk(phone) || phone === me) return json({ error: "invalid_phone" }, 400);
        if (!members.includes(phone)) {
          if (members.length >= 50) return json({ error: "group_full" }, 409);
          const users = await db("snichat_users?select=phone&phone=eq." + encodeURIComponent(phone));
          if (!Array.isArray(users) || !users.length) return json({ error: "user_not_found" }, 404);
          members.push(phone);
        }
        group.members = members;
      } else if (action === "remove") {
        const phone = String(b.phone ?? "");
        if (phone === String(group.owner)) return json({ error: "cannot_remove_owner" }, 400);
        group.members = members.filter(p => p !== phone);
      } else {
        return json({ error: "unknown_action" }, 400);
      }
    }
    group.updatedAt = Date.now();
    await db("snichat_groups?group_id=eq." + encodeURIComponent(id), {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ payload: group, updated_at: new Date(group.updatedAt).toISOString() }),
    });
    return json({ ok: true, group });
  } catch (error) {
    console.error("group-actions:", error instanceof Error ? error.message : "unknown_error");
    return json({ error: "group_action_failed" }, 500);
  }
});
