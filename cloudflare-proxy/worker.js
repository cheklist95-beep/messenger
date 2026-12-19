const ORIGIN = "https://messenger-ovzp.onrender.com";

export default {
  async fetch(request) {
    const incoming = new URL(request.url);
    const target = new URL(incoming.pathname + incoming.search, ORIGIN);

    const upstreamRequest = new Request(target.toString(), request);
    const upstreamResponse = await fetch(upstreamRequest);

    const headers = new Headers(upstreamResponse.headers);
    const location = headers.get("Location");

    // Keep redirects on the proxy hostname instead of sending clients back to Render.
    if (location) {
      try {
        const redirectUrl = new URL(location, ORIGIN);
        if (redirectUrl.origin === ORIGIN) {
          headers.set(
            "Location",
            incoming.origin + redirectUrl.pathname + redirectUrl.search + redirectUrl.hash
          );
        }
      } catch (_) {
        // Preserve non-URL Location values unchanged.
      }
    }

    // Do not cache API responses or the live event stream.
    if (incoming.pathname.startsWith("/api") || incoming.pathname.startsWith("/events")) {
      headers.set("Cache-Control", "no-store");
    }

    // Passing the response body through unchanged preserves streaming/SSE.
    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers
    });
  }
};
