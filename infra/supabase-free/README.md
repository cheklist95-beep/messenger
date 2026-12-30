# Snichat v2 — zero-cost serverless backend

## Decision

Use Supabase Free as the first zero-monthly-cost prototype backend instead of running a permanent VM. This is a trial architecture, not a promise of unlimited or permanent free production hosting.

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

The RPCs require Supabase Auth JWTs. They do not connect to the existing custom Node identity service yet. Do not expose the database until the auth bridge, migration tests and abuse controls are complete.
