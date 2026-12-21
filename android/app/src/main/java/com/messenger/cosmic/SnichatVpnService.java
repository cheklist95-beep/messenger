package com.messenger.cosmic;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.LinkProperties;
import android.net.VpnService;
import android.os.Build;
import android.os.IBinder;
import android.system.OsConstants;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.Socket;
import java.util.HashSet;
import java.util.Set;

import libv2ray.CoreCallbackHandler;
import libv2ray.CoreController;
import libv2ray.Libv2ray;
import libv2ray.ProcessFinder;

/**
 * App-scoped Xray VPN transport.
 *
 * This service intentionally has no public JavaScript entry point. A trusted native
 * profile provider must supply a validated Xray configuration after Android consent.
 */
public final class SnichatVpnService extends VpnService {
    public static final String ACTION_START = "com.messenger.cosmic.vpn.START";
    public static final String ACTION_STOP = "com.messenger.cosmic.vpn.STOP";
    public static final String EXTRA_CONFIG_JSON = "config_json";

    private static final String TAG = "SnichatVpn";
    private static final String CHANNEL_ID = "snichat_vpn";
    private static final int NOTIFICATION_ID = 7401;

    private final Object lifecycleLock = new Object();
    private CoreController controller;
    private android.os.ParcelFileDescriptor tunInterface;
    private volatile boolean stopping;
    private volatile long tunnelGeneration;
    private volatile long lastFailoverAttemptAt;
    private static volatile boolean tunnelRunning;
    private static volatile boolean tunnelHealthy;

    public static boolean isTunnelRunning() { return tunnelRunning; }
    public static boolean isTunnelHealthy() { return tunnelRunning && tunnelHealthy; }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            stopTunnel();
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        if (!ACTION_START.equals(intent.getAction())) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        String configJson = intent.getStringExtra(EXTRA_CONFIG_JSON);
        if (configJson == null || configJson.trim().isEmpty()) {
            Log.e(TAG, "Refusing to start: no protected Xray profile was supplied");
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        startForeground(NOTIFICATION_ID, buildNotification("Подготовка защищённого соединения"));
        new Thread(() -> startTunnel(configJson, startId), "snichat-vpn-start").start();
        return START_NOT_STICKY;
    }

    private void startTunnel(String sourceConfig, int startId) {
        synchronized (lifecycleLock) {
            if (controller != null) return;
            stopping = false;
            tunnelHealthy = false;
            try {
                ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
                Network active = cm == null ? null : cm.getActiveNetwork();
                NetworkCapabilities caps = cm == null || active == null ? null : cm.getNetworkCapabilities(active);
                if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    throw new IllegalStateException("Другой VPN уже активен; Snichat не будет его заменять");
                }

                // Xray's Android TUN implementation cannot resolve "auto" itself:
                // it requires a concrete physical interface name (for example wlan0).
                // Capture the active non-VPN network before establishing our TUN.
                Network physicalNetwork = findPhysicalNetwork(cm);
                LinkProperties physicalLinks = physicalNetwork == null ? null : cm.getLinkProperties(physicalNetwork);
                String physicalInterface = physicalLinks == null ? null : physicalLinks.getInterfaceName();
                if (physicalInterface == null || physicalInterface.trim().isEmpty()) {
                    throw new IllegalStateException("Не удалось определить физический интерфейс Wi-Fi или мобильной сети");
                }
                String config = prepareTunConfig(sourceConfig, physicalInterface);
                Builder builder = new Builder()
                        .setSession("Snichat")
                        .setMtu(1500)
                        .addAddress("10.77.0.1", 30)
                        .addRoute("0.0.0.0", 0)
                        .addDnsServer("1.1.1.1")
                        .addAllowedApplication(getPackageName());

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    builder.addAddress("fd77:77::1", 126);
                    builder.addRoute("::", 0);
                }

                Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
                if (launch != null) {
                    PendingIntent pending = PendingIntent.getActivity(
                            this, 7402, launch,
                            PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));
                    builder.setConfigureIntent(pending);
                }

                tunInterface = builder.establish();
                if (tunInterface == null) {
                    throw new IllegalStateException("Android не выдал TUN-интерфейс");
                }
                // Tell Android which physical network carries this VPN's upstream traffic.
                setUnderlyingNetworks(new Network[]{physicalNetwork});

