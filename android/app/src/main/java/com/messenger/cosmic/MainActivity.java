package com.messenger.cosmic;

import android.Manifest;
import android.os.Build;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.content.ContentValues;
import android.provider.MediaStore;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.Proxy;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.ServerSocket;
import java.net.InetAddress;
import java.io.ByteArrayOutputStream;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicInteger;
import android.provider.ContactsContract;
import org.json.JSONArray;
import org.json.JSONObject;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import com.google.firebase.messaging.FirebaseMessaging;
import ca.psiphon.PsiphonTunnel;
import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;
import androidx.webkit.WebViewFeature;
import android.webkit.DownloadListener;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceError;
import android.webkit.SslErrorHandler;
import android.net.http.SslError;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.URLUtil;
import android.widget.EditText;
import android.widget.Toast;

public class MainActivity extends Activity implements PsiphonTunnel.HostService {
    private static final String APP_URL = "https://messenger-ovzp.onrender.com/";
    private static final int FILE_CHOOSER_REQUEST = 701;
    private static final int MEDIA_PERMISSION_REQUEST = 702;
    private static final int CONTACTS_PERMISSION_REQUEST = 704;

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingPermission;
    private PsiphonTunnel psiphonTunnel;
    private final AtomicInteger psiphonHttpProxyPort = new AtomicInteger(0);
    private volatile boolean psiphonEnabled = false;
    private volatile boolean psiphonConnected = false;
    private volatile boolean activityDestroyed = false;
    private volatile boolean byedpiStarted = false;
    private volatile boolean byedpiEnabled = false;
    private final AtomicInteger byedpiHttpProxyPort = new AtomicInteger(0);
    private Socks5HttpProxyBridge byedpiBridge;

    static {
        System.loadLibrary("snichat_byedpi");
    }

    private static native boolean startByeDpiNative(int port);
    private static native void stopByeDpiNative();
    private final Executor mainExecutor = command -> runOnUiThread(command);

    private class NativePushBridge {
        @JavascriptInterface public void requestContacts() {
            runOnUiThread(() -> {
                if (checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED) {
                    sendContactsToWeb();
                } else {
                    requestPermissions(new String[]{Manifest.permission.READ_CONTACTS}, CONTACTS_PERMISSION_REQUEST);
                }
            });
        }
        @JavascriptInterface public String getFcmToken() {
            return getSharedPreferences("snichat_push", MODE_PRIVATE).getString("fcm_token", "");
        }
        @JavascriptInterface public void retryConnection() {
            runOnUiThread(() -> MainActivity.this.retryConnection());
        }
        @JavascriptInterface public void savePhotoToGallery(String photoUrl) {
            new Thread(() -> savePhotoToMediaStore(photoUrl, null, true), "snichat-photo-save").start();
        }
        @JavascriptInterface public void saveIncomingPhotoToGallery(String photoUrl, String photoId) {
            if (photoId == null || photoId.trim().isEmpty()) return;
            new Thread(() -> savePhotoToMediaStore(photoUrl, photoId, false), "snichat-auto-photo-save").start();
        }
    }

