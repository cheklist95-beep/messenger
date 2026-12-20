# Snichat Koyeb migration

This deployment is isolated from the current Render production service. It does not modify Render, the existing Upstash database, or the Cloudflare Worker.

## One-time account setup

1. Create/sign in to a Koyeb account: https://app.koyeb.com/
2. Create an API token in Koyeb Account settings → API access tokens.
3. In this GitHub repository, open Settings → Secrets and variables → Actions → New repository secret:
   - `KOYEB_API_TOKEN` — Koyeb API token
   - `UPSTASH_URL` — copy the current value from the existing Render service environment
   - `UPSTASH_TOKEN` — copy the current value from the existing Render service environment
   - `SUPABASE_URL` — copy the current value from Render
   - `SUPABASE_SECRET_KEY` — copy the current value from Render (or the value currently stored as `SUPABASE_SERVICE_ROLE_KEY`)
   - `VAPID_PUBLIC` — copy the current value from Render
   - `VAPID_PRIVATE` — copy the current value from Render

Do not paste any of these values into chat, issues, or commits. The workflow transfers them to Koyeb as encrypted service secrets.

## Deploy

After all repository secrets are saved, send the message «секреты добавлены». I will add the deployment trigger on this isolated branch and start the deployment. The workflow is intentionally not merged into `main`.

The workflow deploys a separate test backend to the Koyeb Frankfurt region using the existing Upstash database and Supabase media storage. It does not replace or shut down Render.

## Important limits

The Koyeb free instance is for testing, not production: it has 512 MB RAM and 0.1 vCPU and may scale to zero after one hour without traffic. Koyeb documents these limits at https://www.koyeb.com/docs/reference/instances. Do not switch the Android APK to the new host until the deployment URL is confirmed and the API is tested from the affected mobile network.

After the service is deployed, record its public `.koyeb.app` URL. Only then update the Android app URL and build a new APK.
