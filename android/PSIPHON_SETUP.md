# Snichat Android — Psiphon integration test

This branch contains an **optional** Psiphon tunnel integration for the Android WebView.

## Current behavior

- If `android/app/src/main/assets/psiphon_config.json` is absent or incomplete, Snichat keeps its existing direct connection to Render.
- If a valid provider-issued configuration is present at that path, the app starts the Psiphon library, waits for its local HTTP proxy, configures AndroidX WebView proxy override, and only then opens Snichat.
- The photo-to-gallery native downloader also uses the local HTTP proxy when the tunnel is enabled.
- No Android system VPN profile or separate VPN app is required for this WebView-proxy mode.

## Required before a real connection test

Psiphon's public sample explicitly says the following values are supplied by Psiphon Inc.:

- `PropagationChannelId`
- `SponsorId`
- `RemoteServerListURLs`
- `RemoteServerListSignaturePublicKey`

The repository must **not** invent these values. Obtain an app/client configuration and distribution authorization from Psiphon Inc., then place the supplied JSON at:

`android/app/src/main/assets/psiphon_config.json`

Do not commit private credentials or any provider-issued configuration unless Psiphon confirms it is intended for public distribution. The build intentionally works without this file and retains the old direct-connection behavior.

## Coverage limits to test

- WebView API calls, SSE, image/video/audio uploads and downloads made by WebView should use the configured local HTTP proxy.
- Native Firebase Cloud Messaging traffic is not automatically routed through the WebView proxy.
- Android DownloadManager traffic is not automatically routed through the WebView proxy.
- WebRTC does not honor the WebView proxy; Snichat currently does not offer calls.
- The Psiphon connection itself can fail or be unavailable on a given network. This integration does not guarantee access from every Russian mobile or fixed-line provider.

## Licensing

The Psiphon Tunnel Core Android library source declares GPL-3.0-or-later. Before distributing an APK containing this library, review the applicable license obligations and make the corresponding source and notices available as required. See the upstream project and library repository:

- https://github.com/Psiphon-Labs/psiphon-tunnel-core
- https://github.com/Psiphon-Labs/psiphon-tunnel-core-Android-library

## Upstream integration references

- https://github.com/Psiphon-Labs/psiphon-tunnel-core/blob/master/MobileLibrary/Android/README.md
- https://github.com/Psiphon-Labs/psiphon-tunnel-core/blob/master/MobileLibrary/Android/SampleApps/TunneledWebView/README.md
