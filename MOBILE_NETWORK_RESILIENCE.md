# Snichat mobile-network resilience

## What is included

- Android WebView retries the main document after transient network failures, using bounded backoff (1, 2, 4, 8, 15 seconds).
- HTTP 5xx, 408 and 429 responses are retried. TLS certificate errors are not bypassed.
- The Android test build targets `https://snichat.cheklist95.workers.dev/` as its HTTPS gateway. The Worker must be deployed and its health endpoint verified before distributing this APK.
- `cloudflare/worker.js` is a fixed-upstream HTTPS reverse gateway for the existing Snichat backend. It does not accept an arbitrary upstream URL and does not expose backend secrets.

## Deployment and verification

1. Deploy the Worker source from `cloudflare/worker.js` to the Cloudflare Worker named `snichat` in the Cloudflare account that owns the `cheklist95.workers.dev` subdomain.
2. The health endpoint is `https://snichat.cheklist95.workers.dev/__snichat_gateway_health`. A JSON response with `"ok": true` confirms only that the Worker responds.
3. The Android test APK must be built from the current `mobile-network-resilience` branch after the Worker hostname was added to `MainActivity.java`.
4. Install that APK and test on the target mobile operator with VPN disabled. Test login, chat loading, sending messages, photos and files.
5. Keep the change isolated until the real-device test passes.

## Important limits

- This gateway forwards HTTPS requests to the existing Render backend; it does not migrate data or replace Render.
- Cloudflare Workers has a free tier, but quotas and terms can change. No service is guaranteed to be free or reachable on every Russian mobile operator.
- If the operator blocks the Worker hostname, this route will not help. A second independently hosted gateway would then be needed.
- The health check does not prove that the mobile operator allows the route or that the upstream application is healthy.
- Do not merge this branch into `main` or change the Render service until the new APK and gateway are verified.
