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

The underlying engines are separately licensed:
- https://github.com/hufrea/byedpi — MIT license (confirmed in its LICENSE file).
- https://github.com/heiher/hev-socks5-tunnel — MIT license (confirmed in its LICENSE file).

This permits a cleaner implementation strategy: write an original Snichat Android integration around the MIT-licensed engines, preserve their copyright/license notices, and independently audit all nested third-party components. Do not copy the GPL-licensed ByeDPIAndroid Kotlin service or JNI wrapper.

Preferred first prototype: local proxy mode, not a device-wide VPN:
1. Build the MIT ByeDPI engine and run its SOCKS5 listener on loopback only (127.0.0.1).
2. Build an original small local HTTP CONNECT-to-SOCKS5 bridge, also bound to loopback only.
3. Route Snichat WebView requests through AndroidX WebView ProxyController to that local HTTP bridge.
4. Route native file downloads and gallery-save HTTP requests through the same local bridge.
5. Keep Firebase Cloud Messaging explicitly classified as direct/native traffic until it has its own supported routing design and tests.
6. Make start/stop lifecycle robust; if the local proxy fails, show a clear connection error and never silently claim that traffic is protected or bypassed.

This proxy-only approach avoids taking over Android's VPN slot and avoids requiring VpnService consent. It must still be verified that the Android System WebView honors the proxy for HTTPS CONNECT, SSE, WebSocket/realtime, and media uploads. If that proves unreliable, a VPNService prototype can be evaluated separately, with explicit socket protection and per-app routing.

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
