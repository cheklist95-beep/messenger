package com.messenger.cosmic;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.VpnService;
import android.os.Build;
import android.os.IBinder;
import android.system.OsConstants;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.InetAddress;
import java.net.InetSocketAddress;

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
    private static volatile boolean tunnelRunning;

    public static boolean isTunnelRunning() { return tunnelRunning; }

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
            try {
                ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
                Network active = cm == null ? null : cm.getActiveNetwork();
                NetworkCapabilities caps = cm == null || active == null ? null : cm.getNetworkCapabilities(active);
                if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    throw new IllegalStateException("Другой VPN уже активен; Snichat не будет его заменять");
                }

                LinkProperties link = cm == null || active == null ? null : cm.getLinkProperties(active);
                String physicalInterface = link == null ? null : link.getInterfaceName();
                if (physicalInterface == null || physicalInterface.trim().isEmpty()) {
                    throw new IllegalStateException("Не удалось определить физический сетевой интерфейс");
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

                Libv2ray.initCoreEnv(getFilesDir().getAbsolutePath(), "");
                CoreCallbackHandler callback = new CoreCallbackHandler() {
                    @Override public long startup() {
                        tunnelRunning = true;
                        updateNotification("Защищённое соединение запущено");
                        return 0;
                    }
                    @Override public long shutdown() {
                        tunnelRunning = false;
                        updateNotification("Защищённое соединение остановлено");
                        return 0;
                    }
                    @Override public long onEmitStatus(long level, String message) {
                        Log.i(TAG, "Xray[" + level + "]: " + message);
                        return 0;
                    }
                };

                controller = Libv2ray.newCoreController(callback);
                controller.registerProcessFinder(new AndroidProcessFinder(cm));
                controller.startLoop(config, tunInterface.getFd());
                // Mark the tunnel active only from Xray's startup callback; returning
                // from startLoop alone does not prove that the engine is ready.
                updateNotification("Запуск защищённого соединения Snichat");
            } catch (Exception e) {
                Log.e(TAG, "VPN startup failed", e);
                stopTunnelLocked();
                updateNotification("Не удалось запустить защищённое соединение");
                stopSelf(startId);
            }
        }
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
        tunSettings.put("autoOutboundsInterface", physicalInterface);

        JSONObject tunInbound = new JSONObject();
        tunInbound.put("tag", tunTag);
        tunInbound.put("port", 0);
        tunInbound.put("protocol", "tun");
        tunInbound.put("settings", tunSettings);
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

        // Xray binds its own upstream sockets to the physical interface. This keeps
        // proxy connections outside the VPN route and prevents a tunnel feedback loop.
        for (int i = 0; i < outbounds.length(); i++) {
            JSONObject outbound = outbounds.optJSONObject(i);
            if (outbound == null) continue;
            JSONObject stream = outbound.optJSONObject("streamSettings");
            if (stream == null) {
                stream = new JSONObject();
                outbound.put("streamSettings", stream);
            }
            JSONObject sockopt = stream.optJSONObject("sockopt");
            if (sockopt == null) sockopt = new JSONObject();
            sockopt.put("interface", physicalInterface);
            stream.put("sockopt", sockopt);
        }
        return root.toString();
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
                Log.w(TAG, "Unable to resolve socket owner", e);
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
        tunnelRunning = false;
        if (controller != null) {
            try { controller.stopLoop(); } catch (Exception e) { Log.w(TAG, "Xray stop failed", e); }
            controller = null;
        }
        if (tunInterface != null) {
            try { tunInterface.close(); } catch (Exception e) { Log.w(TAG, "TUN close failed", e); }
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
