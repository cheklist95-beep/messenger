# ByeDPI integration assessment for Snichat

Date: 2026-12-20
Target branch: psiphon-integration-test
Status: architecture investigation; no third-party source code copied into Snichat.

## Verified build state

The Android debug build for commit d74c07cda333e3068b798b41b90d7c7ff71804fd completed successfully:
- GitHub Actions run: 50537983266
- Workflow: Build Android APK
- Job: build
- Conclusion: success
- Artifact: messenger-android-debug (artifact ID 17329822067)

A successful compile is not a runtime test and does not prove that any DPI restriction is bypassed.

## What was inspected

Repository: https://github.com/dovecoteescapee/ByeDPIAndroid

Inspected the Android VPN service, JNI bridge, native build configuration, manifest, README, and license. The upstream app combines a local ByeDPI SOCKS5 proxy with hev-socks5-tunnel and Android VpnService. Its README says it processes traffic locally and does not use a remote VPN server, encrypt traffic, or hide the public IP address. Android's system VPN permission dialog is still required for its VpnService mode.

## Findings about reusing the complete Android app

1. The upstream VpnService builder adds a default route for all IPv4 traffic and calls addDisallowedApplication(applicationContext.packageName). This captures traffic from other apps, not the VPN app itself.
2. Android VpnService.Builder supports per-app allowlisting with addAllowedApplication(packageName), but this alone is not enough for Snichat. The proxy's own outbound sockets must be excluded using VpnService.protect(socket) or an equivalent native protected-socket callback. Otherwise the proxy can route its own connections back into its TUN and create a loop.
3. The upstream Android application is GPL-3.0. Copying or integrating its Kotlin service/JNI wrapper into a distributed Snichat APK would require a full GPL compliance review and may require distributing the combined corresponding source. Do not copy the upstream Android app layer into a closed-source distribution.

## Better licensing and architecture route

The selected engine is https://github.com/hufrea/byedpi — MIT license (its upstream LICENSE file is included beside the vendored source). The separate hev-socks5-tunnel project is not used in this prototype: ByeDPI already exposes a local SOCKS5 proxy, so an additional tun2socks/VPN layer is unnecessary.

The implementation strategy is an original Snichat Android integration around the MIT-licensed ByeDPI engine, with its copyright/license notice preserved. Do not copy the GPL-licensed ByeDPIAndroid Kotlin service or JNI wrapper.

Prototype architecture: local proxy mode, not a device-wide VPN:
1. Build the MIT ByeDPI engine as an Android native library and bind its SOCKS5 listener to 127.0.0.1 only.
2. Run an original local HTTP CONNECT-to-SOCKS5 bridge, also bound to 127.0.0.1.
3. Route Snichat WebView requests through AndroidX WebView ProxyController to that local HTTP bridge.
4. Route native file downloads and gallery-save HTTP requests through the same local bridge.
5. Firebase Cloud Messaging remains direct/native traffic; it is not routed through the WebView proxy and needs separate verification.
6. Stop the native engine and bridge cleanly with the activity lifecycle; if startup fails, fall back visibly rather than claiming the bypass is active.

This proxy-only approach does not take over Android's VPN slot and does not require VpnService consent. It still needs runtime verification for HTTPS CONNECT, SSE, WebSocket/realtime, media uploads, downloads, and push delivery.

## Integration blockers and tests

The engine build and local HTTP bridge are not yet implemented. Before any merge, test:
- Login and session cookies.
- Personal and group messaging.
- SSE/realtime reconnect and WebSocket traffic, if used.
- Photo/video/audio upload and download.
- Native download and save-to-gallery paths.
- Push delivery (FCM separately from WebView traffic).
- Switching Wi-Fi/mobile networks, airplane mode, app background/foreground, process death, and Android versions.
- At least several Russian mobile operators and fixed broadband networks.

The Android build that passed above contains only the existing Psiphon test integration; it is not a ByeDPI build and is not a ready-to-install VPN-free solution.

## Known limitations

Local DPI desynchronization can help only with certain DPI-based restrictions. It cannot guarantee access if the destination host/IP is blocked, the service itself is unavailable, or the operator uses a different blocking method. It does not encrypt traffic or hide the user's public IP. No claim of universal VPN-free availability should be made before real network tests.
