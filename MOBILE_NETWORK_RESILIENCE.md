# Snichat mobile-network resilience

## What is included

- Android WebView retries the main document after transient network failures, using bounded backoff (1, 2, 4, 8, 15 seconds).
- HTTP 5xx, 408 and 429 responses are retried. TLS certificate errors are not bypassed.
- `cloudflare/worker.js` is a fixed-upstream HTTPS reverse gateway for the existing Snichat backend. It does not accept an arbitrary upstream URL and does not expose backend secrets.

## Deploying the optional edge gateway

The Worker source is ready, but a gateway URL cannot be created from this repository alone: deployment requires a Cloudflare account and the account's assigned `workers.dev` hostname.

1. Create a Cloudflare account and enable Workers.
2. Create a Worker named `snichat-edge`.
3. Paste the contents of `cloudflare/worker.js` into the Worker editor and deploy.
4. Open `https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/__snichat_gateway_health`. A JSON response with `"ok": true` confirms that the Worker itself is reachable. This health check does not prove that the mobile operator allows the route or that the upstream application is healthy.
5. Test the Worker URL from Wi-Fi and from the target mobile operator before changing the Android app's primary URL.
6. Only after those tests pass, change `APP_URL` in `android/app/src/main/java/com/messenger/cosmic/MainActivity.java` to the deployed Worker URL and build a new APK.

## Important limits

- This gateway forwards HTTPS requests to the existing Render backend; it does not migrate data or replace Render.
- Cloudflare Workers has a free tier, but quotas and terms can change. No service is guaranteed to be free or reachable on every Russian mobile operator.
- If the operator blocks the Worker hostname, this route will not help. A second independently hosted gateway would then be needed.
- The current change does not claim VPN-free operation until the exact APK is tested on the affected SIM/mobile operator.
- Do not merge this branch into `main` or change the Render service until the new APK and gateway are verified.
