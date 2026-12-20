# Snichat VPN integration — implementation status

Status: implementation branch only (`snichat-vpn-integration`). The VPN service, Xray Android engine, local encrypted profile vault, native import/selection menu, Android consent flow, and debug APK build are present on this branch. Production `main` and the existing endpoint remain unchanged.

## Current Android baseline

- Native Android app uses Java + WebView.
- `minSdk 24`, `targetSdk 35` (API 24 is required by the pinned Android Xray wrapper).
- `SnichatVpnService` is registered as an Android `VpnService`; Xray is bundled through the generated AAR.
- The current app continues to open the existing Render endpoint. VPN activation is available through the native Android VPN menu after profiles are imported locally.

## Intended behavior

1. Reuse an already-active third-party VPN; never attempt to replace it.
2. If no VPN is active and Snichat's API is unreachable, request Android's one-time VPN consent and start an app-scoped tunnel.
3. Route only Snichat traffic through the tunnel (per-app VPN); do not capture all device traffic.
4. Load AVS profiles only from a protected configuration-delivery mechanism. Use independently verified AVS nodes with bounded health checks and failover; never count duplicate outbounds as separate nodes.
5. Refresh AVS profiles without shipping subscription credentials in the APK.
6. Stop the tunnel cleanly when no longer needed; preserve FCM push as a separate delivery mechanism.

## Mandatory gates before enabling the tunnel

### 1. Confirm profile compatibility

The AVS subscription is a provider credential; the user has supplied six individual exported Xray JSON profiles. Do not embed the subscription URL or any profile credentials. Identify supported outbound types and validate redacted configurations. Never commit subscription URLs, access tokens, UUIDs, passwords, private keys, short IDs, or full generated configs.

### 2. Choose and audit the engine

The candidate engine is sing-box libbox. Its Android integration requires a host `VpnService` and platform callbacks; adding only a Gradle dependency is not a working VPN. The current Android project targets API 23, while current Android sing-box integration guidance recommends API 24 or newer. Do not raise minSdk until device compatibility is checked.

The libbox/sing-box core is GPL-3.0-or-later. Before shipping it, review the exact version's license and determine whether Snichat can be distributed with the corresponding source and required notices. Do not ship a proprietary build under an incompatible license.

### 3. Resolve secure configuration delivery

Do not hardcode the two subscription URLs in Java, resources, BuildConfig, or the APK. APK obfuscation is not secret storage. A server-side relay would need to be reachable before the tunnel starts; the existing backend and Supabase have not been proven reachable on the target mobile network without VPN. This bootstrap dependency must be solved and tested before implementation can claim automatic recovery.

### 4. Network and Android behavior

- Android permits only one active VPN service per user/profile. If another VPN is active, Snichat must not try to silently replace it.
- Android requires user consent for the first VPN activation through `VpnService.prepare()`.
- Use per-app allowlisting for `com.messenger.cosmic`.
- A VPN does not guarantee background process lifetime or push delivery. Keep FCM independent.
- Add a foreground notification and explicit stop/recovery behavior.

## Safe implementation sequence

1. Validate all supplied AVS profile formats without exposing credentials.
2. Verify the distinct AVS server endpoints from the target mobile network.
3. Complete the GPL compliance decision and select a pinned libbox release.
4. Implement the Android VPN service and per-app routing on this branch.
5. Add protected AVS profile refresh, health checks, and node-to-node failover.
6. Build a diagnostic APK and test on mobile data with no third-party VPN.
7. Only after successful tests, prepare a release PR. Do not change production hosting or delete the current backend during this work.

## Current result

The branch contains a compiled native VPN implementation and a successful Debug APK build. This does not yet prove that any AVS profile connects on a real device or that the app works on Russian mobile networks. Profiles must first be imported locally; there is no remote subscription bootstrap or automatic profile refresh.

## Confirmed Happ-specific findings (2026-12-20)

