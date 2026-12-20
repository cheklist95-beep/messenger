// Public diagnostic only. Never return credentials or project secrets.
// Staging deployment workflow passes --yes for non-interactive CI execution.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Cache-Control": "no-store",
};

Deno.serve((request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "GET") {
    return Response.json({ ok: false, error: "method_not_allowed" }, { status: 405, headers: cors });
  }

  const checks = {
    supabaseUrl: Boolean(Deno.env.get("SUPABASE_URL")),
    anonKey: Boolean(Deno.env.get("SUPABASE_ANON_KEY")),
    serviceRoleKey: Boolean(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")),
  };
  const configured = Object.values(checks).every(Boolean);

  return Response.json({
    ok: configured,
    service: "snichat-supabase-health",
    stage: "staging",
    configuration: configured ? "present" : "incomplete",
    checks,
    timestamp: new Date().toISOString(),
  }, { status: configured ? 200 : 503, headers: cors });
});
