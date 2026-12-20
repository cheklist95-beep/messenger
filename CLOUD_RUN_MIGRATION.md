# Snichat — Google Cloud Run migration (isolated test)

This branch is a **candidate deployment**, not production. It does not change Render, Cloudflare Worker, Upstash data, Supabase files, or the release APK.

## Why this target

Snichat uses a long-lived Server-Sent Events endpoint at `/stream`. Cloud Run runs the existing Node.js HTTP server in a container and supports long HTTP requests; this avoids rewriting the messenger as short-lived serverless functions. The service timeout is set to 60 minutes. EventSource clients should reconnect when Cloud Run closes a stream at its maximum duration.

The new URL uses Google's `run.app` infrastructure, not Render or Cloudflare Workers. It is a genuinely different network path, but **it is not yet proven reachable from the user's mobile network**. Do not change the APK URL until the live health endpoint is tested from the phone.

## Required account setup

Google Cloud Run's always-free usage allowance is not the same as a no-billing account. Google currently requires an active Cloud Billing account to use the standard Free Tier. Usage beyond the monthly allowance can be billed. Do not continue if a payment method or possible overage is unacceptable.

Official limits and terms:
- Cloud Run pricing: https://cloud.google.com/run/pricing
- Free Tier requirements: https://docs.cloud.google.com/free/docs/free-cloud-features
- Request timeout: https://docs.cloud.google.com/run/docs/configuring/request-timeout

The workflow deploys in `us-central1`, uses request-based billing, scales to zero, and limits the service to one 512 MiB / 1 vCPU instance. This reduces exposure but is **not a hard $0 spending cap**. Long-lived SSE sessions count as active requests and consume runtime while connected. The free allowance can be exhausted.

## Google Cloud service account

Create/select a Google Cloud project and link an active billing account. Enable billing alerts before deployment. Create a service account for GitHub Actions and grant it these project roles:
- Cloud Run Admin (`roles/run.admin`)
- Service Usage Admin (`roles/serviceusage.serviceUsageAdmin`)
- Cloud Build Editor (`roles/cloudbuild.builds.editor`)
- Artifact Registry Administrator (`roles/artifactregistry.admin`)
- Service Account User (`roles/iam.serviceAccountUser`) on the build service account used by Cloud Build

Create a JSON key for that deployment service account. Never paste the key into chat or commit it to the repository.

## GitHub Actions secrets

Add these repository Actions secrets. Reuse the exact current production values for the database, storage, and VAPID pair; especially do not generate a new VAPID pair, or existing push subscriptions may stop working.

| Secret | Value |
|---|---|
| `GCP_PROJECT_ID` | Google Cloud project ID |
| `GCP_SA_KEY` | Entire JSON key for the deployment service account |
| `UPSTASH_URL` | Existing Upstash REST URL |
| `UPSTASH_TOKEN` | Existing Upstash REST token |
| `SUPABASE_URL` | Existing Supabase project URL |
| `SUPABASE_SECRET_KEY` | Existing Supabase service/secret key |
| `VAPID_PUBLIC` | Existing production VAPID public key |
| `VAPID_PRIVATE` | Existing production VAPID private key |

The workflow fails before deployment if a required secret is missing. Secrets are passed as runtime environment variables; they are not printed to logs.

## Deploy

1. Open the repository's **Actions** tab.
2. Select **Deploy Snichat to Google Cloud Run**.
3. Choose branch `cloud-run-migration`.
4. Run the workflow.
5. The workflow builds/deploys the existing Node app and checks both `/` and `/__snichat_health`.

The health endpoint reports only readiness flags and configuration presence. It does not reveal tokens or keys.

## Validation gate — do not skip

After deployment, the workflow prints a new URL similar to `https://snichat-api-....run.app`.

Before building an APK:
1. Test that exact URL from the target phone without VPN.
2. Confirm `/__snichat_health` returns JSON with `"ok":true`, `"databaseConfigured":true`, `"storageConfigured":true`, and `"sse":true`.
3. Confirm the root page opens.
4. Only then change the APK base URL in a separate test branch and build a test APK.
5. Test login, message send/receive, reconnect after screen lock, push notifications, photo/video upload, and group messages.
6. Keep Render and the current database untouched until all tests pass.

A successful GitHub workflow proves deployment and server startup only. It does not prove that the phone's carrier can reach the new host or that the messenger works end-to-end.

## Operational notes

- The existing Upstash database remains the source of truth. No database reset or migration is performed.
- Supabase remains the media store; uploads continue to use signed URLs.
- The existing VAPID key pair is retained.
- Cloud Run can scale to zero. The first request after inactivity may have a cold start.
- SSE connections are limited to 60 minutes per request and must reconnect. Cloud Run may also restart instances; the app must tolerate reconnects.
- Max instances is set to 1 to limit concurrent compute and keep the in-memory live-connection registry on one instance. If capacity proves insufficient, review before raising it.
- Do not merge this branch into `main` or `messenger-release-candidate` until real-device validation is complete.