- Happ's public product information describes it as a client that accepts provider subscription URLs and individual keys; it is not itself the VPN server provider.
- The Happ ecosystem includes Xray JSON profiles and multiple URI protocols. Happwner's own documentation explicitly describes Xray-to-sing-box conversion and notes that some Xray features have no sing-box equivalent. Therefore, a subscription URL alone does not establish that every profile can be converted.
- Happwner can fetch profiles using a device HWID and a Happ User-Agent, and can decrypt certain Happ subscription/profile formats. Its published terms prohibit commercial use, inclusion in commercial products, or monetization without author permission. It must not be embedded in Snichat without permission.
- The AVS subscription URL and all exported profile credentials are private credentials. They are intentionally not copied into source, CI variables, APK resources, or this repository.

## Implemented safe groundwork

- Added `ACCESS_NETWORK_STATE`.
- Added native `SnichatNativePush.getVpnStatus()` diagnostic method. It reports whether Android's active network is a VPN and labels the policy as reuse-existing; it does not start, stop, or replace any VPN.
- The diagnostic explicitly reports `tunnelReady: false`. No fake connected state is exposed.

## Remaining blocker

A secure subscription bootstrap cannot be implemented by hardcoding the two URLs into a public APK. The production backend and Supabase have not been proven reachable without VPN from the target mobile network. The next viable step is to validate the actual subscription response and profile formats locally, then choose a legally distributable engine and a protected delivery design. No traffic is routed through a tunnel until those checks pass.


## First exported profile inspected (2026-12-20)

The user supplied one Xray JSON outbound profile. Its provider label has not been independently confirmed, so do not label it SAUNT or AVS in code or documentation.

Confirmed profile characteristics (credentials intentionally omitted):
- Outbound protocol: VLESS.
- Transport: TCP.
- Security: REALITY.
- Flow: `xtls-rprx-vision`.
- TLS fingerprint: Firefox.
- Destination port: 8443.
- DNS: DoH (Cloudflare and Google), IPv4 preference.
- Routing: QUIC and BitTorrent blocked; private IP ranges routed direct.
- `streamSettings.finalmask.tcp` enables TLS ClientHello fragmentation.

Compatibility assessment:
- This is an Xray-format profile, not a sing-box-native profile.
- Current Xray documentation describes VLESS + REALITY + Vision and the `finalmask` transport extension. The profile therefore points toward an Xray-core-based Android integration rather than assuming a generic sing-box conversion will preserve every option.
- The supplied `finalmask.fragment` uses `lengths` and `delays` arrays. Validate these exact field names against the pinned Xray-core build with its config test command; do not silently drop this extension or claim compatibility based only on JSON parsing.
- The profile contains a UUID and endpoint details. They must not be committed, embedded in APK resources, or printed in CI logs.

Implementation decision:
- Evaluate a pinned Xray-core Android embedding path and its MPL-2.0 obligations before choosing it. Keep the existing app minSdk and production endpoint unchanged during evaluation.
- Before enabling a tunnel, build a local config-validation test from a redacted fixture, then implement the Android VpnService/TUN bridge and per-app routing.
- The first profile alone does not establish that both provider subscriptions can be refreshed securely or that the endpoint is reachable from the user's mobile network without VPN.


## Android Xray embedding candidate

A maintained Go-mobile wrapper candidate was inspected: `github.com/2dust/AndroidLibXrayLite`. Its current module pins `github.com/xtls/xray-core` and documents building an Android AAR with gomobile at Android API 24. This is a more direct route for this Xray JSON profile than translating it to sing-box, but it raises the app's practical minimum Android API to 24 and requires a pinned Go/NDK build toolchain in CI.

Before adoption:
- inspect the wrapper's exported API and license files at the exact pinned commit;
- pin its Go module graph and build inputs;
- confirm the selected Xray-core revision parses the supplied `finalmask.fragment` fields;
- build AARs for the device ABIs actually used by Snichat;
- implement the Android `VpnService` TUN descriptor bridge and protect the engine's upstream sockets from routing back into its own tunnel;
- test DNS, IPv4, UDP, app-only routing, stop/restart, and handover from an already-active VPN.

