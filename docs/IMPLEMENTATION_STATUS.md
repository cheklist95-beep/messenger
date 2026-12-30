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
- Matrix SDK integration in Flutter and E2EE device/key management.
- Server-side Matrix user provisioning and Matrix login are implemented behind the Synapse shared-secret configuration.
- Identity login returns a Matrix access token when Synapse provisioning is configured; the Flutter app stores it in secure storage.
- Production SMS provider adapter configuration and delivery tests.
- Encrypted media upload, push notifications, online presence, group/chat UX, and real-time message sync.
- iOS project/build and desktop project/build.
- Russian carrier reachability testing.

## Verification state
- Source and workflow files are committed to the `snichat-v2-foundation` branch.
- A Flutter syntax issue was fixed after the first failed workflow. The newest workflow run is still in progress; no APK artifact is verified yet.
- No public deployment has been made. The existing release candidate and production service have not been changed.

## Next implementation order
1. Integrate a maintained Matrix Flutter SDK, restore the stored Matrix session, and verify device/key backup behavior.
2. Implement direct/group rooms, message actions, encrypted media, and push.
3. Configure and test a real SMS provider; validate Synapse shared-secret provisioning end to end.
4. Add iOS and desktop build pipelines.
5. Perform independent security review, backup/restore test, and carrier testing before production rollout.