# Snichat — direct Russian-hosting profile

This deployment profile deliberately has **no Cloudflare Worker, Cloudflare Tunnel, Supabase Cloud, or Render dependency** in the runtime path. Clients connect directly over HTTPS to a VPS with a public IPv4 address in Russia.

## Topology

- Caddy: public HTTPS on TCP 80/443; obtains and renews Let's Encrypt certificates.
- Matrix Synapse: encrypted chat transport, internal-only on the Docker network.
- PostgreSQL: persistent Synapse and identity databases.
- Snichat identity API: phone + password authentication, Argon2id, session tokens, Matrix provisioning and optional SMS-notification settings.
- SMS.RU: optional outbound notification provider. It is not used for login or registration.

## Deploy

1. Rent or obtain a Linux VPS in a Russian data centre with a public IPv4 address, persistent SSD and Docker Compose v2. A permanent free VPS is not assumed; trial credits are not production hosting.
2. Create DNS A records for `API_DOMAIN` and `MATRIX_DOMAIN` pointing directly to that VPS. Do not proxy these records through Cloudflare. Allow inbound TCP 80 and 443.
3. Copy `.env.example` to `.env`; set real domains and generate three independent secrets (at least 32 random bytes each). Never commit `.env`.
4. Generate Synapse configuration once:
   ```sh
   docker compose --env-file .env run --rm --entrypoint /start.py synapse generate
   ```
5. Edit the generated `synapse_data` volume's `homeserver.yaml` on first boot or generate the configuration with the matching Synapse config tooling. Set PostgreSQL host `postgres`, database/user `synapse`, password from `.env`; bind the client listener to `0.0.0.0:8008`; set `public_baseurl: https://MATRIX_DOMAIN/`; set `registration_shared_secret` to the exact `MATRIX_REGISTRATION_SHARED_SECRET`; keep public self-registration disabled.
6. Start the stack:
   ```sh
   docker compose --env-file .env up -d --build
   ```
7. Check:
   - `https://API_DOMAIN/health`
   - `https://MATRIX_DOMAIN/_matrix/client/versions`
8. Build the Android app with `--dart-define=SNICHAT_IDENTITY_URL=https://API_DOMAIN`. The identity API returns the public Matrix URL to the client during login.
9. Before inviting users, run the two-device encrypted-chat test over Russian mobile data, verify media, backups and restore, and review security/firewall settings.

## Sizing and cost

For a small pilot (around 20 users), start by evaluating 2 vCPU / 4 GB RAM / SSD; actual sizing depends on media volume and message activity. This is a planning estimate, not a measured benchmark. A persistent VPS, domain and SMS delivery may cost money. Do not create paid infrastructure without checking the provider's final price.

## SMS notifications

The identity service exposes an opt-in preference and an internal notification hook. SMS text contains only a generic notification, never message contents. Configure `SMS_RU_API_ID` on the server only. `SMS_RU_TEST=true` is the safe default and prevents real delivery. Set it to `false` only after checking provider configuration and obtaining consent from each recipient. SMS delivery is paid and is not required for chat operation.

The notification hook must be called by the chat-event worker after a new message is accepted. It is intentionally not called from the Flutter app, and its bearer token must remain server-side.

## Russia reachability gate

A Russian VPS is only a more controllable starting point, not proof of reachability. Test the API and Matrix domains from several independent Russian carriers (MTS, Beeline, MegaFon and T2), both Wi-Fi and mobile data, IPv4 and IPv6 if enabled. Keep the DNS A records direct and avoid mandatory foreign edge services. No application can guarantee access during carrier outages or network allow-list restrictions.

## Operational safeguards

- Persistent Docker volumes are mandatory. Back up PostgreSQL and Synapse media/config daily and test restoration.
- Restrict SSH, firewall all ports except 22 (or your chosen SSH port), 80 and 443; do not expose PostgreSQL or Synapse's 8008/identity's 8090 directly.
- Rotate secrets if exposed. Keep server logs free of passwords, access tokens, SMS API IDs and message contents.
- Keep the Matrix image pinned and upgrade deliberately after backups; do not use `latest` for production.
- This is a deployment template. It has not been deployed to a real Russian VPS or tested against Russian carrier networks yet.
