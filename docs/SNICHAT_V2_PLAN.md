# Snichat v2 — product and engineering plan

Status: foundation branch; no production migration performed.
Target: 100 initial users; Android, iOS, and desktop; Russian mobile-network reachability without VPN; no voice/video calls.

## Product scope
- Phone number + one-time SMS verification + user password.
- Personal and group chats.
- Edit/delete messages, replies, forwarding, reactions, pinned messages.
- Photos, videos, voice notes, arbitrary files, stickers.
- Profiles: nickname, avatar, phone number, online and last-seen.
- End-to-end encryption (E2EE) for personal and group conversations.
- Cosmic visual identity.
- No audio/video calling.

## Architecture decision
Use the Matrix protocol as the messaging and E2EE foundation rather than inventing a cryptographic protocol.
- Clients: Flutter, sharing one codebase across Android, iOS, and desktop targets.
- Messaging: Matrix homeserver (Synapse or a compatible implementation) with PostgreSQL.
- Encryption: Matrix Olm/Megolm through a maintained Matrix SDK; do not implement cryptography manually.
- Account gateway: a small Snichat service for phone OTP, password policy, rate limiting, and mapping verified phone accounts to Matrix identities.
- Media: encrypted client-side before upload; S3-compatible object storage. The server stores ciphertext and metadata only.
- Realtime: Matrix sync / client SDK; no custom polling transport.
- Push: platform push integrations where available, with reconnect/sync fallback. Push availability is platform- and network-dependent.
- No TURN/SFU infrastructure because calls are out of scope.

## Russian network reachability
A successful health check from one network does not prove availability on Russian mobile operators. The deployment must be tested from several independent Russian carriers, both Wi-Fi and mobile data.
- Prefer a stable HTTPS endpoint and standard ports.
- Keep API, media, and push endpoints configurable so the domain/provider can be changed without forcing a client rewrite.
- Avoid depending on a single CDN or gateway as the only route.
- Maintain a second endpoint/region as a future resilience measure; this is not free to guarantee.
- Do not claim works in Russia until carrier tests pass.

## Cost and feasibility
A zero-ruble budget is suitable for development and small closed tests only if free-tier quotas are available. It cannot guarantee always-on hosting, durable storage, backups, SMS delivery, or platform push delivery. SMS is normally paid; development can use test OTP codes, but public registration requires a funded SMS provider or another verified delivery channel.

## Security requirements
- Never store plaintext passwords; use Argon2id or scrypt with unique salts and server-side rate limits.
- OTPs are short-lived, single-use, rate-limited, and never logged.
- E2EE keys are generated and held on clients; server-side services must not receive plaintext message content or media keys.
- Use maintained Matrix SDK crypto; verify device keys and support device revocation/recovery.
- Backups must be designed so they do not silently weaken E2EE.
- Add abuse controls, account recovery policy, privacy policy, and independent security review before public release.

## Delivery milestones
1. Inventory the current repository and preserve the existing release candidate.
2. Establish the v2 Flutter client and Matrix development environment on this branch.
3. Implement and test phone verification/account mapping (test OTP only until an SMS provider is funded).
4. Implement personal and group E2EE chats and core message actions.
5. Implement encrypted media, voice notes, files, stickers, profiles, and presence.
6. Add Android/iOS/desktop builds and platform push integration.
7. Test on Russian carrier networks and fix measured failures.
8. Run security, backup/restore, and 100-user load tests before any production cutover.

## Existing project preservation
The existing repository is a Node.js web messenger with a Render deployment and a Cloudflare Worker experiment. Prior mobile tests showed connection timeouts to the Worker on at least one mobile route, so neither the Worker nor Render endpoint is assumed to be reachable from every Russian carrier. Keep messenger-release-candidate unchanged; all v2 work belongs on this branch until validated.

## Definition of done for the first technical milestone
- A reproducible local development environment.
- A running development homeserver with persistent PostgreSQL.
- A Flutter app that can register/login against a development identity flow and connect to the homeserver.
- E2EE verified between two independent test devices.
- CI builds that do not publish to production.