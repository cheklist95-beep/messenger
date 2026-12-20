// Staging media compatibility for direct and group chats.
// Uses the existing private chat-photos Storage bucket. Never expose service role.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const projectUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const bucket = Deno.env.get("SNICHAT_MEDIA_BUCKET") || "chat-photos";
const phoneOk = (v: unknown) => /^[0-9]{7,15}$/.test(String(v ?? ""));
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: cors });
async function rest(path: string, init: RequestInit = {}) {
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
async function storage(path: string, init: RequestInit = {}) {
  const response = await fetch(projectUrl + "/storage/v1" + path, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: "Bearer " + serviceKey,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const raw = await response.text();
  let data: Record<string, unknown> = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { /* provider may return text */ }
  if (!response.ok) throw new Error("storage_error_" + response.status);
  return data;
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
  const rows = await rest("snichat_users?select=credential&phone=eq." + encodeURIComponent(me));
  return Array.isArray(rows) && rows.length > 0 &&
    tokenMatches(rows[0].credential, token, await sha256(token));
}
function directChat(a: string, b: string) { return [a, b].sort().join("_"); }
function extension(kind: string, mime: string) {
  if (kind === "photo") return ({ "image/jpeg":"jpg", "image/png":"png", "image/webp":"webp", "image/gif":"gif" } as Record<string,string>)[mime] || "";
  if (kind === "video") return ({ "video/mp4":"mp4", "video/webm":"webm", "video/quicktime":"mov", "video/3gpp":"3gp", "video/x-m4v":"m4v" } as Record<string,string>)[mime] || "";
  return /mp4|m4a/i.test(mime) ? "m4a" : /ogg/i.test(mime) ? "ogg" : /mpeg/i.test(mime) ? "mp3" : /wav/i.test(mime) ? "wav" : "webm";
}
function validMedia(kind: string, mime: string, size: number) {
  if (kind === "photo") return /^image\/(jpeg|png|webp|gif)$/i.test(mime) && size > 0 && size <= 8 * 1024 * 1024;
  if (kind === "video") return /^video\/(mp4|webm|quicktime|3gpp|x-m4v)$/i.test(mime) && size > 0 && size <= 50 * 1024 * 1024;
  if (kind === "audio") return /^audio\/(webm|ogg|mp4|mpeg|wav|x-m4a)(;.*)?$/i.test(mime) && size > 0 && size <= 15 * 1024 * 1024;
  return false;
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
    const kind = String(b.kind ?? "photo");
    if (!["photo", "video", "audio"].includes(kind)) return json({ error: "invalid_media_type" }, 400);
    const mediaId = String(b.id ?? "");
    if (action === "prepare") {
      const groupId = String(b.groupId ?? "");
      const to = String(b.to ?? "");
      const mime = String(b.mime ?? "").split(";")[0];
      const size = Number(b.size) || 0;
      if (!validMedia(kind, String(b.mime ?? ""), size)) return json({ error: "invalid_media" }, 400);
      const retention = ["permanent", "week", "day"].includes(b.retention) ? String(b.retention) : "day";
      let chat = "";
      if (groupId) {
        const rows = await rest("snichat_groups?select=payload&group_id=eq." + encodeURIComponent(groupId));
        const group = Array.isArray(rows) && rows.length ? rows[0].payload ?? {} : null;
        if (!group || !Array.isArray(group.members) || !group.members.includes(me)) return json({ error: "not_a_group_member" }, 403);
        chat = "group_" + groupId;
      } else {
        if (!phoneOk(to) || to === me) return json({ error: "invalid_recipient" }, 400);
        const users = await rest("snichat_users?select=phone&phone=eq." + encodeURIComponent(to));
        if (!Array.isArray(users) || !users.length) return json({ error: "recipient_not_found" }, 404);
        const blocks = await rest("snichat_blocks?select=blocker_phone&or=(" +
          "and(blocker_phone.eq." + encodeURIComponent(me) + ",blocked_phone.eq." + encodeURIComponent(to) + ")," +
          "and(blocker_phone.eq." + encodeURIComponent(to) + ",blocked_phone.eq." + encodeURIComponent(me) + "))");
        if (Array.isArray(blocks) && blocks.length) return json({ error: "blocked" }, 403);
        chat = directChat(me, to);
      }
      const id = crypto.randomUUID();
      const now = Date.now();
      const expiresAt = kind === "audio" ? now + 86400000 :
        retention === "permanent" && kind === "photo" ? null :
        now + (retention === "week" ? 7 : 1) * 86400000;
      const folder = groupId ? kind + "s" : kind === "photo" ? "" : kind === "audio" ? "audio" : "videos";
      const path = chat + "/" + (folder ? folder + "/" : "") + id + "." + extension(kind, mime);
      const signed = await storage("/object/upload/sign/" + bucket + "/" + path.split("/").map(encodeURIComponent).join("/"), {
        method: "POST", body: "{}",
      });
      let uploadUrl = String(signed.url ?? "");
      if (!uploadUrl) throw new Error("missing_upload_url");
      if (!/^https?:\/\//i.test(uploadUrl)) uploadUrl = projectUrl + "/storage/v1" + (uploadUrl.startsWith("/") ? uploadUrl : "/" + uploadUrl);
      if (signed.token && !uploadUrl.includes("token=")) uploadUrl += (uploadUrl.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(String(signed.token));
      const payload = {
        id, path, chat, from: me, to: groupId ? "" : to,
        ...(groupId ? { groupId } : {}),
        mime, size, retention, createdAt: now, expiresAt, uploaded: false,
      };
      await rest("snichat_media", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ media_id: id, media_type: kind, owner_phone: me, payload }),
      });
      return json({ id, uploadUrl, expiresAt });
    }
    if (!mediaId) return json({ error: "invalid_media_id" }, 400);
    const rows = await rest("snichat_media?select=media_type,owner_phone,payload&media_id=eq." + encodeURIComponent(mediaId));
    if (!Array.isArray(rows) || !rows.length || rows[0].media_type !== kind) return json({ error: "media_not_found" }, 404);
    const payload = rows[0].payload ?? {};
    if (action === "complete") {
      if (rows[0].owner_phone !== me) return json({ error: "forbidden" }, 403);
      payload.uploaded = true;
      payload.uploadedAt = Date.now();
      await rest("snichat_media?media_id=eq." + encodeURIComponent(mediaId), {
        method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ payload, updated_at: new Date().toISOString() }),
      });
      return json({ ok: true, id: mediaId });
    }
    if (action === "url") {
      if (!payload.uploaded || (payload.expiresAt && Number(payload.expiresAt) <= Date.now())) return json({ error: "media_unavailable" }, 404);
      let allowed = rows[0].owner_phone === me || payload.to === me;
      if (payload.groupId) {
        const groups = await rest("snichat_groups?select=payload&group_id=eq." + encodeURIComponent(String(payload.groupId)));
        const group = Array.isArray(groups) && groups.length ? groups[0].payload ?? {} : {};
        allowed = Array.isArray(group.members) && group.members.includes(me);
      }
      if (!allowed) return json({ error: "forbidden" }, 403);
      const signed = await storage("/object/sign/" + bucket + "/" + String(payload.path).split("/").map(encodeURIComponent).join("/"), {
        method: "POST", body: JSON.stringify({ expiresIn: 3600 }),
      });
      const raw = String(signed.signedURL ?? signed.signedUrl ?? "");
      const url = /^https?:\/\//i.test(raw) ? raw : projectUrl + "/storage/v1" + (raw.startsWith("/") ? raw : "/" + raw);
      return json({ url });
    }
    if (action === "delete") {
      if (rows[0].owner_phone !== me || kind !== "photo") return json({ error: "forbidden" }, 403);
      await storage("/object/" + bucket, { method: "DELETE", body: JSON.stringify({ prefixes: [String(payload.path)] }) });
      await rest("snichat_media?media_id=eq." + encodeURIComponent(mediaId), { method: "DELETE", headers: { Prefer: "return=minimal" } });
      return json({ ok: true });
    }
    return json({ error: "unknown_action" }, 400);
  } catch (error) {
    console.error("media-actions:", error instanceof Error ? error.message : "unknown_error");
    return json({ error: "media_action_failed" }, 500);
  }
});
