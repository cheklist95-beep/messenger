# Snichat v2 — archived Supabase prototype

> Not the selected runtime architecture for the Russia no-VPN build. Supabase Cloud and Cloudflare are not dependencies of the direct-Russian-hosting profile. Keep these migrations as an isolated prototype only; do not enable the Supabase Flutter auth checkpoint.

## Decision

This was an exploratory serverless prototype. The active Russia-oriented deployment direction is the direct VPS profile in `infra/russia/README.md`. This is a trial architecture, not a promise of unlimited or permanent free production hosting.

## Why this route

- Managed PostgreSQL and Auth are available on the free tier.
- Database access can be protected with Row Level Security (RLS).
- Edge Functions can host small authenticated API operations without a permanently running server.
- It removes the need to keep a Node VM and Matrix Synapse process running.

## Important constraints

- Supabase Free projects may pause after inactivity and have quotas/limits that can change.
- Supabase availability and reachability from Russian mobile carriers must be tested from those networks before calling Snichat usable in Russia.
- Free tier is not a production SLA and does not guarantee permanent free use.
- This architecture does not yet provide Matrix federation or the existing Matrix SDK/E2EE integration. Do not point the current Flutter Matrix client at this backend until a compatible chat transport and crypto design are implemented.
- SMS notifications are excluded from the zero-cost baseline; SMS delivery always depends on a provider and is generally paid.

## Security requirements before enabling client access

1. Enable RLS on every exposed table.
2. Never put the Supabase service-role key in the Flutter app.
3. Keep private user data and conversation membership checks in database policies or Edge Functions.
4. Store message bodies as client-side ciphertext only; never trust a client-supplied plaintext flag.
5. Add per-user rate limits for registration, lookup, and message writes.
6. Configure storage bucket policies and upload size/type limits.
7. Test backups/export and account recovery before inviting real users.

## Current state

This document records the zero-cost deployment direction only. It does not claim that a Supabase schema, Edge Functions, chat transport, E2EE, SMS notifications, or public deployment are complete. Existing production Render service and release branch remain untouched.


## Migrations

Apply SQL files in lexical order:

1. `migrations/001_chat_schema.sql` — profiles, conversations, memberships, encrypted-message storage and RLS.
2. `migrations/002_conversation_rpcs.sql` — atomic direct/group creation and authenticated phone lookup.
3. `migrations/003_auth_realtime_storage.sql` — Auth profile provisioning, Realtime publication and private media bucket policies.

Privileged RLS helpers and internal RPC implementations live in the non-exposed `private` schema. Only authenticated, input-validating invoker wrappers are exposed through `public` RPC.

The RPCs require Supabase Auth JWTs. They do not connect to the existing custom Node identity service yet. Do not expose the database until the auth bridge, migration tests and abuse controls are complete.

## Phone + password without registration SMS

Supabase Auth supports password sign-up/sign-in using a phone number. In the hosted project, enable the Phone provider and turn off phone confirmation if registration must not send an OTP. This deliberately leaves phone ownership unverified: recycled or mistyped numbers can create account-ownership risks. Supabase documents this trade-off and recommends stronger account protection for phone-based identities: https://supabase.com/docs/guides/auth/passwords

The Auth profile trigger copies the Auth user's phone and nickname metadata into `snichat_profiles`. The app must still be migrated to Supabase Auth so database requests carry Supabase access tokens; the current custom identity bearer token is not accepted by these RLS policies.


## Flutter client integration status

The earlier Supabase Flutter Auth checkpoint has been removed from the runtime client. The app now uses the phone/password identity API and Matrix client. The SQL migrations remain an un-applied prototype.

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`

The GitHub Actions workflow reads these from repository Actions secrets and passes them as Dart defines to Android and Web builds. The anon key is a public client key; never put a Supabase service-role key in the app or GitHub build variables.

 Registration expects Phone confirmations to be disabled; if Supabase returns no session, the app displays a setup error rather than pretending registration succeeded.

The migrations have not been applied to a live project and are not used by the active Flutter runtime.
