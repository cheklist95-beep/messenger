# ByeDPI integration assessment for Snichat

Date: 2026-12-20
Target branch: psiphon-integration-test
Status: investigation only; no ByeDPI code copied or linked into Snichat.

## Verified build state

The Android debug build for commit d74c07cda333e3068b798b41b90d7c7ff71804fd completed successfully:
- GitHub Actions run: 50537983266
- Workflow: Build Android APK
- Job: build
- Conclusion: success
- Artifact: messenger-android-debug (artifact ID 17329822067)

A successful compile is not a runtime test and does not prove that any DPI restriction is bypassed.

## What was inspected in ByeDPIAndroid

Repository: https://github.com/dovecoteescapee/ByeDPIAndroid
Inspected:
- app/src/main/java/io/github/dovecoteescapee/byedpi/services/ByeDpiVpnService.kt
- app/src/main/java/io/github/dovecoteescapee/byedpi/core/TProxyService.kt
- app/src/main/java/io/github/dovecoteescapee/byedpi/core/ByeDpiProxy.kt
- app/src/main/AndroidManifest.xml
- app/build.gradle.kts
- README.md
- LICENSE

The project combines a native ByeDPI SOCKS5 proxy with hev-socks5-tunnel and Android VpnService. Its README says it processes traffic locally and does not use a remote VPN server, encrypt traffic, or hide the public IP address. It requires Android's VPN permission dialog despite not using a commercial VPN server.

## Critical integration findings

1. The upstream VpnService builder currently adds a default route for all IPv4 traffic and calls addDisallowedApplication(applicationContext.packageName). This means it captures traffic from other apps, not the VPN app itself.
2. Android VpnService.Builder supports per-app allowlisting with addAllowedApplication(packageName). That is the direction required for Snichat-only routing.
3. Merely switching to addAllowedApplication is not sufficient. Snichat's own native proxy sockets must be excluded from the TUN route using VpnService.protect(socket) (or an equivalent protected-socket callback into native code); otherwise the proxy's outbound connections can loop back into its own VPN tunnel.
4. The upstream implementation includes native C/C++ components and two git submodules (ByeDPI and hev-socks5-tunnel), JNI bindings, Kotlin service lifecycle code, and NDK/CMake configuration. This is not a small Java-only dependency and cannot safely be embedded by copying only the Kotlin service.
5. The current Snichat Android app already has a separate Psiphon test integration. Psiphon and a new VpnService must not be started together: Android allows only one active VPN service per user/profile. The test UI must explicitly select one transport and stop the other before switching.
6. WebView traffic, native downloads, photo/video uploads, SSE/realtime, and Firebase Cloud Messaging need separate runtime verification. A successful APK build alone is insufficient.

## License and distribution

ByeDPIAndroid is GPL-3.0. Its bundled/native dependencies have their own license notices and must be audited individually. If the combined Snichat APK is distributed with GPL-covered components, source-code, license-notice, and corresponding-source obligations may apply to the combined work. Do not ship an integrated build as a closed-source product until the distribution model is reviewed and all component licenses are satisfied.

## Decision

Do not merge or distribute an embedded ByeDPI build yet. The safe next implementation stage is a separate prototype branch that:
- imports the complete native dependency chain with its licenses and submodules intact;
- implements Snichat-only VPN routing;
- protects the proxy's own outbound sockets to prevent routing loops;
- keeps Psiphon and ByeDPI mutually exclusive;
- exposes a clear on/off state and a reliable stop path;
- tests login, chat, SSE, media upload/download, gallery save, and push delivery on multiple Russian mobile and Wi-Fi networks.

If the product must remain proprietary without publishing corresponding source, do not embed this GPL-3.0 project; select a permissively licensed implementation or use a separately installed compatible app instead.

## Known limitation

Local DPI desynchronization can help only with certain DPI-based restrictions. It cannot guarantee access if the destination host/IP is blocked, the service itself is unavailable, or the operator uses a different blocking method. No claim of universal VPN-free availability should be made before real network tests.
