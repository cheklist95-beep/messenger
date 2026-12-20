// Staging compatibility actions for the existing Snichat client.
// Implements delivered acknowledgements and sender-owned text edit/delete.
// Service-role credentials remain exclusively in this Edge Function.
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
    const tok = String(b.tok ?? "");
    if (!await authenticate(me, tok)) return json({ error: "invalid_session" }, 403);
    const action = String(b.action ?? "");
    if (action === "chat.delete") {
      const phone = String(b.phone ?? "");
      if (!phoneOk(phone) || phone === me) return json({ error: "invalid_phone" }, 400);
      await db("snichat_inbox?recipient_phone=eq." + encodeURIComponent(me) +
        "&sender_phone=eq." + encodeURIComponent(phone), {
          method: "DELETE",
          headers: { Prefer: "return=minimal" },
        });
      return json({ ok: true });
    }
    if (action === "read") {
      // Inbox entries are acknowledged on receipt; read state is held client-side
      // until a durable receipt table is introduced in the next migration.
      return json({ ok: true });
    }
    if (action === "ack") {
      const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(String))].slice(0, 200) : [];
      const from = String(b.from ?? "");
      const groupId = String(b.groupId ?? "");
      if (!ids.length || !phoneOk(from)) return json({ error: "invalid_request" }, 400);
      const groupFilter = groupId ? "&group_id=eq." + encodeURIComponent(groupId) : "&group_id=eq.";
      await db("snichat_inbox?recipient_phone=eq." + encodeURIComponent(me) +
        "&sender_phone=eq." + encodeURIComponent(from) + groupFilter +
        "&message_id=in.(" + ids.map(id => encodeURIComponent(String(id))).join(",") + ")", {
          method: "DELETE",
          headers: { Prefer: "return=minimal" },
        });
      return json({ ok: true });
    }
    if (action !== "edit" && action !== "delete") return json({ error: "unknown_action" }, 400);
    const id = String(b.id ?? "").slice(0, 40);
    const groupId = String(b.groupId ?? "");
    const to = String(b.to ?? "");
    if (!id || (!groupId && (!phoneOk(to) || to === me))) return json({ error: "invalid_request" }, 400);
    let chatKey = "";
    let recipients: string[] = [];
    if (groupId) {
      const groups = await db("snichat_groups?select=payload&group_id=eq." + encodeURIComponent(groupId));
      if (!Array.isArray(groups) || !groups.length) return json({ error: "group_not_found" }, 404);
      const group = groups[0].payload ?? {};
      const members = Array.isArray(group.members) ? group.members.map(String) : [];
      if (!members.includes(me)) return json({ error: "not_a_group_member" }, 403);
      chatKey = "group_" + groupId;
      recipients = members.filter((p: string) => phoneOk(p) && p !== me);
    } else {
      const blocks = await db("snichat_blocks?select=blocker_phone&or=(" +
        "and(blocker_phone.eq." + encodeURIComponent(me) + ",blocked_phone.eq." + encodeURIComponent(to) + ")," +
        "and(blocker_phone.eq." + encodeURIComponent(to) + ",blocked_phone.eq." + encodeURIComponent(me) + "))");
      if (Array.isArray(blocks) && blocks.length) return json({ error: "blocked" }, 403);
      chatKey = [me, to].sort().join("_");
      recipients = [to];
    }
    const rows = await db("snichat_messages?select=payload&chat_key=eq." +
      encodeURIComponent(chatKey) + "&sender_phone=eq." + encodeURIComponent(me) +
      "&message_id=eq." + encodeURIComponent(id) + "&limit=1");
    if (!Array.isArray(rows) || !rows.length) return json({ error: "message_not_found" }, 404);
    const payload = rows[0].payload ?? {};
    if (payload.from !== me || payload.photoId || payload.videoId || payload.audioId || payload.deleted) {
      return json({ error: "message_not_editable" }, 403);
    }
    const deleting = action === "delete";
    const nextText = deleting ? "" : (typeof b.text === "string" ? b.text.trim().slice(0, 1000) : "");
    if (!deleting && !nextText) return json({ error: "empty_text" }, 400);
    const updated = { ...payload, text: nextText, deleted: deleting, edited: !deleting };
    const filter = "chat_key=eq." + encodeURIComponent(chatKey) +
      "&sender_phone=eq." + encodeURIComponent(me) + "&message_id=eq." + encodeURIComponent(id);
    await db("snichat_messages?" + filter, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ payload: updated }),
    });
    for (const recipient of recipients) {
      const inboxFilter = "recipient_phone=eq." + encodeURIComponent(recipient) +
        "&sender_phone=eq." + encodeURIComponent(me) +
        "&message_id=eq." + encodeURIComponent(id) +
        (groupId ? "&group_id=eq." + encodeURIComponent(groupId) : "&group_id=eq.");
      await db("snichat_inbox?" + inboxFilter, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ payload: updated }),
      });
    }
    return json({ ok: true });
  } catch (error) {
    console.error("chat-actions:", error instanceof Error ? error.message : "unknown_error");
    return json({ error: "chat_action_failed" }, 500);
  }
});
