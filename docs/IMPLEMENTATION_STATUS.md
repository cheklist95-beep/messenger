# Snichat v2 implementation status

Last updated: 2026-12-30

## Implemented in this branch
- Cosmic Flutter shell with phone registration and login.
- Identity service with phone/password registration (no OTP), Argon2id password hashing, bearer sessions, logout/revocation, and rate limits.
- Server-side Synapse account provisioning using the shared-secret registration endpoint. The secret stays on the server.
- Matrix Dart SDK integration in Flutter with local SQLite session cache and secure storage for the Matrix session.
- Native Vodozemac integration for Android/iOS native builds; first-use recovery key is generated, stored in secure storage, and shown once for backup.
- Chat list, direct and group room creation, room timeline, and text message sending.
- New rooms are explicitly requested with Matrix end-to-end encryption enabled. Chat creation is blocked on builds where E2EE is unavailable.
- Matrix client URL is configured separately from the private Docker-to-Docker Synapse URL.

## Not implemented / not yet verified
- WebAssembly Vodozemac setup: web currently has no E2EE runtime, so creating chats is blocked there.
- Actual end-to-end test between two registered devices, including recovery/key verification.
- Production SMS provider configuration and delivery tests.
- Encrypted media upload, voice notes, file sharing, push notifications, online presence, contacts sync, message edit/reply/reactions.
- iOS and desktop build pipelines and native database support beyond the current Android-focused CI.
- Public hosting, TLS deployment, Russian mobile-carrier reachability tests, backup/restore and security review.

## Verification state
- Work remains isolated on `snichat-v2-foundation`; draft PR #57 is not merged.
- Node identity service syntax check has passed in GitHub Actions.
- Flutter tests and Android/Web builds are being re-run after the Matrix SDK integration; no current APK artifact is confirmed.
- Existing release candidate and production Render service have not been changed.

## Next implementation order
1. Resolve any SDK/compiler issues reported by CI and produce a verified Android debug APK.
2. Run two-device encrypted-message and recovery-key tests against a configured Synapse server.
3. Add web Vodozemac WASM and secure IndexedDB persistence.
4. Configure a real SMS provider, public HTTPS Matrix endpoint, backups and push gateway.
5. Add media, contacts and message actions; then iOS/desktop build pipelines and carrier testing.

## Licensing note
The Matrix Dart SDK and Flutter Vodozemac are AGPL-3.0-or-later. Distribution must comply with the applicable source-disclosure and license terms. The SDK publisher documents an additional App Store exception for Apple App Store distribution.


## Latest foundation additions

- Identity API now supports authenticated exact-phone lookup (`POST /v1/users/lookup`) with a per-account rate limit. The Flutter client can start an encrypted direct chat by entering another Snichat user's full international phone number; group creation remains available by entering a group name.
- CI uploads the Android debug APK immediately after its build, before attempting the web build. A web build failure therefore cannot suppress the Android artifact.
- Identity CI validates the Node entry point and Docker Compose configuration.

## Build repair — 2026-12-30

Removed an accidentally duplicated, malformed Flutter source tail from `client/lib/main.dart`. The previous CI failure was caused by that corruption; a fresh Flutter analysis, test, and Android build is required before distributing an APK.

## Authentication hardening — 2026-12-30

- Flutter now validates all Matrix session fields before persisting the identity bearer session. If Matrix provisioning is unavailable, the UI stays on the sign-in screen with a retryable message instead of opening a chat shell with no Matrix credentials.
- CI is configured to run on pull-request updates only, avoiding duplicate Android builds from simultaneous push and pull-request events.

## Authentication change — 2026-12-30

- Registration and sign-in now use only an international phone number and password; SMS OTP endpoints and mandatory OTP configuration have been removed.
- Registration also asks for a nickname. Passwords remain Argon2id-hashed, and login is rate-limited.
- SMS is reserved for optional new-message notifications. Message-triggered SMS delivery is not implemented yet and requires a notification worker plus an SMS provider; it must never be used for login verification.
- Security trade-off: because the phone number is not verified, Snichat cannot prove that a new account owns the entered number. Another person could register that number first. Phone ownership verification would require a separate recovery/verification process, but it is intentionally not part of sign-up.
- Identity login can succeed while Matrix chat provisioning is pending; the app reports the chat connection issue separately instead of requiring an SMS code.


## Zero-cost backend exploration — 2026-12-30

