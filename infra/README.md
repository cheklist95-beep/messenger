# Snichat local infrastructure

## Start the development stack

1. Copy `.env.example` to `.env` and set a long random `POSTGRES_PASSWORD`. Set `MATRIX_PUBLIC_BASE_URL` to the HTTPS URL mobile clients can reach (for Android emulator-only local testing, use `http://10.0.2.2:8008`; never use the Docker hostname `synapse` in the app).
2. Generate Synapse configuration once:

```sh
docker compose run --rm --entrypoint /start.py synapse generate
```

3. Edit `synapse/homeserver.yaml`: set `database` to PostgreSQL using host `postgres`, database/user `synapse`, and the password from `.env`; keep the generated signing key private. Bind Synapse to `0.0.0.0:8008` inside the container. Add `registration_shared_secret` with the exact value of `MATRIX_REGISTRATION_SHARED_SECRET` from `.env`, and set `enable_registration: false` so public self-registration stays disabled. Keep this secret server-side only.
4. On a fresh PostgreSQL volume, `infra/init/01-create-identity-db.sql` creates the `snichat_identity` database automatically. If you reuse an older volume where that database is missing, create it once with `docker compose exec postgres psql -U synapse -d postgres -c 'CREATE DATABASE snichat_identity OWNER synapse;'`.
5. Start services with `docker compose up -d --build`.
6. Check `http://127.0.0.1:8090/health` and `http://127.0.0.1:8008/_matrix/client/versions`.

Development OTP is `123456` only when `OTP_DEV_MODE=true` and `NODE_ENV` is not production. Never expose this mode publicly. Production startup explicitly refuses it.

## Current boundary

The identity service implements phone OTP verification, Argon2id password hashing, bearer sessions, and server-side Matrix account provisioning through Synapse's shared-secret admin registration endpoint. On successful login it can return a Matrix access token to the authenticated client. The Matrix shared secret is never sent to the app. If Matrix is not configured or temporarily unavailable, identity registration remains available and provisioning is retried at login. The Flutter client now uses the Matrix Dart SDK and native Vodozemac implementation for E2EE, and it requests encryption for new direct/group rooms. Web currently has no Vodozemac WASM bundle, so chat creation is intentionally disabled there. The generic SMS HTTP adapter still needs a provider-specific integration and delivery test. The Matrix SDK and Vodozemac are AGPL-3.0-or-later; comply with the license and source-disclosure terms when distributing the app. Do not expose this stack publicly until TLS, provider integration, backups, rate-limit hardening, and security review are complete.