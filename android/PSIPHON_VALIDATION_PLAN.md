# Snichat Psiphon integration — validation plan

This document is the release gate for the optional Android tunnel integration. It does not claim that circumvention currently works.

## Current gate

- [x] Android Psiphon library dependency and WebView proxy integration compile in the isolated test branch.
- [x] App keeps the existing direct Render connection when no provider configuration is installed.
- [ ] Obtain an integration configuration and written distribution/licensing terms from Psiphon.
- [ ] Verify runtime tunnel establishment on real Android devices.
- [ ] Verify every app network path listed below.
- [ ] Build and test a signed release APK before considering a merge.

## Network-path coverage

| Feature/path | Current routing expectation | Required verification |
|---|---|---|
| WebView page and API requests | WebView proxy override | Login, session restore, chat list, send/edit/delete |
| Realtime SSE | WebView proxy override | Receive messages while app is foregrounded; reconnect after network changes |
| Photo/video/audio upload | WebView proxy override if performed by page JavaScript | Upload each media type; verify large files and interrupted uploads |
| Media display | WebView proxy override | Open media in personal and group chats |
| Native save-photo downloader | Explicit local HTTP proxy when tunnel is active | Save a Supabase image; verify failure cleanup and duplicate-save behavior |
| DownloadManager downloads | Not routed by WebView proxy | Must be replaced or supplemented by an app-owned downloader using the local proxy before claiming tunneled downloads |
| Firebase Cloud Messaging | Native Google Play services traffic is outside WebView proxy | Test independently; do not claim push is tunneled |
| External browser/mail links | Open outside Snichat | Expected to use the device's normal network; do not count as app tunnel coverage |

## Required device/network test matrix

Run on at least one current Android device and one older supported Android device. Repeat on Wi-Fi and mobile data, including the target Russian networks when lawful and available.

1. Clean install with no Psiphon configuration: existing direct mode still opens.
2. Install with provider-issued configuration: tunnel starts and app opens only after proxy setup.
3. Invalid/missing configuration: no crash; clear diagnostic and safe direct-mode behavior.
4. Login, logout, app restart, and session restoration.
5. One-to-one messages: send and receive; edit and delete own messages.
6. Groups: open, send and receive messages, upload and view photo/video/voice messages.
7. Media: upload small and large files; test retry after interruption.
8. Downloads and save-to-gallery: confirm the actual network route, file integrity, and Android storage behavior.
9. Realtime: background/foreground transitions and reconnect after Wi-Fi/mobile-data switching.
10. Push: test with Google Play services available and unavailable; record this separately from tunnel success.
11. Repeated launch/stop cycles: no stuck proxy, stale port, or app startup deadlock.
12. Verify direct-mode rollback if the tunnel cannot start; never silently report that traffic is protected when it is not.

## Release blockers

- Provider-issued configuration and written permission/terms are mandatory; never invent IDs, URLs, keys, or server entries.
- Review GPL-3.0-or-later obligations or obtain separate terms before distributing a closed-source build.
- DownloadManager currently bypasses the WebView proxy and must not be presented as tunneled.
- FCM native traffic is not automatically covered by the WebView proxy.
- A successful test on one operator/device does not guarantee availability on every Russian network.
- Do not merge this branch into the release or deployment branch until all required tests pass.
