# Snichat security and release hardening

This branch is intentionally isolated. It must not be deployed to the production Render service or merged into the release branch until the acceptance gates below pass.

## Implemented in this branch

- Personal data export is scoped to the authenticated account's own profile, chats, groups and related media metadata. Password hashes, salts, access-token hashes, push tokens and other users' account records are excluded.
- Password change requires the current password, rotates the session token, and invalidates other sessions.
- Account deletion requires the current password, removes the account's profile, inbox, push registrations, block/presence records, direct-message history and owned groups. Associated media cleanup is attempted against private object storage.
- Rate limits use atomic Upstash counters with expiry when Upstash is configured. If the distributed limiter is unavailable, protected actions fail closed. Local in-memory limiting is retained only for non-Render development.

## Explicitly not complete

### End-to-end encryption

The current message schema stores message text in server-side inbox and message-history records. Therefore current Snichat messages are **not end-to-end encrypted**.

Do not advertise E2EE or release this branch as an encrypted messenger. Implement E2EE only after a vetted protocol/library is selected and integrated into every supported client. Requirements:

1. Use a maintained Signal Protocol implementation (X3DH/PQXDH and Double Ratchet for 1:1 sessions; Sender Keys or a maintained group protocol for groups). Do not invent a cryptographic protocol.
2. Generate identity and signed-prekey material on the client; keep private keys out of the server database.
3. Authenticate public-key bundles, support key rotation/revocation, and provide clear safety-number/key-change UX.
4. Encrypt text, replies, and media keys on the sender device; server stores ciphertext and routing metadata only.
5. Define multi-device linking, secure key backup/recovery, account deletion, and lost-device behavior before enabling E2EE.
6. Maintain a migration strategy for existing plaintext history and older clients. Do not silently downgrade an encrypted chat to plaintext.

### Phone verification and password recovery

Registration currently verifies possession of a password, not control of the phone number. Secure recovery requires an SMS/voice OTP provider, sender configuration, delivery monitoring, abuse limits, and a verified callback/credential setup. No SMS provider credentials or approved sender are configured in this repository. Do not implement a fake OTP or expose account-reset endpoints without delivery and anti-enumeration protections.

## Reliability and release gates

Before this branch can become the release base:

- Run automated syntax, API authorization, export-isolation, password-rotation, account-deletion, and rate-limit tests.
- Verify that invalid/missing sessions cannot access any private API route or media URL.
- Verify Upstash failure behavior, Render restart behavior, database persistence, and backup restore from a separately stored backup.
- Test SSE reconnect, duplicate message submission, offline queue recovery, media upload interruption, and push delivery on physical Android devices.
- Load-test at 100 concurrent users first, then 1,000 and 10,000; measure p95/p99 latency, memory, queueing, database size and error rate.
- Confirm data retention/deletion behavior for Supabase objects and backups.
- Run a security review before production deployment.

## Deployment isolation

- This branch is not connected to the production Render deployment.
- Do not change the Render service's branch or environment variables while validating this branch.
- Use a separate staging Render service and separate staging Upstash/Supabase resources for integration tests.
- Merge only after all release gates pass and a tested rollback plan exists.
