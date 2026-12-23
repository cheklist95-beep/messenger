# Snichat mobile-network resilience

## What is included

- Android WebView retries the main document after transient network failures, using bounded backoff (1, 2, 4, 8, 15 seconds).
- HTTP 5xx, 408 and 429 responses are retried. TLS certificate errors are not bypassed.
- The Android test build connects directly to the existing Render HTTPS origin `https://messenger-ovzp.onrender.com/`. The Cloudflare Worker is not the active Android route because the earlier mobile-network branch deliberately returned to the direct Render origin.
- `cloudflare/worker.js` is a fixed-upstream HTTPS reverse gateway for the existing Snichat backend. It does not accept an arbitrary upstream URL and does not expose backend secrets.

## Deployment and verification

1. Confirm the Render health endpoint and app homepage respond over the target mobile operator with VPN disabled.
2. Check both the homepage and authenticated API requests; an HTTP homepage response alone does not prove that login, chat, media or SSE work.
3. The Android test APK must be built from the current `mobile-network-resilience` branch after the Worker hostname was added to `MainActivity.java`.
4. Install that APK and test on the target mobile operator with VPN disabled. Test login, chat loading, sending messages, photos and files.
5. Keep the change isolated until the real-device test passes.

## Important limits

- The app still depends on the existing Render backend; no server migration or VPN tunnel is involved.
- Cloudflare Workers has a free tier, but quotas and terms can change. No service is guaranteed to be free or reachable on every Russian mobile operator.
- Render Free may sleep after inactivity, so the first connection can be slow. Startup retries are bounded and do not bypass TLS or network restrictions.
- The health check does not prove that the mobile operator allows the route or that the upstream application is healthy.
- Do not merge this branch into `main` or change the Render service until the new APK and gateway are verified.
