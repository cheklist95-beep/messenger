const ORIGIN = "https://messenger-ovzp.onrender.com";

export default {
  async fetch(request) {
    const incoming = new URL(request.url);

    // A lightweight probe for deployment checks; it does not expose upstream details.
    if (incoming.pathname === "/edge-health") {
      return new Response(JSON.stringify({ ok: true, service: "snichat-edge" }), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }

    const target = new URL(incoming.pathname + incoming.search, ORIGIN);
    const headersIn = new Headers(request.headers);
    headersIn.delete("host");
    headersIn.set("X-Forwarded-Host", incoming.host);
    headersIn.set("X-Forwarded-Proto", "https");
    const clientIp = request.headers.get("CF-Connecting-IP");
    if (clientIp) headersIn.set("X-Forwarded-For", clientIp);

    const upstreamRequest = new Request(target.toString(), {
      method: request.method,
      headers: headersIn,
      body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
      redirect: "manual"
    });
    const upstreamResponse = await fetch(upstreamRequest);

    const headers = new Headers(upstreamResponse.headers);
    const location = headers.get("Location");

    // Keep redirects on the edge hostname instead of sending clients back to Render.
    if (location) {
      try {
        const redirectUrl = new URL(location, ORIGIN);
        if (redirectUrl.origin === ORIGIN) {
          headers.set("Location", incoming.origin + redirectUrl.pathname + redirectUrl.search + redirectUrl.hash);
        }
      } catch (_) {
        // Preserve non-URL Location values unchanged.
      }
    }

    // Profile and authenticated API responses must never be cached at the edge.
    if (incoming.pathname.startsWith("/api")
        || incoming.pathname.startsWith("/events")
        || incoming.pathname.startsWith("/vpn")) {
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
      headers.delete("Expires");
      headers.delete("ETag");
    }
    headers.set("X-Content-Type-Options", "nosniff");

    // Pass the body through unchanged to preserve streaming and SSE.
    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers
    });
  }
};