                Libv2ray.initCoreEnv(getFilesDir().getAbsolutePath(), "");
                CoreCallbackHandler callback = new CoreCallbackHandler() {
                    @Override public long startup() {
                        tunnelRunning = true;
                        tunnelHealthy = false;
                        updateNotification("Туннель запущен; проверяется доступ к интернету");
                        return 0;
                    }
                    @Override public long shutdown() {
                        tunnelRunning = false;
                        updateNotification("Защищённое соединение остановлено");
                        return 0;
                    }
                    @Override public long onEmitStatus(long level, String message) {
                        Log.i(TAG, "Xray status update level=" + level);
                        return 0;
                    }
                };

                controller = Libv2ray.newCoreController(callback);
                controller.registerProcessFinder(new AndroidProcessFinder(cm));
                controller.startLoop(config, tunInterface.getFd());
                // Mark the tunnel active only from Xray's startup callback; returning
                // from startLoop alone does not prove that the engine is ready.
                updateNotification("Проверка защищённого соединения Snichat");
                long generation = ++tunnelGeneration;
                startHealthMonitor(generation);
            } catch (Exception e) {
                Log.e(TAG, "VPN startup failed: " + e.getClass().getSimpleName());
                stopTunnelLocked();
                updateNotification("Не удалось запустить защищённое соединение");
                stopSelf(startId);
            }
        }
    }

    private Network findPhysicalNetwork(ConnectivityManager cm) {
        Network active = cm.getActiveNetwork();
        if (active != null) {
            NetworkCapabilities caps = cm.getNetworkCapabilities(active);
            if (isPhysicalInternetNetwork(caps)) return active;
        }

        Network fallback = null;
        for (Network network : cm.getAllNetworks()) {
            NetworkCapabilities caps = cm.getNetworkCapabilities(network);
            if (!isPhysicalInternetNetwork(caps)) continue;
            if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) return network;
            if (fallback == null) fallback = network;
        }
        return fallback;
    }

    private boolean isPhysicalInternetNetwork(NetworkCapabilities caps) {
        return caps != null
                && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
    }

    private String prepareTunConfig(String source, String physicalInterface) throws Exception {
        JSONObject root = new JSONObject(source);

        // AVS exports are desktop profiles with local SOCKS/HTTP listeners. Android
        // must receive raw IP packets from VpnService, so replace those listeners with
        // one Xray TUN inbound instead of requiring the provider to export a TUN profile.
        JSONArray sourceInbounds = root.optJSONArray("inbounds");
        if (sourceInbounds == null || sourceInbounds.length() == 0) {
            throw new IllegalArgumentException("В профиле отсутствуют исходные inbounds");
        }
        java.util.HashSet<String> removedInboundTags = new java.util.HashSet<>();
        for (int i = 0; i < sourceInbounds.length(); i++) {
            JSONObject inbound = sourceInbounds.optJSONObject(i);
            if (inbound != null) {
                String tag = inbound.optString("tag", "");
                if (!tag.isEmpty()) removedInboundTags.add(tag);
            }
        }

        JSONArray outbounds = root.optJSONArray("outbounds");
        if (outbounds == null || outbounds.length() == 0) {
            throw new IllegalArgumentException("В профиле отсутствуют Xray outbounds");
        }

        final String tunTag = "snichat-tun";
        JSONObject tunSettings = new JSONObject();
        tunSettings.put("name", "snichat0");
        tunSettings.put("mtu", 1500);
        // Android's Xray TUN backend requires an explicit interface name.
        tunSettings.put("autoOutboundsInterface", physicalInterface);

        JSONObject tunInbound = new JSONObject();
        tunInbound.put("tag", tunTag);
        tunInbound.put("port", 0);
        tunInbound.put("protocol", "tun");
        tunInbound.put("settings", tunSettings);
        JSONObject sniffing = new JSONObject();
        sniffing.put("enabled", true);
        JSONArray destOverride = new JSONArray();
        destOverride.put("http");
        destOverride.put("tls");
        destOverride.put("quic");
        sniffing.put("destOverride", destOverride);
        tunInbound.put("sniffing", sniffing);
        JSONArray androidInbounds = new JSONArray();
        androidInbounds.put(tunInbound);
        root.put("inbounds", androidInbounds);

        // Rewrite rules that were scoped to the exported SOCKS/HTTP listeners so
        // they now apply to packets arriving through Android's TUN interface.
        JSONObject routing = root.optJSONObject("routing");
        JSONArray rules = routing == null ? null : routing.optJSONArray("rules");
        if (rules != null) {
            for (int i = 0; i < rules.length(); i++) {
                JSONObject rule = rules.optJSONObject(i);
                if (rule == null) continue;
                Object inboundTags = rule.opt("inboundTag");
                if (inboundTags instanceof JSONArray) {
                    JSONArray oldTags = (JSONArray) inboundTags;
                    JSONArray newTags = new JSONArray();
                    boolean changed = false;
                    for (int j = 0; j < oldTags.length(); j++) {
                        String tag = oldTags.optString(j, "");
                        if (removedInboundTags.contains(tag)) {
                            changed = true;
                            if (!containsJsonString(newTags, tunTag)) newTags.put(tunTag);
                        } else if (!tag.isEmpty() && !containsJsonString(newTags, tag)) {
                            newTags.put(tag);
                        }
                    }
                    if (changed) rule.put("inboundTag", newTags);
                } else if (inboundTags instanceof String
                        && removedInboundTags.contains((String) inboundTags)) {
                    rule.put("inboundTag", new JSONArray().put(tunTag));
                }
            }
        }

        // Remove interface pins inherited from desktop exports. A stale
        // sockopt.interface overrides the TUN-level automatic binding and can
        // break the tunnel after Android changes from Wi-Fi to cellular.
        for (int i = 0; i < outbounds.length(); i++) {
            JSONObject outbound = outbounds.optJSONObject(i);
            if (outbound == null) continue;
            JSONObject stream = outbound.optJSONObject("streamSettings");
            JSONObject sockopt = stream == null ? null : stream.optJSONObject("sockopt");
            if (sockopt != null) sockopt.remove("interface");
        }

        // The explicit Android interface binding above prevents Xray sockets from
        // looping back into the VPN TUN device.
        return root.toString();
    }

    /**
     * A running Xray core is not proof of internet access. This monitor sends
     * HTTPS probes from the Snichat process (which is included in our VPN allowlist).
     * Three failed rounds trigger a switch to a different imported endpoint set.
     */
    private void startHealthMonitor(long generation) {
        Thread monitor = new Thread(() -> {
            int consecutiveFailures = 0;
            long delayMs = 2000L;
            while (!stopping && generation == tunnelGeneration) {
                try { Thread.sleep(delayMs); } catch (InterruptedException e) { return; }
                if (stopping || generation != tunnelGeneration || !tunnelRunning) return;
                if (!hasPhysicalInternet()) {
                    tunnelHealthy = false;
                    delayMs = 5000L;
                    continue;
                }
                if (probeInternetThroughTunnel()) {
                    tunnelHealthy = true;
                    consecutiveFailures = 0;
                    delayMs = 25_000L;
                    updateNotification("Защищённое соединение работает");
                } else {
                    tunnelHealthy = false;
                    consecutiveFailures++;
                    delayMs = 5000L;
                    Log.w(TAG, "VPN connectivity probe failed (" + consecutiveFailures + "/3)");
                    if (consecutiveFailures >= 3) {
                        if (switchToNextHealthyCandidate(generation)) return;
                        consecutiveFailures = 0;
                    }
                    updateNotification("Проверка соединения: повторная попытка " + consecutiveFailures + "/3");
                }
            }
        }, "snichat-vpn-health");
        monitor.setDaemon(true);
        monitor.start();
    }

    private boolean hasPhysicalInternet() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        Network[] networks = cm.getAllNetworks();
        for (Network network : networks) {
            NetworkCapabilities caps = cm.getNetworkCapabilities(network);
            if (caps != null
                    && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                    && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                return true;
            }
        }
        return false;
    }

    private boolean probeInternetThroughTunnel() {
        // Only the real Snichat origin can mark the tunnel healthy. A successful
        // request to an unrelated public site must not hide a blocked messenger API.
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(BuildConfig.APP_URL).openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(10_000);
            connection.setReadTimeout(10_000);
            connection.setUseCaches(false);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Cache-Control", "no-cache");
            int code = connection.getResponseCode();
            return code >= 200 && code < 500;
        } catch (Exception e) {
            Log.d(TAG, "Snichat origin probe failed: " + e.getClass().getSimpleName());
            return false;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private boolean switchToNextHealthyCandidate(long generation) {
        String nextId = null;
        String nextLabel = null;
        synchronized (lifecycleLock) {
            if (stopping || generation != tunnelGeneration || controller == null) return true;
            long now = System.currentTimeMillis();
            if (now - lastFailoverAttemptAt < 90_000L) return false;
            lastFailoverAttemptAt = now;

            android.content.SharedPreferences prefs =
                    getSharedPreferences("snichat_vpn_settings", MODE_PRIVATE);
            String currentId = prefs.getString("last_profile_id", "");
            SnichatAvsProfileCatalog.Entry current = SnichatAvsProfileCatalog.find(currentId);
            if (current == null) return false;

            try {
                String currentJson = SnichatVpnProfileStore.load(this, current.label);
                Set<String> currentEndpoints = endpointSet(currentJson);
                java.util.List<SnichatAvsProfileCatalog.Entry> entries = SnichatAvsProfileCatalog.all();
                int start = 0;
                for (int i = 0; i < entries.size(); i++) {
                    if (entries.get(i).id.equals(currentId)) { start = i; break; }
                }
                for (int offset = 1; offset < entries.size(); offset++) {
                    SnichatAvsProfileCatalog.Entry candidate = entries.get((start + offset) % entries.size());
                    if (!SnichatVpnLauncher.hasStoredProfile(this, candidate.label)) continue;
                    String candidateJson = SnichatVpnProfileStore.load(this, candidate.label);
                    Set<String> candidateEndpoints = endpointSet(candidateJson);
                    if (candidateEndpoints.isEmpty() || candidateEndpoints.equals(currentEndpoints)
                            || currentEndpoints.containsAll(candidateEndpoints)) continue;
                    if (!hasReachableEndpoint(candidateEndpoints)) continue;
                    nextId = candidate.id;
                    nextLabel = candidate.label;
                    break;
                }
            } catch (Exception e) {
                Log.e(TAG, "Unable to evaluate imported fallback profiles: " + e.getClass().getSimpleName());
            }

            if (nextId == null) {
                updateNotification("Другой импортированный профиль не найден; проверка продолжится");
                return false;
            }

            // Persist only the non-secret profile ID. The JSON remains encrypted in Keystore storage.
            prefs.edit().putString("last_profile_id", nextId).putBoolean("auto_connect", true).apply();
            updateNotification("Связь потеряна; переключение на " + nextLabel);
            stopTunnelLocked();
        }

        try {
            SnichatVpnLauncher.startStoredProfile(this, nextLabel);
        } catch (Exception e) {
            Log.e(TAG, "Unable to start fallback profile: " + e.getClass().getSimpleName());
        }
        return true;
    }

    /** Returns endpoint host:port pairs only; never logs or persists credentials. */
    private Set<String> endpointSet(String profileJson) throws Exception {
        Set<String> endpoints = new HashSet<>();
        JSONObject root = new JSONObject(profileJson);
        JSONArray outbounds = root.optJSONArray("outbounds");
        if (outbounds == null) return endpoints;
        for (int i = 0; i < outbounds.length(); i++) {
            JSONObject outbound = outbounds.optJSONObject(i);
            if (outbound == null) continue;
            String protocol = outbound.optString("protocol", "");
            JSONObject settings = outbound.optJSONObject("settings");
            if (settings == null) continue;
            JSONArray servers = "vless".equalsIgnoreCase(protocol)
                    ? settings.optJSONArray("vnext") : settings.optJSONArray("servers");
            if (servers == null) continue;
            for (int j = 0; j < servers.length(); j++) {
                JSONObject server = servers.optJSONObject(j);
                if (server == null) continue;
                String address = server.optString("address", "").trim().toLowerCase(java.util.Locale.ROOT);
                int port = server.optInt("port", 0);
                if (!address.isEmpty() && port > 0) endpoints.add(address + ":" + port);
            }
        }
        return endpoints;
    }

    /**
     * Checks candidate TCP endpoints over the underlying physical network before
     * replacing a working tunnel. The socket is explicitly protected from this VPN.
     * This is a reachability pre-check, not a full VLESS/REALITY authentication test.
     */
    private boolean hasReachableEndpoint(Set<String> endpoints) {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        Network physical = null;
        for (Network network : cm.getAllNetworks()) {
            NetworkCapabilities caps = cm.getNetworkCapabilities(network);
            if (caps != null && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                    && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                physical = network;
                break;
            }
        }
        if (physical == null) return false;

        for (String endpoint : endpoints) {
            int separator = endpoint.lastIndexOf(':');
            if (separator <= 0 || separator == endpoint.length() - 1) continue;
            String host = endpoint.substring(0, separator);
            int port;
            try { port = Integer.parseInt(endpoint.substring(separator + 1)); }
            catch (NumberFormatException ignored) { continue; }
            if (port < 1 || port > 65535) continue;
            try {
                InetAddress[] addresses = physical.getAllByName(host);
                for (InetAddress address : addresses) {
                    try (Socket socket = new Socket()) {
                        if (!protect(socket)) continue;
                        socket.connect(new InetSocketAddress(address, port), 2500);
                        return true;
                    } catch (Exception ignored) {
                        // Try the next address or candidate endpoint.
                    }
                }
            } catch (Exception ignored) {
                // DNS failure on the physical network means this endpoint is not healthy.
            }
        }
        return false;
    }

    private boolean containsJsonString(JSONArray values, String expected) {
        for (int i = 0; i < values.length(); i++) {
            if (expected.equals(values.optString(i))) return true;
        }
        return false;
    }

    private final class AndroidProcessFinder implements ProcessFinder {
        private final ConnectivityManager connectivity;
        AndroidProcessFinder(ConnectivityManager connectivity) {
            this.connectivity = connectivity;
        }

        @Override
        public long findProcessByConnection(String network, String srcIp, long srcPort, String dstIp, long dstPort) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || connectivity == null) return -1;
            try {
                int protocol = "udp".equalsIgnoreCase(network) ? OsConstants.IPPROTO_UDP : OsConstants.IPPROTO_TCP;
                InetSocketAddress local = new InetSocketAddress(InetAddress.getByName(srcIp), (int) srcPort);
                InetSocketAddress remote = new InetSocketAddress(InetAddress.getByName(dstIp), (int) dstPort);
                return connectivity.getConnectionOwnerUid(protocol, local, remote);
            } catch (Exception e) {
                Log.w(TAG, "Unable to resolve socket owner: " + e.getClass().getSimpleName());
                return -1;
            }
        }
    }

    private void stopTunnel() {
        synchronized (lifecycleLock) {
            stopTunnelLocked();
        }
        stopForeground(true);
    }

    private void stopTunnelLocked() {
        stopping = true;
        tunnelGeneration++;
        tunnelRunning = false;
        tunnelHealthy = false;
        if (controller != null) {
            try { controller.stopLoop(); } catch (Exception e) { Log.w(TAG, "Xray stop failed: " + e.getClass().getSimpleName()); }
            controller = null;
        }
        if (tunInterface != null) {
            try { tunInterface.close(); } catch (Exception e) { Log.w(TAG, "TUN close failed: " + e.getClass().getSimpleName()); }
            tunInterface = null;
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "Защищённое соединение Snichat", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Состояние встроенного VPN Snichat");
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) manager.createNotificationChannel(channel);
        }
    }

    private Notification buildNotification(String text) {
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent pending = launch == null ? null : PendingIntent.getActivity(
                this, 7403, launch,
                PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        builder.setSmallIcon(android.R.drawable.stat_sys_warning)
                .setContentTitle("Snichat")
                .setContentText(text)
                .setOngoing(true);
        if (pending != null) builder.setContentIntent(pending);
        return builder.build();
    }

    private void updateNotification(String text) {
        if (stopping) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) manager.notify(NOTIFICATION_ID, buildNotification(text));
    }

    @Override
    public void onRevoke() {
        stopTunnel();
        stopSelf();
        super.onRevoke();
    }

    @Override
    public void onDestroy() {
        stopTunnel();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return super.onBind(intent);
    }
}
