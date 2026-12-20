// Public diagnostic only. Never return credentials or project secrets.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Cache-Control": "no-store",
};
const projectUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const bucketName = Deno.env.get("SNICHAT_MEDIA_BUCKET") || "chat-photos";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "GET") {
    return Response.json({ ok: false, error: "method_not_allowed" }, { status: 405, headers: cors });
  }

  const env = {
    supabaseUrl: Boolean(projectUrl),
    anonKey: Boolean(Deno.env.get("SUPABASE_ANON_KEY")),
    serviceRoleKey: Boolean(serviceKey),
  };

  const requiredTables = [
    "snichat_users", "snichat_profiles", "snichat_groups",
    "snichat_messages", "snichat_inbox", "snichat_blocks",
    "snichat_media", "snichat_push", "snichat_presence",
    "snichat_auth_attempts",
  ];
  const database: Record<string, boolean> = {};
  if (projectUrl && serviceKey) {
    await Promise.all(requiredTables.map(async (table) => {
      try {
        const response = await fetch(projectUrl + "/rest/v1/" + table + "?select=*&limit=0", {
          headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey },
        });
        database[table] = response.ok;
      } catch {
        database[table] = false;
      }
    }));
  } else {
    for (const table of requiredTables) database[table] = false;
  }

  let storageBucket = false;
  if (projectUrl && serviceKey) {
    try {
      const response = await fetch(projectUrl + "/storage/v1/bucket/" + encodeURIComponent(bucketName), {
        headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey },
      });
      storageBucket = response.ok;
    } catch {
      storageBucket = false;
    }
  }

  const configured = Object.values(env).every(Boolean);
  const databaseReady = Object.values(database).every(Boolean);
  const storageReady = storageBucket;
  const ok = configured && databaseReady && storageReady;
  return Response.json({
    ok,
    service: "snichat-supabase-health",
    stage: "staging",
    configuration: configured ? "present" : "incomplete",
    checks: env,
    database: { ok: databaseReady, tables: database },
    storage: { ok: storageReady, bucket: bucketName, private: storageReady },
    timestamp: new Date().toISOString(),
  }, { status: ok ? 200 : 503, headers: cors });
});
