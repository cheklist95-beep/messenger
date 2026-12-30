# Snichat local infrastructure

## Start the development stack

1. Copy `.env.example` to `.env` and set a long random `POSTGRES_PASSWORD`.
2. Generate Synapse configuration once:

```sh
docker compose run --rm --entrypoint /start.py synapse generate
```

3. Edit `synapse/homeserver.yaml`: set `database` to PostgreSQL using host `postgres`, database/user `synapse`, and the password from `.env`; keep the generated signing key private. Bind Synapse to `0.0.0.0:8008` inside the container.
4. Create the identity database in PostgreSQL:

```sh
docker compose exec postgres psql -U synapse -d postgres -c 'CREATE DATABASE snichat_identity OWNER synapse;'
```

5. Start services with `docker compose up -d --build`.
6. Check `http://127.0.0.1:8090/health` and `http://127.0.0.1:8008/_matrix/client/versions`.

Development OTP is `123456` only when `OTP_DEV_MODE=true` and `NODE_ENV` is not production. Never expose this mode publicly. Production startup explicitly refuses it.

## Current boundary

The identity service implements phone OTP verification and secure password hashing as a separate foundation. It does not yet provision Matrix accounts, issue login sessions, or provide a production SMS adapter for a named provider. The Flutter shell is not yet connected to this service or Matrix. Do not expose this stack to the public internet until TLS, provider integration, account provisioning, auth/session handling, backups, and security review are complete.