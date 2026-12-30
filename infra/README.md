# Snichat infrastructure

## Local development

1. Copy `.env.example` to `.env` and set strong, unique values for `POSTGRES_PASSWORD` and `MATRIX_REGISTRATION_SHARED_SECRET`.
2. Generate Synapse configuration once:

```sh
docker compose run --rm --entrypoint /start.py synapse generate
```

3. Edit `synapse/homeserver.yaml`: configure PostgreSQL with host `postgres`, database/user `synapse`, and the password from `.env`. Bind the client listener to `0.0.0.0:8008` inside the container. Set `registration_shared_secret` to the exact value of `MATRIX_REGISTRATION_SHARED_SECRET`, and keep public self-registration disabled.
4. On a fresh PostgreSQL volume, `infra/init/01-create-identity-db.sql` creates the `snichat_identity` database.
5. Start services with `docker compose up -d --build`.
6. Check `http://127.0.0.1:8090/health` and `http://127.0.0.1:8008/_matrix/client/versions`.

## Authentication

- Registration and login use phone number + password; registration also asks for a nickname.
- No SMS verification code is used.
- Passwords are hashed with Argon2id. Identity sessions expire after 30 days.
- Phone ownership is not verified, so a person can register a number they do not own. Do not treat the phone number as proof of identity.
- SMS notifications for new messages are not implemented yet; they require a provider integration, consent/preferences, and delivery testing.

## Direct deployment for Russian mobile networks

A separate production-oriented profile is available in [`infra/russia`](./russia/README.md). It uses direct HTTPS on a Russian VPS with Caddy, PostgreSQL, Synapse and the identity API; Cloudflare and Supabase are not required in the runtime path. It is a template only and has not been deployed or tested on Russian carriers.

## Deployment boundary

The identity API can run without Matrix, but message delivery, room creation, and E2EE require a reachable public Matrix homeserver. Synapse must have persistent storage for its configuration/media and a persistent PostgreSQL database. A temporary or ephemeral filesystem is not acceptable for production data.

The current Render free compute option does not provide the persistent disk required by this Synapse deployment. A durable custom Matrix server therefore cannot honestly be deployed as a zero-cost Render stack. Do not deploy the existing production Render service or expose this stack publicly until a durable hosting plan, HTTPS domain, backups, rate-limit hardening, and security review are in place.

## Licensing

The Matrix SDK and Vodozemac dependencies are AGPL-3.0-or-later. Comply with the license and source-disclosure terms when distributing the app.
