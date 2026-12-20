// Compatibility endpoint for the legacy Snichat client.
// Uses the imported legacy token hashes and service-role access only server-side.
// This is staging code: push delivery and full migration coverage are separate tasks.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const projectUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const phoneOk = (v: unknown) => /^[0-9]{7,15}$/.test(String(v ?? ""));
const sendWindows = new Map<string, number[]>();
function allowSend(phone: string) {
  const now = Date.now();
  const recent = (sendWindows.get(phone) ?? []).filter(ts => now - ts < 60_000);
  if (recent.length >= 120) return false;
  recent.push(now);
  sendWindows.set(phone, recent);
  return true;
}
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: cors });

async function db(path: string, init: RequestInit = {}) {
  if (!projectUrl || !serviceKey) throw new Error("server_not_configured");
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
  if (!response.ok) throw new Error("database_error_" + response.status + ":" + raw.slice(0, 200));
  return raw ? JSON.parse(raw) : null;
}

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}

function tokenMatches(credential: unknown, token: string, tokenHash: string) {
  if (typeof credential === "string") return credential === token;
  if (!credential || typeof credential !== "object") return false;
  const c = credential as Record<string, unknown>;
  if (typeof c.tokenHash === "string" && c.tokenHash === tokenHash) return true;
  return Array.isArray(c.tokenHashes) && c.tokenHashes.includes(tokenHash);
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!projectUrl || !serviceKey) return json({ error: "service_not_configured" }, 503);

  try {
    const b = await request.json();
    const me = String(b.me ?? "");
    const tok = String(b.tok ?? "");
    const id = String(b.id ?? "").slice(0, 40);
    const groupId = String(b.groupId ?? "");
    const text = typeof b.text === "string" ? b.text.slice(0, groupId ? 1000 : 4000) : "";
    const to = String(b.to ?? "");
    const isGroup = Boolean(groupId);
    if (!phoneOk(me) || tok.length < 32 || !id || (!text.trim() && !b.photoId && !b.videoId && !b.audioId)) {
      return json({ error: "invalid_request" }, 400);
    }
    if (!isGroup && (!phoneOk(to) || to === me)) return json({ error: "invalid_recipient" }, 400);
    if (!allowSend(me)) return json({ error: "rate_limited" }, 429);

    const credentials = await db("snichat_users?select=credential&phone=eq." + encodeURIComponent(me));
    if (!Array.isArray(credentials) || !credentials.length) return json({ error: "invalid_session" }, 403);
    const tokenHash = await sha256(tok);
    if (!tokenMatches(credentials[0].credential, tok, tokenHash)) return json({ error: "invalid_session" }, 403);

    let recipients: string[] = [];
    let chatKey = "";
    let groupName = "";
    if (isGroup) {
      const groups = await db("snichat_groups?select=payload&group_id=eq." + encodeURIComponent(groupId));
      if (!Array.isArray(groups) || !groups.length) return json({ error: "group_not_found" }, 404);
      const group = groups[0].payload ?? {};
      const members = Array.isArray(group.members) ? group.members.map(String) : [];
      if (!members.includes(me)) return json({ error: "not_a_group_member" }, 403);
      recipients = members.filter((member: string) => phoneOk(member) && member !== me);
      chatKey = "group_" + groupId;
      groupName = String(group.name ?? "").slice(0, 80);
    } else {
      const users = await db("snichat_users?select=phone&phone=eq." + encodeURIComponent(to));
      if (!Array.isArray(users) || !users.length) return json({ error: "recipient_not_found" }, 404);
      const blocks = await db("snichat_blocks?select=blocker_phone,blocked_phone&or=(" +
        "and(blocker_phone.eq." + encodeURIComponent(me) + ",blocked_phone.eq." + encodeURIComponent(to) + ")," +
        "and(blocker_phone.eq." + encodeURIComponent(to) + ",blocked_phone.eq." + encodeURIComponent(me) + "))");
      if (Array.isArray(blocks) && blocks.length) return json({ error: "blocked" }, 403);
      recipients = [to];
      chatKey = [me, to].sort().join("_");
    }

    const mediaKeys = ["photoId", "videoId", "audioId"].filter(key => b[key]);
    if (mediaKeys.length > 1) return json({ error: "invalid_media" }, 400);
    let mediaPayload: Record<string, unknown> | null = null;
    let mediaType: string | null = null;
    if (mediaKeys.length) {
      const key = mediaKeys[0];
      const mediaId = String(b[key]);
      const rows = await db("snichat_media?select=media_type,owner_phone,payload&media_id=eq." + encodeURIComponent(mediaId));
      if (!Array.isArray(rows) || !rows.length) return json({ error: "media_not_found" }, 400);
      mediaPayload = rows[0].payload ?? {};
      mediaType = String(rows[0].media_type);
      const payload = mediaPayload as Record<string, unknown>;
      const expiresAt = Number(payload.expiresAt ?? 0);
      const valid = rows[0].owner_phone === me && payload.uploaded === true &&
        (!expiresAt || expiresAt > Date.now()) &&
        (isGroup ? String(payload.groupId ?? "") === groupId : String(payload.chat ?? "") === chatKey);
      if (!valid) return json({ error: "media_not_authorized" }, 403);
    }

    const message = {
      from: me,
      name: String(b.name ?? "").slice(0, 30),
      id,
      text,
      photoId: b.photoId ? String(b.photoId) : null,
      videoId: b.videoId ? String(b.videoId) : null,
      audioId: b.audioId ? String(b.audioId) : null,
      replyTo: b.replyTo && typeof b.replyTo === "object" ? {
        id: String(b.replyTo.id ?? "").slice(0, 60),
        text: String(b.replyTo.text ?? "").slice(0, 180),
      } : null,
      ...(isGroup ? { groupId, groupName } : {}),
      ts: Date.now(),
    };
    const historyRow = {
      chat_key: chatKey,
      sender_phone: me,
      message_id: id,
      payload: message,
      sent_at: new Date(message.ts).toISOString(),
    };
    await db("snichat_messages?on_conflict=chat_key,sender_phone,message_id", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify(historyRow),
    });

    const inboxRows = recipients.map(recipient => ({
      recipient_phone: recipient,
      sender_phone: me,
      message_id: id,
      group_id: isGroup ? groupId : "",
      payload: message,
      created_at: new Date(message.ts).toISOString(),
    }));
    if (inboxRows.length) {
      await db("snichat_inbox?on_conflict=recipient_phone,sender_phone,message_id,group_id", {
        method: "POST",
        headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
        body: JSON.stringify(inboxRows),
      });
    }
    const pushSecret = Deno.env.get("SNICHAT_INTERNAL_PUSH_SECRET") ?? "";
    if (pushSecret && recipients.length) {
      const pushBody = message.text.trim() || (message.photoId ? "📷 Фото" : message.videoId ? "🎬 Видео" : message.audioId ? "🎤 Голосовое сообщение" : "Новое сообщение");
      try {
        const pushResponse = await fetch(projectUrl + "/functions/v1/push-delivery", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-snichat-internal-secret": pushSecret,
          },
          body: JSON.stringify({
            recipients,
            title: isGroup ? groupName : (message.name || ("+" + me)),
            body: pushBody,
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (!pushResponse.ok) console.warn("push delivery unavailable:", pushResponse.status);
      } catch (pushError) {
        console.warn("push delivery failed:", pushError instanceof Error ? pushError.message : "unknown_error");
      }
    }
    return json({ ok: true, ts: message.ts });
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown_error";
    console.error("send-message:", message);
    return json({ error: "send_failed" }, 500);
  }
});
