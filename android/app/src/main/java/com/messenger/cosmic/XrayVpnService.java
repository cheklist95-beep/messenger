package com.messenger.cosmic;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Intent;
import android.net.VpnService;
import android.os.Build;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import android.widget.Toast;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import libXray.DialerController;
import libXray.LibXray;

public class XrayVpnService extends VpnService {
    private static final String TAG = "SnichatXrayVPN";
    public static final String ACTION_START = "com.messenger.cosmic.vpn.START";
    public static final String ACTION_STOP = "com.messenger.cosmic.vpn.STOP";
    public static final String ACTION_CONNECTED = "com.messenger.cosmic.vpn.CONNECTED";
    public static final String ACTION_FAILED = "com.messenger.cosmic.vpn.FAILED";
    private static final String CHANNEL_ID = "snichat_vpn";
    private static final int NOTIFICATION_ID = 8701;

    private ParcelFileDescriptor tunInterface;
    private DialerController dialerController;
    private volatile boolean coreStarted;
    private volatile boolean coreStarting;
    private boolean dnsConfigured;

    public static boolean isProfileConfigured(android.content.Context context) {
        try {
            JSONObject profile = readProfile(context);
            JSONArray outbounds = profile.optJSONArray("outbounds");
            if (outbounds == null || outbounds.length() == 0) return false;
            for (int i = 0; i < outbounds.length(); i++) {
                JSONObject outbound = outbounds.optJSONObject(i);
                if (outbound == null || !"vless".equalsIgnoreCase(outbound.optString("protocol"))) continue;
                JSONObject settings = outbound.optJSONObject("settings");
                if (settings == null) continue;
                // Current Xray VLESS schema uses flat settings; retain legacy support for older profiles.
                if (!settings.optString("address", "").isEmpty()
                        && settings.optInt("port", 0) > 0
                        && !settings.optString("id", "").isEmpty()) return true;
                JSONArray servers = settings.optJSONArray("vnext");
                if (servers != null && servers.length() > 0) return true;
            }
        } catch (Exception error) {
            Log.e(TAG, "VPN profile validation failed", error);
        }
        return false;
    }

    private static JSONObject readProfile(android.content.Context context) throws Exception {
        try (InputStream input = context.getAssets().open("vpn_profile.json");
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            return new JSONObject(output.toString("UTF-8"));
        }
    }

    private File provisionXrayAssets() throws Exception {
        File directory = new File(getFilesDir(), "xray");
        if (!directory.exists() && !directory.mkdirs()) {
            throw new IllegalStateException("Не удалось создать каталог ресурсов Xray");
        }
        copyAsset("xray/geoip.dat", new File(directory, "geoip.dat"));
        copyAsset("xray/geosite.dat", new File(directory, "geosite.dat"));
        File geoip = new File(directory, "geoip.dat");
        File geosite = new File(directory, "geosite.dat");
        if (!geoip.isFile() || geoip.length() == 0 || !geosite.isFile() || geosite.length() == 0) {
            throw new IllegalStateException("Файлы геоданных Xray отсутствуют или пусты");
        }
        return directory;
    }

    private void copyAsset(String assetName, File destination) throws Exception {
        if (destination.isFile() && destination.length() > 0) return;
        try (InputStream input = getAssets().open(assetName);
             FileOutputStream output = new FileOutputStream(destination)) {
            byte[] buffer = new byte[16384];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            output.getFD().sync();
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopVpn();
            stopSelf();
            return START_NOT_STICKY;
        }
        startForeground(NOTIFICATION_ID, buildNotification("Подключаем защищённое соединение"));
        if (coreStarted) broadcastState(ACTION_CONNECTED, "VPN Snichat подключён");
        else if (!coreStarting) {
            coreStarting = true;
            new Thread(this::startVpn, "snichat-xray-start").start();
        }
        return START_STICKY;
    }