No wrapper or native binary has been added to the APK yet. The candidate is an evaluation target, not a completed integration.


## Additional AVS exports inspected (2026-12-20)

Two more user-supplied Xray JSON profiles were inspected. Credentials and endpoint identifiers are intentionally omitted.

### Second supplied profile (label: Japan)

- VLESS over TCP with REALITY and Vision.
- Contains two outbound tags, `main` and `backup`, but both point to the same endpoint and use the same credentials. This is not an independent failover node.
- The `backup` outbound enables `finalmask.tcp` TLS ClientHello fragmentation; `main` does not.
- Balancer selects only `main`; `backup` is configured as fallback. Observatory monitors only `main`.
- Routing sends QUIC and BitTorrent to block; private IP ranges direct; selected Russian/game domains direct.
- Do not count this configuration as two servers or as verified failover.

### Third supplied profile (label: Germany LTE #1)

- VLESS over TCP with REALITY and Vision.
- Uses a distinct endpoint from the Japan profile.
- DNS-over-HTTPS uses Cloudflare and Google with IPv4 preference.
- Routes QUIC and BitTorrent to block and private IP ranges direct.
- Contains SOCKS and HTTP localhost inbounds. These are not Android TUN integration; the Android service must provide the TUN bridge and must not expose these localhost proxy ports as a substitute.
- Includes sniffing exclusions for Apple push and STUN domains. These need platform-specific review; they do not by themselves guarantee Android push or STUN bypass.

### Fourth supplied profile (label: USA LTE #2)

- VLESS over TCP with REALITY and Vision.
- Uses a distinct hostname/endpoint from the Germany LTE #1 profile.
- Enables `finalmask.tcp` TLS ClientHello fragmentation with the supplied packet/length/delay settings.
- DNS-over-HTTPS uses Cloudflare and Google with IPv4 preference.
- Routes QUIC and BitTorrent to block and private IP ranges direct.
- Requires exact `finalmask.fragment` compatibility validation against the pinned Xray-core version before use.

### Current profile inventory and failover status

