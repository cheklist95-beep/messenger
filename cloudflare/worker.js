const UPSTREAM_ORIGIN = "https://messenger-ovzp.onrender.com";
const HEALTH_PATH = "/__snichat_gateway_health";

export default {
  async fetch(request) {
    const incoming = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": incoming.origin,
          "Access-Control-Allow-Methods": "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
          "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") || "Content-Type,Authorization",
          "Access-Control-Max-Age": "86400",
          "Vary": "Origin"
        }
      });
    }

    if (incoming.pathname === HEALTH_PATH) {
      return Response.json({
        ok: true,
        service: "snichat-edge-gateway",
        upstream: new URL(UPSTREAM_ORIGIN).host,
        timestamp: new Date().toISOString()
      }, {
        headers: {
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": incoming.origin,
          "Vary": "Origin"
        }
      });
    }

    const allowed = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
    if (!allowed.has(request.method)) {
      return new Response("Method not allowed", { status: 405, headers: { "Allow": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS" } });
    }

    const upstream = new URL(incoming.pathname + incoming.search, UPSTREAM_ORIGIN);
    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.delete("cf-connecting-ip");
    headers.delete("cf-ipcountry");
    headers.delete("cf-ray");
    headers.set("X-Snichat-Gateway", "cloudflare-worker");

    const init = {
      method: request.method,
      headers,
      redirect: "manual"
    };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = request.body;
    }

    try {
      const upstreamResponse = await fetch(new Request(upstream.toString(), init));
      const responseHeaders = new Headers(upstreamResponse.headers);
      responseHeaders.set("Cache-Control", "no-store");
      responseHeaders.set("Access-Control-Allow-Origin", incoming.origin);
      responseHeaders.append("Vary", "Origin");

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
    } catch (error) {
      return Response.json({
        ok: false,
        error: "upstream_unavailable",
        message: "Snichat upstream could not be reached"
      }, {
        status: 502,
        headers: {
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": incoming.origin,
          "Vary": "Origin"
        }
      });
    }
  }
};