    private void startVpn() {
        try {
            if (!isProfileConfigured(this)) {
                notifyFailure("VPN-профиль не настроен");
                stopSelf();
                return;
            }

            File assetDirectory = provisionXrayAssets();

            Builder builder = new Builder()
                    .setSession("Snichat VPN")
                    .setMtu(1500)
                    .addAddress("10.77.0.1", 32)
                    .addDnsServer("1.1.1.1")
                    .addDnsServer("8.8.8.8")
                    .addRoute("0.0.0.0", 0);
            builder.addAllowedApplication(getPackageName());

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                builder.addAddress("fd77:77::1", 128);
                builder.addDnsServer("2001:4860:4860::8888");
                builder.addRoute("::", 0);
            }

            tunInterface = builder.establish();
            if (tunInterface == null) throw new IllegalStateException("Android не создал VPN-интерфейс");

            dialerController = new DialerController() {
                @Override
                public boolean protectFd(long fd) {
                    return XrayVpnService.this.protect((int) fd);
                }
            };

            LibXray.registerDialerController(dialerController);
            LibXray.setDNS(dialerController, "1.1.1.1:53");
            Log.i(TAG, "VPN DNS resolver configured: 1.1.1.1:53");
            dnsConfigured = true;

            JSONObject profile = readProfile(this);
            JSONArray inbounds = profile.optJSONArray("inbounds");
            if (inbounds == null) inbounds = new JSONArray();
            JSONObject tun = new JSONObject();
            tun.put("tag", "snichat-tun");
            tun.put("port", 0);
            tun.put("protocol", "tun");
            JSONObject tunSettings = new JSONObject();
            tunSettings.put("name", "snichat0");
            tunSettings.put("mtu", 1500);
            tun.put("settings", tunSettings);
            inbounds.put(tun);
            profile.put("inbounds", inbounds);

            JSONObject env = profile.optJSONObject("env");
            if (env == null) env = new JSONObject();
            env.put("xray.tun.fd", String.valueOf(tunInterface.getFd()));
            env.put("xray.location.asset", assetDirectory.getAbsolutePath());
            profile.put("env", env);

            JSONObject payload = new JSONObject();
            payload.put("xrayJson", profile.toString());
            JSONObject request = new JSONObject();
            request.put("apiVersion", 3);
            request.put("method", "runXray");
            request.put("payload", payload);

            String responseText = LibXray.invoke(request.toString());
            JSONObject response = new JSONObject(responseText);
            if (!response.optBoolean("success", false)) {
                throw new IllegalStateException(response.optString("error", "Xray не запустился"));
            }
            coreStarted = true;
            Log.i(TAG, "Xray core started; checking DNS and HTTPS through the app VPN");
            String connectivity = verifyTunnelConnectivity();
            Log.i(TAG, "VPN connectivity check passed: " + connectivity);

            updateNotification("VPN Snichat подключён — " + connectivity);
            broadcastState(ACTION_CONNECTED, "VPN Snichat подключён. " + connectivity);
        } catch (Exception error) {
            Log.e(TAG, "Xray VPN startup failed", error);
            stopCore();
            closeTun();
            String detail = error.getMessage();
            if (detail == null || detail.trim().isEmpty()) detail = error.getClass().getName();
            notifyFailure("VPN не запущен: " + detail);
            stopSelf();
        } finally {
            coreStarting = false;
        }
    }

    // Verify real app traffic through the established app-scoped VPN before reporting CONNECTED.
    private String verifyTunnelConnectivity() throws Exception {
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            Future<String> probe = executor.submit(() -> {
                String host = "messenger-ovzp.onrender.com";
                InetAddress[] addresses = InetAddress.getAllByName(host);
                if (addresses == null || addresses.length == 0) {
                    throw new IOException("DNS не вернул IP-адрес для " + host);
                }
                HttpsURLConnection connection = null;
                try {
                    connection = (HttpsURLConnection) new URL("https://" + host + "/").openConnection();
                    connection.setRequestMethod("HEAD");
                    connection.setConnectTimeout(8000);
                    connection.setReadTimeout(8000);
                    connection.setInstanceFollowRedirects(true);
                    connection.connect();
                    int status = connection.getResponseCode();
                    if (status <= 0) throw new IOException("HTTPS не вернул HTTP-статус");
                    return "DNS OK: " + addresses[0].getHostAddress() + "; HTTPS HTTP " + status;
                } finally {
                    if (connection != null) connection.disconnect();
                }
            });
            return probe.get(18, TimeUnit.SECONDS);
        } catch (TimeoutException timeout) {
            throw new IOException("Проверка DNS/HTTPS через VPN превысила 18 секунд", timeout);
        } finally {
            executor.shutdownNow();
        }
    }

    private void stopCore() {
        try {
            if (coreStarted) {
                JSONObject request = new JSONObject();
                request.put("apiVersion", 3);
                request.put("method", "stopXray");
                request.put("payload", new JSONObject());
                LibXray.invoke(request.toString());
            }
        } catch (Exception ignored) {
        } finally {
            coreStarted = false;
            if (dnsConfigured) {
                try {
                    LibXray.resetDNS();
                } catch (Exception ignored) {
                }
                dnsConfigured = false;
            }
        }
    }

    private void closeTun() {
        if (tunInterface != null) {
            try {
                tunInterface.close();
            } catch (Exception ignored) {
            }
            tunInterface = null;
        }
    }

    private void stopVpn() {
        stopCore();
        closeTun();
        stopForeground(true);
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null && manager.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID, "VPN Snichat", NotificationManager.IMPORTANCE_LOW);
                channel.setDescription("Состояние защищённого соединения Snichat");
                manager.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification(String text) {
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        return builder.setSmallIcon(R.drawable.ic_launcher)
                .setContentTitle("Snichat VPN")
                .setContentText(text)
                .setOngoing(true)
                .build();
    }

    private void updateNotification(String text) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) manager.notify(NOTIFICATION_ID, buildNotification(text));
    }

    private void notifyFailure(String text) {
        String message = text == null ? "Не удалось подключить VPN" : text;
        updateNotification(message);
        broadcastState(ACTION_FAILED, message);
        android.os.Handler handler = new android.os.Handler(getMainLooper());
        handler.post(() -> Toast.makeText(this, message,
                Toast.LENGTH_LONG).show());
    }

    private void broadcastState(String action, String message) {
        Intent event = new Intent(action);
        event.setPackage(getPackageName());
        event.putExtra("message", message);
        sendBroadcast(event);
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // Stop the app-scoped tunnel when the user removes Snichat from Recents.
        stopVpn();
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onRevoke() {
        stopVpn();
        stopSelf();
        super.onRevoke();
    }

    @Override
    public void onDestroy() {
        stopVpn();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return super.onBind(intent);
    }
}
