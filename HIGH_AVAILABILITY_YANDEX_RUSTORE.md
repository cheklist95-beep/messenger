# Snichat high-availability plan: Yandex Cloud + secondary API + multi-provider push

Status: design and rollout contract only. This document does not switch production traffic, create cloud resources, or alter user data.

## Important distinction

RuStore is a push delivery provider, not an API server or database. It cannot receive normal chat API traffic as a fallback for Yandex Cloud. Snichat therefore uses three independent layers:

1. Primary API: Yandex Cloud Serverless Containers / API Gateway.
2. Standby API: a second independently deployed API service implementing the same versioned contract.
3. Push delivery: RuStore Universal Push API plus FCM (and HMS where configured). Push is attempted independently of which API endpoint is active.

## Data consistency requirement

Two API servers must not maintain separate writable copies of accounts/messages. Both must use the same authoritative database during the first HA stage, or a formally tested replication/consensus design. For this project, the safe first stage is a single authoritative database with two stateless API deployments. A second independent writable database is explicitly out of scope until conflict resolution, replication lag, failback, and idempotency tests exist.

All mutating routes must accept an idempotency key and enforce uniqueness server-side before automatic POST failover is enabled. Otherwise a timeout can mean the server committed the message but the response was lost; blindly retrying on the second server can duplicate it.

## Routing behavior

- Keep a versioned API contract shared by primary and standby deployments.
- Client obtains a signed/validated endpoint configuration from a stable bootstrap location, with baked-in last-known-good endpoints as fallback.
- Probe /__snichat_health with a short timeout and require a compatible API version and database readiness, not just HTTP 200.
- Prefer Yandex while healthy; move to standby after consecutive failed probes.
- Use hysteresis (multiple successful probes) before switching back, to avoid flapping.
- Never clear the local session or queued messages on endpoint failure.
- GET requests can retry against standby. POST requests may retry only after server-side idempotency is implemented and verified.
- Keep a per-device endpoint choice for the current session; do not make the user re-enter credentials during failover.
- Log endpoint identity, request ID, latency, and outcome; never log passwords, access tokens, push tokens, or message bodies.

## Push design

- Register each device's available providers independently: RuStore, FCM, and HMS.
- Store provider tokens encrypted/privately on the server, keyed by user and device.
- Send via RuStore Universal Push API (https://vkpns-universal.rustore.ru/v1/send) when RuStore credentials and a RuStore token exist.
- Send via FCM when an FCM token exists. A device can have both; provider selection is per-device capability, not a global switch.
- Push payload should contain a neutral notification by default; message content is fetched from the authenticated API.
- Push delivery failure must never roll back a message already committed to the database.

## Yandex Cloud free-tier guardrails

Yandex Cloud currently publishes monthly free-tier quotas for Serverless Containers and Object Storage. They reset monthly; usage above the free tier is billed. Configure budget alerts and hard operational limits before deployment. Do not promise permanently free hosting.

## Rollout gates

### Gate 0 — network reachability
Run the diagnostic APK without VPN against the current Yandex and RuStore domains. Select only endpoints that actually connect from the target mobile network.

### Gate 1 — backend parity
Deploy a non-production Yandex API service. Implement health, auth, inbox sync, direct/group send, profile, contacts, presence, media, and push registration against the authoritative database. Run contract tests against both deployments.

### Gate 2 — safe failover
Implement request IDs/idempotency for all writes. Test primary outage during a request, response-loss after commit, standby outage, and recovery/failback. Verify no duplicate or lost messages.

### Gate 3 — push
Integrate RuStore Universal Push SDK/API alongside existing FCM. Verify token registration, background delivery, TTL, and provider fallback on actual Android devices. Keep existing VAPID/FCM configuration until tests pass.

### Gate 4 — limited rollout
Enable endpoint configuration only for staging/test accounts. Verify registration, login, multiple devices, chats, groups, photos, videos, audio, edit/delete, block, receipts, and background notifications on mobile data without VPN.

### Gate 5 — production cutover
Only after all gates pass: enable for production, monitor, and retain the old service/database as rollback until a defined stability period passes.

## Current repository constraints

- Existing production remains on the current backend.
- The Supabase migration branch is staging-only.
- Existing Supabase project has the staging schema and private chat-photos bucket.
- Existing legacy server uses Upstash for durable state and Supabase Storage for media.
- Existing user credentials use Node scrypt; do not replace or reset them during infrastructure work.
- Do not put Yandex service-account keys, RuStore service tokens, FCM service-account JSON, Supabase service-role keys, or database credentials in the Android app or source control.

## Current status

- A network diagnostic APK checks Yandex Cloud and RuStore hostnames.
- A newer diagnostic commit includes current RuStore public, push, and universal-push hostnames.
- No Yandex cloud account, folder, billing account, service account, database, or API deployment has yet been provisioned through this repository.
- No RuStore console project ID or service token is present in the repository.
- Therefore automatic production failover is not enabled. The next safe step is network verification followed by provisioning the non-production Yandex API and push credentials.