- Three distinct endpoint identities have been supplied across the inspected exports: the first Germany profile, the Japan-labelled profile, and the later Germany/USA profiles may include endpoint differences; the Japan profile's main and backup are identical and count as one node.
- The two later profiles (Germany LTE #1 and USA LTE #2) have distinct endpoint identities and are candidates for independent nodes.
- Do not select a production primary/backup solely from country labels. Measure reachability and latency from the target mobile network and verify authentication/config validity.
- No profile credentials, UUIDs, public keys, short IDs, or full endpoints are stored in this document or source control.


## Complete AVS export inventory (2026-12-20)

Six individual exports have now been supplied. Only AVS is in scope; SAUNT is excluded.

| Export label | Outbound | Transport/security | Notes |
|---|---|---|---|
| Germany LTE #2 | VLESS | TCP + REALITY + Vision | Includes `finalmask.tcp` TLS ClientHello fragmentation |
| Japan | VLESS | TCP + REALITY + Vision | `main` and `backup` are the same endpoint/credentials; count as one node, not two |
| Germany LTE #1 | VLESS | TCP + REALITY + Vision | Separate endpoint; no `finalmask` in this export |
| USA LTE #2 | VLESS | TCP + REALITY + Vision | Separate endpoint; includes `finalmask.tcp` TLS ClientHello fragmentation |
| Germany TLS | Trojan | TCP + TLS | Different protocol; separate endpoint |
| Poland LTE #4 | VLESS | TCP + REALITY + Vision | Separate endpoint; includes `finalmask.tcp` TLS ClientHello fragmentation |

### Engine compatibility and selection

- The engine must support VLESS, REALITY, Vision, Trojan/TLS, and the exact Xray `finalmask.tcp` fragmentation extension used by three exports.
- The six exports are not six proven failover nodes. The Japan export contains an internal duplicate; the remaining node identities must be validated for reachability and distinctness.
- Do not select a primary based on country labels. Measure connect success, handshake success, and latency from the target Russian mobile network. A server that responds to TCP but fails REALITY/TLS authentication is not healthy.
- Preserve per-profile routing only after normalizing it into an app-owned policy. The original SOCKS/HTTP inbounds are not used by Android's TUN service. QUIC/BitTorrent blocking and domain exceptions require deliberate policy decisions and Android-specific tests.
- Keep push delivery independent of the VPN tunnel. Android allows one active VPN per user/profile; when a third-party VPN is active, Snichat must reuse the system route and must not replace it.

### AndroidLibXrayLite audit update

The inspected wrapper source is pinned for evaluation at commit `2588aa7d8eb8879a05ba98f263d13faf4facdaf1`. Its README requires JDK, Android SDK/NDK, Go and gomobile, and documents producing an Android AAR with Android API 24. Its repository LICENSE is LGPL-3.0, not a blanket MPL-2.0 license. The wrapper exposes a `CoreController` with `StartLoop(configContent, tunFd)`, `StopLoop()`, lifecycle callbacks, and Android process-UID lookup registration. This confirms a possible TUN integration path, but it is not yet a drop-in Android dependency.

Before bundling:
- pin and audit the wrapper commit and complete Go module graph;
- verify all transitive licenses, including the pinned Xray-core revision, and ship required notices/source access;
- inspect the exact generated gomobile Java API and build the AAR in CI;
- confirm the pinned Xray parser accepts the three supplied `finalmask` configurations (do not remove the extension silently); the pinned Xray-core source contains `FragmentMask` fields `lengths` and `delays`, and maps `packets: tlshello` to the first TLS ClientHello packet;
- implement and test Android TUN descriptor ownership, upstream socket protection, app-only routing, DNS, UDP, foreground service lifecycle, and coexistence with another VPN.

### Current implementation status

The pinned Android Xray wrapper has now been built successfully in GitHub Actions. The resulting `libv2ray.aar` is about 60 MB and contains native libraries for arm64-v8a, armeabi-v7a, x86, and x86_64, plus GeoIP/GeoSite assets. The generated Java API was inspected with `javap`; it exposes `Libv2ray.initCoreEnv`, `Libv2ray.newCoreController`, `CoreController.startLoop(config, tunFd)`, `stopLoop()`, and `registerProcessFinder()`.

Native Android groundwork has been added on this branch:
- `SnichatVpnService` is registered as an Android `VpnService` with a foreground notification.
- It creates an Android TUN interface with an allowlist for only `com.messenger.cosmic`.
- It converts AVS desktop exports by replacing their local SOCKS/HTTP inbounds with one Android TUN inbound, rewrites routing rules that referenced the removed inbound tags, injects the physical network interface as `autoOutboundsInterface` and into each outbound's `sockopt.interface`, and passes the Android TUN file descriptor to Xray.
- It refuses to start if another VPN is already active.
- `SnichatVpnLauncher` provides native-only consent and start/stop entry points. Profile JSON is deliberately not exposed through the WebView JavaScript bridge.
- The app minimum SDK has been raised from 23 to 24 to match the AAR.

The APK workflow builds the pinned AAR and links it before compiling the app. The native VPN menu is wired in `MainActivity`: it imports nine JSON exports, lists locally stored profiles, requests Android VPN consent, and starts/stops the selected profile. The flow is native rather than exposed through the WebView JavaScript bridge. A successful build is not proof of a working tunnel. No remote profile bootstrap/refresh or automatic failover controller exists, and real-device connectivity has not been validated. Production remains unchanged.

### Remaining blockers before activation

1. A protected AVS profile delivery/bootstrap mechanism must be implemented. The current backend has not been proven reachable from the target Russian mobile network without VPN. No subscription URL or profile credential may be embedded in the APK.
2. Confirm permission from AVS to distribute/use the supplied credentials for Snichat users. The user-provided credentials must be treated as exposed and rotated before production use.
3. Test the already-wired native Android consent/start flow with locally imported profiles. Validate AVS profile conversion, TUN startup, app-only routing, DNS, IPv4/IPv6, UDP, network changes, and stop/restart on a real device.
4. Add independent node health checks and failover only after real connection/handshake measurements from the target mobile network. Do not count the duplicate Japan main/backup as two nodes.
5. Audit and ship required notices/source access for the wrapper's LGPL-3.0 license and the pinned Xray-core MPL-2.0 license, including transitive Go module licenses.

Do not distribute this branch as a production APK or merge it into `main` until these gates pass.


### Reproducible engine build checkpoint

Added `.github/workflows/build-xray-android-aar.yml`. It checks out the wrapper at the pinned commit, installs the Go version and gomobile revision declared by its module, builds the Android AAR for API 24+, and uploads the AAR as a short-lived CI artifact. This is an engine-build checkpoint only: the AAR is not yet linked into Snichat and does not create a working tunnel.


### AVS desktop-export conversion checkpoint

The Android service now transforms the supplied desktop-style profile shape at runtime: it replaces SOCKS/HTTP inbounds with a single `protocol: tun` inbound, and rewrites routing-rule inbound tags that pointed at the removed listeners. It keeps the existing outbounds, DNS, routing policy, VLESS/REALITY/Vision, Trojan/TLS, and `finalmask` fields intact. This removes the earlier hard requirement that an AVS export already contain a TUN inbound. The conversion is code-complete but not yet runtime-validated against every supplied export; a successful Gradle build and a real-device handshake test remain mandatory.


## Six-profile AVS catalog implementation

- Added `SnichatAvsProfileCatalog` with the six documented export identities: Germany LTE #2 (VLESS), Japan (VLESS), Germany LTE #1 (VLESS), USA LTE #2 (VLESS), Germany TLS (Trojan), and Poland LTE #4 (VLESS).
- Added strict per-profile protocol validation and complete-set validation. The importer rejects missing, extra, unknown, oversized, malformed, or protocol-mismatched profiles before saving any of the set.
- Added `SnichatVpnProfileStore.saveCompleteAvsSet`: it stores all six using the existing Android Keystore AES-256-GCM vault and attempts rollback if a write fails.
- The catalog contains labels and protocol expectations only. It deliberately contains no subscription URL, server addresses, UUIDs, passwords, REALITY keys, short IDs, or other credentials.
- The six raw export payloads are not present in the repository or currently accessible file attachments. Therefore the six-profile import path is implemented, but the actual six credentials have not yet been loaded into the vault and no VPN connection/failover is claimed.
- Japan main/backup remains one endpoint identity; it is not counted as two independent servers.

## Superseding catalog — nine requested AVS profile identities (2026-12-20)

The earlier six-profile catalog above is obsolete. The current Java catalog reflects nine profile identities requested for the Snichat VPN menu. Important: the accessible conversation archive does not currently contain all nine complete raw JSON payloads. Eight complete profile JSON payloads are now confirmed from the user's supplied messages: Netherlands, Japan, Germany LTE #2, Germany LTE #4, Poland LTE #3, USA LTE #1, Germany TLS, Germany WS, and Germany XHTTP. All nine catalog profile JSON payloads have now been supplied in the conversation. The nine catalog labels are an import target, not proof that all nine credentials have been stored or tested. Credentials and endpoints remain excluded from Git:

| ID | Display label | Protocol | Transport/security |
|---|---|---|---|
| nl_star | Netherlands ⭐ | VLESS | TCP + REALITY + Vision |
| japan | Japan ⭐ | VLESS | TCP + REALITY + Vision; main/backup share one endpoint, with a separate backup outbound |
| de_lte_2 | Germany LTE #2 | VLESS | TCP + REALITY + Vision + TLS ClientHello fragmentation |
| de_lte_4 | Germany LTE #4 | VLESS | TCP + REALITY + Vision + TLS ClientHello fragmentation |
| pl_lte_3 | Poland LTE #3 | VLESS | TCP + REALITY + Vision |
| us_lte_1 | USA LTE #1 | VLESS | TCP + REALITY + Vision + TLS ClientHello fragmentation |
| de_tls_tcp | Germany TLS | Trojan | TCP + TLS |
| de_ws | Germany WS | Trojan | WebSocket + TLS |
| de_xhttp | Germany XHTTP | VLESS | XHTTP + REALITY |

The Java catalog and atomic encrypted batch-import validation expect exactly these nine profile identities. The encrypted store limit remains 12. No raw JSON values are copied into source control, APK resources, CI logs, or this document. The importer can accept the complete set from the device, but the missing source JSON must be recovered before all nine can be imported and tested. A chat transcript is not a secure runtime configuration-delivery mechanism.

### Compatibility checks still required

- Verify the pinned Xray-core revision accepts every supplied transport and extension, especially XHTTP, Trojan over WebSocket/TLS, finalmask fragmentation, balancer/observatory fields, and the custom TLS fingerprint/cipher settings.
- Verify that the TUN converter preserves all outbound and routing semantics. Desktop SOCKS/HTTP inbounds are replaced with Android TUN; that conversion alone does not prove runtime compatibility.
- The nine profiles are nine exports, not necessarily nine independent reachable nodes. Probe each endpoint with a real protocol handshake from the target mobile network before assigning primary/backup priorities. Japan's main and backup entries must not be double-counted as independent servers.
- Native in-app activation is implemented; automatic failover, protected remote profile bootstrap/refresh, and real-device connectivity are not yet validated. Keep production unchanged.
- Treat all pasted credentials as exposed because they were shared in chat; rotate them with the provider before any public release. Confirm provider authorization before distributing the service to Snichat users.

## Pinned Xray TUN source audit (2026-12-20)

The pinned wrapper commit `2588aa7d8eb8879a05ba98f263d13faf4facdaf1` declares Xray-core dependency `v1.260327.1-0.20261109052709-676eaf66f8f0`. The exact pinned Xray-core source contains `proxy/tun` and its README explicitly documents Android support through the externally supplied TUN file descriptor (`xray.tun.fd` / `XRAY_TUN_FD`). The wrapper's `CoreController.startLoop(configContent, tunFd)` supplies that descriptor through the environment before starting the core.

The pinned TUN documentation also explicitly states that Android/Linux bind Xray's outbound sockets to the selected physical interface using `SO_BINDTODEVICE`; `autoOutboundsInterface` requires the physical interface name on Android. This matches the service's current approach of passing the Android TUN FD and setting the physical interface for outbound sockets. Therefore the TUN inbound protocol and the no-feedback-loop mechanism are supported by the pinned core source; a separate `VpnService.protect(fd)` hook is not required for this documented Xray path.

This source audit verifies API/configuration support only. It does not prove that the generated runtime JSON parses successfully, that every AVS transport/extension is supported by this exact core revision, or that a real server handshake and internet traffic work on a device. Those remain runtime/device release gates.


### Pinned-core finalmask fragment compatibility

The exact pinned Xray-core commit (`676eaf66f8f0`) includes `infra/conf/transport_finalmask.go`. Its `FragmentMask` JSON structure explicitly accepts `lengths` and `delays` arrays, each containing integer ranges with `from`/`to` members, and its parser maps these to the fragment transport configuration. The same source registers the `fragment` mask type under TCP finalmask. This confirms the field names used by the supplied TLS ClientHello fragmentation profiles are recognized by the pinned core. It is not a live handshake test; invalid range values or other profile fields can still make a particular configuration fail.


## Latest Android build verification (2026-12-20)

- Commit: `12f8f9bac2d922d8297093f0fb82ba441acbf62c`.
- GitHub Actions run: [50675436851](https://github.com/cheklist95-beep/messenger/actions/runs/50675436851) — **success**.
- Verified steps: pinned Xray Android AAR build/link, Gradle debug APK build, APK artifact upload.
- Artifact: `messenger-android-debug` (about 62 MB; temporary GitHub Actions artifact).
- Release signing was skipped because signing secrets are not configured. This is a debug APK build, not a signed production release and not evidence of live VPN connectivity.
- The build includes saved-profile auto-connect on app launch. It will not request first-time VPN consent unexpectedly and will not replace another active VPN.


## Automatic connectivity checks and fallback selection (2026-12-20)

Implemented in `SnichatVpnService` on the development branch:
- After Xray starts, Snichat periodically checks HTTPS reachability from the Snichat process. Because the Snichat package is the VPN allowlisted app, these requests test traffic through the app-scoped TUN rather than merely testing whether the Xray core started.
- The monitor tries two independent HTTPS probe endpoints. One successful 2xx response marks the current route reachable; three consecutive failed rounds trigger fallback evaluation.
- Fallback candidates are taken only from AVS profiles already imported into the encrypted local vault. The current profile is skipped, and candidates whose endpoint set is identical to or wholly contained in the current endpoint set are skipped to avoid switching to a duplicate export such as a Japan main/backup pair.
- The selected profile ID is updated locally and the next profile is started through the same native VPN service. No profile JSON or credentials are written to preferences or logs.
- If no distinct imported candidate exists, Snichat keeps the current tunnel and continues health monitoring. A 90-second cooldown limits repeated failover attempts.
- The import validator now checks the expected protocol + transport + security family for each catalog entry (VLESS/TCP/REALITY, Trojan/TCP/TLS, Trojan/WS/TLS, VLESS/XHTTP/REALITY), rather than checking protocol alone.

Limitations and test requirements:
- This is reachability-based fallback, not a latency/ranking system and not a per-server preflight test. A candidate is tested after it becomes active; if it fails, the monitor can move on to another imported distinct candidate.
- The implementation cannot test profiles that have not actually been imported. The nine catalog labels are not nine received credentials. The complete raw source JSON for all nine profiles is still not available in the repository/archive; nine profiles have been supplied in the current conversation and must be imported locally on the device.
- HTTPS probe availability can vary by network policy. A failure means both configured probe URLs failed through the tunnel; it does not identify whether the proxy server, DNS, route, or probe host caused the failure.
- Device testing remains mandatory for all nine actual profiles, UDP, DNS, Wi-Fi/mobile handover, and external-VPN conflict. No live server handshake or successful failover is claimed until these tests are performed on Android.


## Newly supplied AVS profile — Germany WS (2026-12-20)

A complete user-supplied JSON for catalog identity `de_ws` was inspected. Its non-secret compatibility shape is Trojan over WebSocket with TLS, matching the catalog's expected `trojan/ws/tls` tuple. The native manual importer already identifies the `remarks` label, validates this tuple, and stores the JSON in the Android Keystore AES-256-GCM encrypted profile vault. No credentials, endpoint addresses, passwords, or full JSON are copied into source control. This is a format/catalog validation only; the profile must be imported on-device and tested with a real server handshake before it can be called working.


## Newly supplied AVS profile — Germany TLS (2026-12-20)

A complete user-supplied JSON for catalog identity `de_tls_tcp` was inspected. Its non-secret compatibility shape is Trojan over TCP with TLS, matching the catalog's expected `trojan/tcp/tls` tuple. The native manual importer already identifies the `remarks` label, validates this tuple, and stores the JSON in the Android Keystore AES-256-GCM encrypted profile vault. No credentials, endpoint addresses, passwords, or full JSON are copied into source control. This is a format/catalog validation only; the profile must be imported on-device and tested with a real server handshake before it can be called working.


## Newly supplied AVS profile — USA LTE #1 (2026-12-20)

A complete user-supplied JSON for catalog identity `us_lte_1` was inspected. Its non-secret compatibility shape is VLESS over TCP with REALITY, Vision flow, and TCP fragment finalmask, matching the catalog's expected `vless/tcp/reality` tuple. The pinned core source audit previously confirmed support for the TCP fragment mask structure. The native manual importer can identify the remarks label, validate the tuple, and store the JSON in the Android Keystore AES-256-GCM encrypted profile vault. No credentials, endpoint addresses, UUIDs, public keys, short IDs, or full JSON are copied into source control. This is format/catalog validation only; the profile must be imported on-device and tested with a real server handshake before it can be called working.


## Newly supplied AVS profile — USA LTE #1 (2026-12-20)

A complete user-supplied JSON for catalog identity `us_lte_1` was inspected. Its non-secret compatibility shape is VLESS over TCP with REALITY, Vision flow, and TCP TLS ClientHello fragmentation. It matches the catalog's expected `vless/tcp/reality` family. The pinned core source audit previously confirmed support for the TCP fragment mask structure; actual handshake and traffic remain untested. The native importer can identify the supplied `remarks` label, validate the transport/security tuple, and save the profile in the Android Keystore AES-256-GCM vault after on-device import. No credentials, endpoint addresses, public keys, short IDs, or full JSON are copied into source control.


## Newly supplied AVS profile — USA LTE #1 (2026-12-20)

A complete user-supplied JSON for catalog identity `us_lte_1` was inspected. Its non-secret compatibility shape is VLESS over TCP with REALITY and the Vision flow, plus a TCP TLS ClientHello fragmentation finalmask. The catalog expects `vless/tcp/reality`; the pinned Xray source audit previously confirmed support for the TCP fragment mask structure. No credentials, endpoint addresses, public keys, short IDs, or full JSON are copied into source control. The profile format matches the catalog, but it must be imported on-device and tested with a real server handshake before it can be called working.


## Newly supplied AVS profile — Poland LTE #3 (2026-12-20)

A complete user-supplied JSON for catalog identity `pl_lte_3` was inspected. Its non-secret compatibility shape is VLESS over TCP with REALITY and the Vision flow, matching the catalog's expected `vless/tcp/reality` tuple. This profile does not include a TCP fragmentation finalmask. No credentials, endpoint addresses, public keys, short IDs, or full JSON are copied into source control. The profile format matches the catalog, but it must be imported on-device and tested with a real server handshake before it can be called working.


## Newly supplied AVS profile — Germany LTE #4 (2026-12-20)

A complete user-supplied JSON for catalog identity `de_lte_4` was inspected. Its non-secret compatibility shape is VLESS over TCP with REALITY and the Vision flow, plus a TCP TLS ClientHello fragmentation finalmask. The catalog expects `vless/tcp/reality`; the pinned Xray source audit previously confirmed support for the TCP fragment mask structure. No credentials, endpoint addresses, public keys, short IDs, or full JSON are copied into source control. The profile format matches the catalog, but it must be imported on-device and tested with a real server handshake before it can be called working.


## Newly supplied AVS profile — Japan (2026-12-20)

A complete user-supplied JSON matching catalog identity `japan` was inspected. Compatibility shape: VLESS over TCP with REALITY and Vision flow. The configuration contains a `main` and `backup` outbound plus a `failover` balancer and burst observatory. The main and backup entries use the same server endpoint and credentials, so they do not provide independent server redundancy; the backup additionally carries a TCP TLS ClientHello fragmentation finalmask. The JSON is structurally recognizable as the Japan catalog profile, but balancer/observatory behavior and real connectivity have not been device-tested. No credentials or endpoint values are copied into source control.


## Newly supplied AVS profile — Netherlands (2026-12-20)

A complete user-supplied JSON matching catalog identity `nl_star` was inspected. Compatibility shape: VLESS over TCP with REALITY and Vision flow. It defines `main`, `reserve`, and `backup` outbounds, a `failover` balancer, and a burst observatory. Main and reserve share the same endpoint and credentials, so reserve is not an independent server; backup uses a distinct endpoint and credentials. Reserve includes the TCP TLS ClientHello fragmentation finalmask. The JSON is structurally compatible with the catalog's VLESS/TCP/REALITY expectation, but the balancer/fallback/observatory configuration has not been validated in a live Android tunnel. No credentials, endpoint values, public keys, short IDs, or full JSON are copied into source control.

All nine expected profile payloads have now been received in the conversation. They are not automatically installed on the user's device: each must be imported through Snichat's secure local import flow, where the profile JSON is encrypted using Android Keystore-backed storage. Actual server handshakes, profile switching, and fallback behavior remain unverified until device testing.