    private void savePhotoToMediaStore(String photoUrl, String photoId, boolean showToast) {
        Uri itemUri = null;
        String savedKey = photoId == null ? null : "saved_" + photoId;
        android.content.SharedPreferences galleryPrefs = getSharedPreferences("snichat_gallery", MODE_PRIVATE);
        if (savedKey != null) {
            if (galleryPrefs.getBoolean(savedKey, false)) return;
            long pendingAt = galleryPrefs.getLong(savedKey + "_pending_at", 0L);
            if (System.currentTimeMillis() - pendingAt < 10 * 60 * 1000L) return;
            galleryPrefs.edit().putLong(savedKey + "_pending_at", System.currentTimeMillis()).apply();
        }
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                if (savedKey != null) galleryPrefs.edit().remove(savedKey).remove(savedKey + "_pending_at").apply();
                if (showToast) showPhotoSaveResult(false, "Для сохранения в галерею требуется Android 10 или новее");
                return;
            }
            URL parsed = new URL(photoUrl);
            String host = parsed.getHost() == null ? "" : parsed.getHost().toLowerCase();
            if (!"https".equalsIgnoreCase(parsed.getProtocol()) || !host.endsWith(".supabase.co")) {
                throw new IllegalArgumentException("Недопустимый адрес фотографии");
            }
            int proxyPort = activeHttpProxyPort();
            HttpURLConnection connection;
            if (proxyPort > 0) {
                connection = (HttpURLConnection) parsed.openConnection(new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", proxyPort)));
            } else {
                connection = (HttpURLConnection) parsed.openConnection();
            }
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(30000);
            connection.setInstanceFollowRedirects(true);
            connection.connect();
            int status = connection.getResponseCode();
            if (status < 200 || status >= 300) throw new Exception("Не удалось скачать фотографию (" + status + ")");
            String mime = connection.getContentType();
            if (mime == null || !mime.toLowerCase().startsWith("image/")) mime = "image/jpeg";
            String ext = mime.toLowerCase().contains("png") ? ".png" :
                    mime.toLowerCase().contains("webp") ? ".webp" :
                    mime.toLowerCase().contains("gif") ? ".gif" : ".jpg";
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, "snichat_" + System.currentTimeMillis() + ext);
            values.put(MediaStore.Images.Media.MIME_TYPE, mime);
            values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Snichat");
            values.put(MediaStore.Images.Media.IS_PENDING, 1);
            itemUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (itemUri == null) throw new Exception("Не удалось создать файл в галерее");
            try (InputStream in = connection.getInputStream();
                 OutputStream out = getContentResolver().openOutputStream(itemUri)) {
                if (out == null) throw new Exception("Не удалось записать фотографию");
                byte[] buffer = new byte[16384];
                int n;
                while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
                out.flush();
            } finally {
                connection.disconnect();
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.Images.Media.IS_PENDING, 0);
            getContentResolver().update(itemUri, done, null, null);
            if (savedKey != null) galleryPrefs.edit().putBoolean(savedKey, true).remove(savedKey + "_pending_at").apply();
            if (showToast) showPhotoSaveResult(true, "Фото сохранено в галерею → Snichat");
        } catch (Exception e) {
            if (itemUri != null) getContentResolver().delete(itemUri, null, null);
            if (savedKey != null) galleryPrefs.edit().remove(savedKey).remove(savedKey + "_pending_at").apply();
            if (showToast) showPhotoSaveResult(false, "Не удалось сохранить фото: " + e.getMessage());
        }
    }

    private void showPhotoSaveResult(boolean success, String message) {
        runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_LONG).show());
    }


    private void downloadThroughActiveProxy(String downloadUrl, String userAgent, String cookies,
                                        String contentDisposition, String mimeType) {
        Uri destination = null;
        HttpURLConnection connection = null;
        try {
            URL parsed = new URL(downloadUrl);
            if (!"https".equalsIgnoreCase(parsed.getProtocol())) throw new IllegalArgumentException("Only HTTPS downloads are allowed");
            int port = activeHttpProxyPort();
            if (port <= 0) throw new IllegalStateException("Локальный прокси недоступен");
            connection = (HttpURLConnection) parsed.openConnection(
                    new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", port)));
            connection.setConnectTimeout(20000);
            connection.setReadTimeout(60000);
            connection.setInstanceFollowRedirects(true);
            if (cookies != null && !cookies.isEmpty()) connection.setRequestProperty("Cookie", cookies);
            if (userAgent != null && !userAgent.isEmpty()) connection.setRequestProperty("User-Agent", userAgent);
            connection.setRequestProperty("Accept", "*/*");
            connection.connect();
            int status = connection.getResponseCode();
            if (status < 200 || status >= 300) throw new Exception("HTTP " + status);
            String actualMime = connection.getContentType();
            if (actualMime == null || actualMime.isEmpty()) actualMime = mimeType;
            if (actualMime == null || actualMime.isEmpty()) actualMime = "application/octet-stream";
            String name = URLUtil.guessFileName(downloadUrl, contentDisposition, actualMime);
            name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
            if (name.trim().isEmpty()) name = "snichat_download";
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.MIME_TYPE, actualMime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Snichat");
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            destination = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (destination == null) throw new Exception("Cannot create destination file");
            try (InputStream in = connection.getInputStream();
                 OutputStream out = getContentResolver().openOutputStream(destination)) {
                if (out == null) throw new Exception("Cannot open destination file");
                byte[] buffer = new byte[32768];
                int count;
                while ((count = in.read(buffer)) != -1) out.write(buffer, 0, count);
                out.flush();
            }
            ContentValues completed = new ContentValues();
            completed.put(MediaStore.Downloads.IS_PENDING, 0);
            getContentResolver().update(destination, completed, null, null);
            runOnUiThread(() -> Toast.makeText(this, "Файл сохранён в Загрузки/Snichat", Toast.LENGTH_LONG).show());
        } catch (Exception e) {
            if (destination != null) getContentResolver().delete(destination, null, null);
            String reason = e.getMessage() == null ? "ошибка сети" : e.getMessage();
            runOnUiThread(() -> Toast.makeText(this, "Не удалось скачать файл: " + reason, Toast.LENGTH_LONG).show());
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void sendContactsToWeb() {
        // Read the address book off the UI thread so large contact lists do not freeze the app.
        new Thread(() -> {
            JSONArray contacts = new JSONArray();
            Cursor cursor = null;
            try {
                cursor = getContentResolver().query(ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                        new String[]{ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME, ContactsContract.CommonDataKinds.Phone.NUMBER},
                        null, null, null);
                if (cursor != null) {
                    int nameCol = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME);
                    int phoneCol = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);
                    while (cursor.moveToNext() && contacts.length() < 500) {
                        JSONObject item = new JSONObject();
                        item.put("name", nameCol >= 0 ? cursor.getString(nameCol) : "");
                        item.put("tel", phoneCol >= 0 ? cursor.getString(phoneCol) : "");
                        contacts.put(item);
                    }
                }
            } catch (Exception ignored) {
            } finally {
                if (cursor != null) cursor.close();
            }
            final String payload = contacts.toString();
            runOnUiThread(() -> {
                if (webView != null) webView.evaluateJavascript(
                        "window.snichatContactsReady && window.snichatContactsReady(" + JSONObject.quote(payload) + ")", null);
            });
        }, "snichat-contacts-loader").start();
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null && manager.getNotificationChannel("snichat_messages") == null) {
                NotificationChannel channel = new NotificationChannel("snichat_messages", "Сообщения", NotificationManager.IMPORTANCE_HIGH);
                channel.setDescription("Уведомления о новых сообщениях snichat");
                manager.createNotificationChannel(channel);
            }
        }
    }

    private void refreshFcmToken() {
        FirebaseMessaging.getInstance().getToken().addOnSuccessListener(token -> {
            getSharedPreferences("snichat_push", MODE_PRIVATE).edit().putString("fcm_token", token).apply();
            if (webView != null) webView.evaluateJavascript("if(window.snichatFcmReady){window.snichatFcmReady();}", null);
        });
    }

    @Override
    public Context getContext() { return this; }

    @Override
    public String getPsiphonConfig() {
        try (InputStream input = getAssets().open("psiphon_config.json"); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192]; int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            return output.toString("UTF-8");
        } catch (Exception e) { return ""; }
    }

    private boolean hasPsiphonConfig() {
        try {
            JSONObject config = new JSONObject(getPsiphonConfig());
            String propagation = config.optString("PropagationChannelId", "");
            String sponsor = config.optString("SponsorId", "");
            String urls = config.optString("RemoteServerListURLs", "");
            String key = config.optString("RemoteServerListSignaturePublicKey", "");
            return !propagation.isEmpty() && !sponsor.isEmpty() && !urls.isEmpty() && !key.isEmpty()
                    && !propagation.contains("...") && !sponsor.contains("...") && !urls.contains("...") && !key.contains("...");
        } catch (Exception e) { return false; }
    }

    private int activeHttpProxyPort() {
        if (psiphonEnabled) return psiphonHttpProxyPort.get();
        if (byedpiEnabled) return byedpiHttpProxyPort.get();
        return 0;
    }

    private void startByeDpi() {
        if (webView == null || activityDestroyed) return;
        showTunnelStatus("Запускаем локальный сетевой модуль…");
        new Thread(() -> {
            boolean started = false;
            try {
                int socksPort;
                try (ServerSocket probe = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
                    socksPort = probe.getLocalPort();
                }
                started = startByeDpiNative(socksPort);
                if (!started) throw new IllegalStateException("Нативный модуль не запустился");
                byedpiStarted = true;

                boolean ready = false;
                for (int attempt = 0; attempt < 40 && !activityDestroyed; attempt++) {
                    try (Socket socket = new Socket()) {
                        socket.connect(new InetSocketAddress("127.0.0.1", socksPort), 250);
                        ready = true;
                        break;
                    } catch (Exception ignored) {
                        Thread.sleep(250);
                    }
                }
                if (!ready) throw new IllegalStateException("Локальный SOCKS5-прокси не открыл порт");

                Socks5HttpProxyBridge bridge = new Socks5HttpProxyBridge(socksPort);
                int httpPort = bridge.start();
                byedpiBridge = bridge;
                byedpiHttpProxyPort.set(httpPort);
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
                    throw new IllegalStateException("Android System WebView не поддерживает локальный прокси");
                }

                ProxyConfig proxy = new ProxyConfig.Builder()
                        .addProxyRule("127.0.0.1:" + httpPort)
                        .build();
                ProxyController.getInstance().setProxyOverride(proxy, mainExecutor, () -> {
                    if (activityDestroyed || webView == null) return;
                    byedpiEnabled = true;
                    webView.loadUrl(APP_URL);
                });
            } catch (Exception | UnsatisfiedLinkError e) {
                if (byedpiBridge != null) {
                    byedpiBridge.close();
                    byedpiBridge = null;
                }
                byedpiHttpProxyPort.set(0);
                byedpiEnabled = false;
                if (started) {
                    byedpiStarted = false;
                    stopByeDpiNative();
                }
                Runnable openDirect = () -> runOnUiThread(() -> {
                    if (activityDestroyed || webView == null) return;
                    android.util.Log.e("SnichatByeDPI", "Local proxy startup failed", e);
                    showConnectionError("Не удалось запустить локальный сетевой модуль. Проверяем прямое подключение…");
                    webView.postDelayed(() -> {
                        if (!activityDestroyed && webView != null) webView.loadUrl(APP_URL);
                    }, 1200);
                });
                if (WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
                    ProxyController.getInstance().clearProxyOverride(mainExecutor, openDirect);
                } else {
                    openDirect.run();
                }
            }
        }, "snichat-byedpi-start").start();
    }

    private void startPsiphonIfConfigured() {
        psiphonEnabled = hasPsiphonConfig();
        if (!psiphonEnabled) { startByeDpi(); return; }
        showTunnelStatus("Snichat подключается к защищённому соединению…");
        psiphonTunnel = PsiphonTunnel.newPsiphonTunnel(this);
        new Thread(() -> {
            try { psiphonTunnel.startTunneling(""); }
            catch (Exception e) { runOnUiThread(() -> { psiphonConnected = false; showConnectionError("Не удалось запустить сетевой модуль: " + e.getMessage()); }); }
        }, "snichat-psiphon-start").start();
    }

    private void showTunnelStatus(String message) {
        if (webView == null || activityDestroyed) return;
        String safe = message == null ? "Подключение…" : message.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        String html = "<!doctype html><html lang='ru'><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<body style='margin:0;background:#080d20;color:#fff;font-family:Arial,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center'>"
                + "<main style='padding:28px;max-width:420px'><div style='font-size:42px;margin-bottom:18px'>🔐</div><h2>Запуск Snichat</h2><p style='color:#aab5d0;line-height:1.5'>" + safe + "</p></main></body></html>";
        webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
    }

    private void applyPsiphonProxyAndOpenApp() {
        int port = psiphonHttpProxyPort.get();
        if (port <= 0) { showConnectionError("Сетевой модуль подключился, но локальный HTTP-прокси не запущен."); return; }
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) { showConnectionError("Эта версия Android System WebView не поддерживает настройку прокси."); return; }
        ProxyConfig proxy = new ProxyConfig.Builder().addProxyRule("127.0.0.1:" + port).build();
        ProxyController.getInstance().setProxyOverride(proxy, mainExecutor, () -> {
            if (activityDestroyed || webView == null) return;
            psiphonConnected = true;
            webView.loadUrl(APP_URL);
        });
    }

    private void retryConnection() {
        if (byedpiEnabled) { if (webView != null) webView.loadUrl(APP_URL); return; }
        if (psiphonEnabled && psiphonTunnel != null) {
            if (psiphonConnected) { if (webView != null) webView.loadUrl(APP_URL); return; }
            showTunnelStatus("Восстанавливаем защищённое соединение…");
            new Thread(() -> { try { psiphonTunnel.reconnectPsiphon(); } catch (Exception e) { runOnUiThread(() -> showConnectionError("Не удалось восстановить соединение: " + e.getMessage())); } }, "snichat-psiphon-retry").start();
        } else if (webView != null) webView.loadUrl(APP_URL);
    }

    @Override public void onListeningHttpProxyPort(int port) { psiphonHttpProxyPort.set(port); }
    @Override public void onConnected() { runOnUiThread(this::applyPsiphonProxyAndOpenApp); }
    @Override public void onConnecting() { runOnUiThread(() -> showTunnelStatus("Устанавливаем соединение…")); }
    @Override public void onDiagnosticMessage(String message) { android.util.Log.i("SnichatPsiphon", message); }
    private void showConnectionError(String details) {
        if (webView == null || isFinishing()) return;
        String safeDetails = details == null ? "Сервер не ответил." : details.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        String html = "<!doctype html><html lang='ru'><meta name='viewport' content='width=device-width,initial-scale=1'>" +
                "<body style='margin:0;background:#080d20;color:#fff;font-family:Arial,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center'>" +
                "<main style='padding:28px;max-width:420px'><div style='font-size:42px;margin-bottom:18px'>☁</div>" +
                "<h2 style='margin:0 0 12px'>Не удалось открыть Snichat</h2>" +
                "<p style='color:#aab5d0;line-height:1.5'>Проверьте подключение к интернету. Если сервер недоступен в вашей сети, может потребоваться другой адрес сервера.</p>" +
                "<p style='font-size:12px;color:#7785a8'>" + safeDetails + "</p>" +
                "<button onclick='SnichatNativePush.retryConnection()' style='margin-top:16px;border:0;border-radius:12px;padding:14px 28px;background:#4f7cff;color:white;font-size:16px;font-weight:bold'>Повторить</button>" +
                "</main></body></html>";
        webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ensureNotificationChannel();

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF080D20);
        setContentView(webView);

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 703);
        }

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        webView.addJavascriptInterface(new NativePushBridge(), "SnichatNativePush");
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setLoadsImagesAutomatically(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            try {
                Uri uri = Uri.parse(url);
                if (!"https".equalsIgnoreCase(uri.getScheme())) {
                    Toast.makeText(this, "Разрешены только безопасные HTTPS-загрузки", Toast.LENGTH_SHORT).show();
                    return;
                }
                String cookies = CookieManager.getInstance().getCookie(url);
                if (activeHttpProxyPort() > 0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    Toast.makeText(this, "Загрузка через локальное соединение началась", Toast.LENGTH_SHORT).show();
                    new Thread(() -> downloadThroughActiveProxy(url, userAgent, cookies, contentDisposition, mimeType),
                            "snichat-proxied-download").start();
                    return;
                }
                DownloadManager.Request request = new DownloadManager.Request(uri);
                request.setMimeType(mimeType);
                if (cookies != null) request.addRequestHeader("Cookie", cookies);
                if (userAgent != null) request.addRequestHeader("User-Agent", userAgent);
                String fileName = URLUtil.guessFileName(url, contentDisposition, mimeType);
                request.setTitle(fileName);
                request.setDescription("Загрузка из snichat");
                request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
                ((DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE)).enqueue(request);
                Toast.makeText(this, "Загрузка началась", Toast.LENGTH_SHORT).show();
            } catch (Exception e) {
                Toast.makeText(this, "Не удалось скачать файл", Toast.LENGTH_SHORT).show();
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request.isForMainFrame()) {
                    String description = error == null ? "Ошибка сети" : String.valueOf(error.getDescription());
                    showConnectionError(description);
                }
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                super.onReceivedError(view, errorCode, description, failingUrl);
                if (failingUrl != null && (failingUrl.equals(APP_URL) || failingUrl.startsWith(APP_URL))) {
                    showConnectionError(description);
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, android.webkit.WebResourceResponse response) {
                super.onReceivedHttpError(view, request, response);
                if (request.isForMainFrame()) {
                    showConnectionError("Ошибка сервера: HTTP " + response.getStatusCode());
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                showConnectionError("Не удалось проверить защищённое соединение.");
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url != null && url.startsWith(APP_URL)) refreshFcmToken();
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("messenger-ovzp.onrender.com".equalsIgnoreCase(uri.getHost())) return false;
                if ("https".equalsIgnoreCase(uri.getScheme()) || "mailto".equalsIgnoreCase(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (Exception ignored) {}
                    return true;
                }
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent intent = params.createIntent();
                try {
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception e) {
                    fileCallback = null;
                    Toast.makeText(MainActivity.this, "Не удалось открыть выбор файлов", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("ОК", (dialog, which) -> result.confirm())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("Да", (dialog, which) -> result.confirm())
                        .setNegativeButton("Отмена", (dialog, which) -> result.cancel())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, JsPromptResult result) {
                EditText input = new EditText(MainActivity.this);
                input.setText(defaultValue);
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setView(input)
                        .setPositiveButton("ОК", (dialog, which) -> result.confirm(input.getText().toString()))
                        .setNegativeButton("Отмена", (dialog, which) -> result.cancel())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    boolean needsAudio = false;
                    boolean needsVideo = false;
                    for (String resource : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) needsAudio = true;
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) needsVideo = true;
                    }
                    if ((!needsAudio || checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
                            && (!needsVideo || checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)) {
                        request.grant(request.getResources());
                    } else {
                        pendingPermission = request;
                        String[] permissions = needsAudio && needsVideo
                                ? new String[]{Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA}
                                : needsAudio ? new String[]{Manifest.permission.RECORD_AUDIO}
                                : new String[]{Manifest.permission.CAMERA};
                        requestPermissions(permissions, MEDIA_PERMISSION_REQUEST);
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingPermission == request) pendingPermission = null;
            }
        });

        // Prefer provider-configured Psiphon; otherwise try the on-device ByeDPI SOCKS proxy.
        startPsiphonIfConfigured();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == CONTACTS_PERMISSION_REQUEST) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) sendContactsToWeb();
            else if (webView != null) webView.evaluateJavascript("window.snichatContactsDenied && window.snichatContactsDenied()", null);
        }
        if (requestCode == MEDIA_PERMISSION_REQUEST && pendingPermission != null) {
            boolean granted = true;
            for (int result : grantResults) if (result != PackageManager.PERMISSION_GRANTED) granted = false;
            if (granted) pendingPermission.grant(pendingPermission.getResources());
            else pendingPermission.deny();
            pendingPermission = null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST && fileCallback != null) {
            Uri[] result = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            fileCallback.onReceiveValue(result);
            fileCallback = null;
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (psiphonTunnel != null) psiphonTunnel.appResumed();
    }

    @Override
    protected void onDestroy() {
        activityDestroyed = true;
        if (byedpiBridge != null) {
            byedpiBridge.close();
            byedpiBridge = null;
        }
        if (byedpiStarted && !isChangingConfigurations()) {
            byedpiStarted = false;
            new Thread(MainActivity::stopByeDpiNative, "snichat-byedpi-stop").start();
        }
        if (psiphonTunnel != null) {
            PsiphonTunnel tunnelToStop = psiphonTunnel;
            psiphonTunnel = null;
            new Thread(tunnelToStop::stop, "snichat-psiphon-stop").start();
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            ProxyController.getInstance().clearProxyOverride(mainExecutor, () -> {});
        }
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
        }
        super.onDestroy();
    }
}