- Added `infra/supabase-free/README.md` documenting a Supabase Free + Cloudflare Workers/R2 evaluation path and its limitations.
- Added `infra/supabase-free/migrations/001_chat_schema.sql`: initial conversation, membership, profile and ciphertext-message schema with RLS policies and membership checks.
- New schema is not yet applied to a Supabase project and has not been integration-tested. It currently uses Supabase Auth user IDs as principals; the existing custom phone/password identity service is not yet integrated with Supabase JWTs.
- The current Flutter app still uses Matrix SDK and cannot use this schema directly. A transport/crypto migration and integration tests are required before it can send or receive messages.
- Supabase Free is a prototype option, not guaranteed forever-free hosting. Russian carrier reachability remains unverified. No external service was provisioned and no production system was changed.


- Added `infra/supabase-free/migrations/002_conversation_rpcs.sql` with atomic direct/group conversation creation (direct chats are deduplicated) and authenticated phone lookup.
- Hardened membership RLS: admin checks now use a dedicated pinned-search-path helper to avoid recursive membership-table policy evaluation.
- These SQL changes have been reviewed statically only; they still require execution against a fresh Supabase project and adversarial RLS tests.
- Added `infra/supabase-free/migrations/003_auth_realtime_storage.sql`: Auth-to-profile trigger, Realtime publication for messages, private 50 MB media bucket and membership-scoped object policies. Migration order and no-SMS phone/password Auth configuration are documented. None of the migrations have been applied to a live project yet.
- Moved privileged RLS helpers and internal chat RPC implementations into a non-exposed `private` schema; only authenticated invoker wrappers remain in the public API schema. This is static hardening, not a substitute for running Supabase RLS tests.
- Added Flutter Supabase Auth path using phone + password (no OTP), with nickname metadata, input validation, session restoration via Supabase SDK and sign-out. Android/Web CI builds accept `SUPABASE_URL` and `SUPABASE_ANON_KEY` from Actions secrets. If secrets are absent, the old Matrix/identity route remains active. The Supabase signed-in screen is a checkpoint only; chat transport and E2EE are not yet migrated.
- Tightened the internal RPC privilege boundary: privileged implementations are no longer directly executable by authenticated clients; public wrappers invoke them as a definer after validating auth context.


## Russia no-VPN deployment work — 2026-12-30

- Added `infra/russia/` deployment profile: PostgreSQL, pinned Matrix Synapse, identity API and Caddy HTTPS reverse proxy. Runtime routing is direct to the VPS; Cloudflare Worker/Tunnel and Supabase Cloud are not required.
- The deployment profile uses persistent Docker volumes and exposes only HTTP/HTTPS publicly. Database, Synapse and identity ports remain internal to the Docker network.
- The Flutter app no longer switches to the Supabase-only account checkpoint. It uses the configurable `SNICHAT_IDENTITY_URL` build define and the Matrix URL returned by the identity API. CI accepts the identity endpoint as the `SNICHAT_IDENTITY_URL` repository variable.
- Added SMS notification opt-in in the profile and a server-side SMS.RU adapter. Registration/login still do not send SMS. The internal notification endpoint requires a server-only token, checks user opt-in, rate-limits sends, and sends generic text only. SMS test mode is on by default.
- Supabase migrations are retained as an archived, un-applied prototype and are not part of the Russia runtime path.

## Remaining blockers before a real Russia no-VPN release

- The VPS, public IP, domains, DNS and HTTPS deployment have not been provisioned. The direct-hosting profile is code/config only; it has not been deployed.
- A permanent free Russian VPS has not been confirmed. Free trials/credits are not treated as production hosting.
- The app build must be configured with a real `SNICHAT_IDENTITY_URL` repository variable after the API is deployed.
- Synapse config still needs first-time generation and production values (PostgreSQL connection, public_baseurl, shared registration secret); backups and restore must be tested.
- The SMS adapter is not yet called from a Matrix message-event worker. The UI preference and protected sending hook are ready, but automatic new-message SMS is not active. SMS.RU account/API ID and paid balance are required for real delivery.
- Media UI (photos/video/voice/files) is not migrated or verified on the Russia profile.
- Test API, Matrix sync, encrypted messages and media on MTS, Beeline, MegaFon and T2 mobile data without VPN. No carrier test has been performed yet.
- Existing production Render service and release branch remain untouched.
