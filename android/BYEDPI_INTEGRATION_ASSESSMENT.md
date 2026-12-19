# Snichat local ByeDPI prototype

Date: 2026-12-20
Branch: byedpi-local-proxy-prototype
Status: native integration implemented and latest Android debug build passed; device/network tests are still required.

## Implemented in this branch

- Vendored the upstream ByeDPI SOCKS5 engine from https://github.com/hufrea/byedpi under its MIT license. The original LICENSE is preserved beside the source.
- Built the engine as an Android native shared library with NDK/CMake.
- Added a JNI wrapper that starts and stops the native engine on a background thread.
- Bound the SOCKS5 listener to an ephemeral loopback port (127.0.0.1), not a public interface.
- Added an original Java HTTP CONNECT-to-SOCKS5 bridge bound to loopback.
- Routed Snichat WebView traffic through AndroidX WebView ProxyController.
- Routed native downloads and gallery-save HTTP requests through the active local proxy on supported Android versions.
- Removed the unused Psiphon SDK from this prototype. The GPL-3.0 ByeDPIAndroid application/service/JNI wrapper is not copied or linked.
- No Android VpnService is used, so this design does not occupy Android's VPN slot and does not show the system VPN-consent dialog.

## Build verification

- First native compile attempt failed because Android API 23 does not expose getifaddrs/freeifaddrs declarations in the same way as desktop Linux. The Android-specific interface-name branch was changed to accept numeric IPv6 scope IDs without calling those functions.
- GitHub Actions run 50541678018 succeeded for commit a0ccba0726062c90dc1c07fb4a32d4e28dbfa3f5.
- GitHub Actions run 50541804772 succeeded for commit 8ecd17c321d7918a4492d013056ff689f0aa54cf.
- GitHub Actions run 50542693449 succeeded for commit 2bed65039872a81fbb7dcbf8bbce29962399a5dc.
- Latest artifact: messenger-android-debug, artifact ID 17331881809.
- The APK contains native libraries for arm64-v8a, armeabi-v7a, x86, and x86_64. The arm64 library's ELF LOAD segments are aligned to 16 KB.
- The MIT license notice is packaged in app assets; the unused Psiphon SDK and Maven repository are removed.
- A successful compile does not prove that the local engine starts on a physical device or bypasses a particular provider's DPI filtering.

## Current traffic coverage and gaps

- WebView HTTPS requests, including login, messages, media upload, SSE/realtime, and WebSocket traffic where supported by WebView, are intended to use the local proxy.
- Native file downloads and photo-to-gallery requests use the local proxy on Android 10+; older Android versions retain the existing direct DownloadManager path / gallery limitation.
- Firebase Cloud Messaging is native Google Play services traffic and is not routed by WebView ProxyController. Push delivery must be tested separately and may remain unavailable if the provider blocks its endpoints.
- Device contacts and local file selection are local Android operations and do not need proxying.

## Required tests before release

1. Confirm the latest CI build succeeds and that the APK packages the native library for supported ABIs.
2. Install only on a test device; verify native SOCKS startup, clean shutdown, and restart after Activity recreation.
3. Test login, session cookies, personal/group messages, SSE reconnects, and WebSocket behavior.
4. Test photo/video/audio uploads, file downloads, and gallery saves.
5. Test FCM token retrieval and push delivery separately.
6. Repeat over multiple Russian mobile operators and fixed broadband networks, including Wi-Fi/mobile switching, airplane mode, app background/foreground, and process death.
7. Do not merge to the release branch until these tests pass.

## Limits

ByeDPI is a local DPI-desynchronization proxy, not a VPN server. It does not encrypt traffic itself, hide the public IP, or guarantee access. It can help with some DPI/SNI-based restrictions only. It cannot solve destination IP blocking, DNS poisoning/filtering, unavailable hosting, or every operator-specific blocking method. Normal HTTPS encryption remains in place between the app and its service.

The prototype is isolated from the stable release branch and production server.
