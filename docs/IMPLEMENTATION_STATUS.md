# Snichat v2 implementation status

Last updated: 2026-12-30

## Implemented in this branch
- Flutter application shell with a cosmic theme and Chats, Contacts, Profile navigation.
- GitHub Actions workflow intended to generate Android/Web scaffolding, run Flutter tests, build a debug APK and Web app, and syntax-check the identity service.
- Local Docker Compose foundation for PostgreSQL, Matrix Synapse, and the Snichat identity service.
- Identity service endpoints: health, OTP request, OTP verify, account registration, password login, bearer session lookup, and logout/revocation. Passwords use Argon2id.
- Development OTP is available only when explicitly enabled outside production.
- Phone verification proofs are one-use and expire after ten minutes; OTPs expire and have attempt limits.

## Not implemented yet
- Matrix user provisioning and Matrix login/session integration.
- Matrix SDK integration in Flutter and E2EE device/key management.
- Matrix user provisioning and Matrix login/session integration.
- Login and revocable bearer sessions exist in the identity service; Matrix-backed identity is not yet wired.
- Production SMS provider adapter configuration and delivery tests.
- Encrypted media upload, push notifications, online presence, group/chat UX, and real-time message sync.
- iOS project/build and desktop project/build.
- Russian carrier reachability testing.

## Verification state
- Source and workflow files are committed to the `snichat-v2-foundation` branch.
- GitHub Actions has not yet returned a workflow run for the latest commits, and no APK artifact has been verified.
- No public deployment has been made. The existing release candidate and production service have not been changed.

## Next implementation order
1. Add identity login and revocable session endpoints.
2. Provision Matrix accounts from verified phone identities using a server-side admin registration mechanism; never expose the registration shared secret to clients.
3. Integrate the maintained Matrix Flutter SDK and verify E2EE between two devices.
4. Implement chat list, direct/group rooms, message actions, encrypted media, and push.
5. Add iOS and desktop build pipelines.
6. Perform independent security review, backup/restore test, and carrier testing before production rollout.