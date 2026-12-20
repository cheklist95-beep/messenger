const UPSTREAM_ORIGIN = "https://messenger-ovzp.onrender.com";
const FRONTEND_BASE = "https://raw.githubusercontent.com/cheklist95-beep/messenger/425e52ed12f62bcd30d5267eba6a6c221ff007bc";
const HEALTH_PATH = "/__snichat_gateway_health";
const FRONTEND_FILES = new Map([
  ["/", "/index.html"],
  ["/index.html", "/index.html"],
  ["/manifest.json", "/manifest.json"],
  ["/sw.js", "/sw.js"]
]);

export default {
  async fetch(request) {
    const incoming = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": incoming.origin,
      "Access-Control-Allow-Methods": "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") || "Content-Type,Authorization",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    if (incoming.pathname === HEALTH_PATH) {
      return Response.json({
        ok: true,
        service: "snichat-edge-gateway",
        frontend: "github-branch-build",
        upstream: new URL(UPSTREAM_ORIGIN).host,
        timestamp: new Date().toISOString()
      }, {
        headers: { ...cors, "Cache-Control": "no-store" }
      });
    }

    // Serve the web interface from the tested GitHub branch through Cloudflare.
    // API, streaming and media requests continue to use the existing Render backend.
    const frontendPath = FRONTEND_FILES.get(incoming.pathname);
    if (frontendPath && (request.method === "GET" || request.method === "HEAD")) {
      try {
        const frontendResponse = await fetch(FRONTEND_BASE + frontendPath, {
          method: "GET",
          headers: { "Accept": request.headers.get("Accept") || "*/*" },
          cf: { cacheTtl: 0, cacheEverything: false }
        });
        if (!frontendResponse.ok) {
          return new Response("Snichat frontend source unavailable", {
            status: 502,
            headers: { ...cors, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
          });
        }
        const headers = new Headers(frontendResponse.headers);
        // GitHub Raw sends restrictive download-oriented headers, including
        // Content-Security-Policy: sandbox. Forwarding those headers makes
        // WebView treat this page as a sandboxed document and blocks scripts.
        // Remove source-host policies and attachment headers; this Worker is
        // the trusted origin that serves the actual Snichat application.
        headers.delete("Content-Security-Policy");
        headers.delete("Content-Security-Policy-Report-Only");
        headers.delete("X-Frame-Options");
        headers.delete("Content-Disposition");
        headers.set("Content-Type", frontendPath.endsWith(".json")
          ? "application/manifest+json; charset=utf-8"
          : frontendPath.endsWith(".js")
            ? "application/javascript; charset=utf-8"
            : "text/html; charset=utf-8");
        headers.set("Cache-Control", "no-store, max-age=0");
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
        for (const [key, value] of Object.entries(cors)) headers.set(key, value);
        return new Response(request.method === "HEAD" ? null : frontendResponse.body, {
          status: 200,
          headers
        });
      } catch (_) {
        return new Response("Snichat frontend source unavailable", {
          status: 502,
          headers: { ...cors, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
        });
      }
    }

    const allowed = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
    if (!allowed.has(request.method)) {
      return new Response("Method not allowed", {
        status: 405,
        headers: { "Allow": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS" }
      });
    }

    const upstream = new URL(incoming.pathname + incoming.search, UPSTREAM_ORIGIN);
    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.delete("cf-connecting-ip");
    headers.delete("cf-ipcountry");
    headers.delete("cf-ray");
    headers.set("X-Snichat-Gateway", "cloudflare-worker");

    const init = { method: request.method, headers, redirect: "manual" };
    if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;

    try {
      const upstreamResponse = await fetch(new Request(upstream.toString(), init));
      const responseHeaders = new Headers(upstreamResponse.headers);
      responseHeaders.set("Cache-Control", "no-store");
      for (const [key, value] of Object.entries(cors)) responseHeaders.set(key, value);

      const location = responseHeaders.get("Location");
      if (location) {
        try {
          const redirectUrl = new URL(location, UPSTREAM_ORIGIN);
          if (redirectUrl.origin === UPSTREAM_ORIGIN) {
            responseHeaders.set("Location", incoming.origin + redirectUrl.pathname + redirectUrl.search + redirectUrl.hash);
          }
        } catch (_) {}
      }

      return new Response(upstreamResponse.body, {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        headers: responseHeaders
      });
    } catch (_) {
      return Response.json({
        ok: false,
        error: "upstream_unavailable",
        message: "Snichat upstream could not be reached"
      }, {
        status: 502,
        headers: { ...cors, "Cache-Control": "no-store" }
      });
    }
  }
};
