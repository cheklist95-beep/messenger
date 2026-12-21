# Snichat Edge Bootstrap

The Worker proxies the full Snichat web app and the `POST /vpn/profiles` bootstrap endpoint through a separate Cloudflare workers.dev hostname. Android builds can use that edge hostname as their app origin via the Gradle environment variable `SNICHAT_EDGE_URL`.

## GitHub Actions configuration

Add these repository Actions secrets:

- `CLOUDFLARE_API_TOKEN`: token scoped to Workers Scripts:Edit and Account Settings:Read for the target account.
- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID.

The Android workflow deploys `cloudflare-proxy/worker.js` using `cloudflare-proxy/wrangler.toml`, detects the generated workers.dev URL, and embeds it as `BuildConfig.APP_URL` in the APK.

If deployment is managed separately, set repository variable `SNICHAT_EDGE_URL` to the complete HTTPS Worker origin with a trailing slash. This is a public URL, not a secret.

## Verification

- `GET /edge-health` must return JSON with `ok: true`.
- `POST /vpn/profiles` must return the profile payload and `Cache-Control: no-store`.
- Open the Worker root URL and verify the full Snichat app loads and login works.
- Verify that redirects remain on the workers.dev host and that SSE/events still stream.

## Security notes

The Worker overwrites `X-Forwarded-For` with Cloudflare's `CF-Connecting-IP` value so the origin's IP rate limit cannot be trivially bypassed with a forged forwarded header. The Android app also sends a random per-install UUID; the server applies a broad IP ceiling and a tighter per-install ceiling to avoid blocking many users behind one mobile-carrier NAT. The UUID is a rate-limit identifier, not authentication. The profile is still a shared client-side credential and can be extracted from runtime traffic. Rotate the shared profile before public distribution.

A separate hostname improves reachability only when the Cloudflare workers.dev domain itself is reachable from the user's network. It does not guarantee circumvention of every network block.
