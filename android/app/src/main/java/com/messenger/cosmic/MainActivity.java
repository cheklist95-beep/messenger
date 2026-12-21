package com.messenger.cosmic;

import android.Manifest;
import android.os.Build;
import android.app.Activity;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import android.widget.FrameLayout;
import android.widget.Button;
import android.view.ViewGroup;
import android.view.Gravity;
import android.content.ClipData;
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
import android.provider.ContactsContract;
import org.json.JSONArray;
import org.json.JSONObject;
import android.net.Uri;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Bundle;
import android.os.Environment;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import com.google.firebase.messaging.FirebaseMessaging;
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
import android.text.InputType;
import android.widget.Toast;
import android.widget.ScrollView;
import android.widget.TextView;

public class MainActivity extends Activity {
    private static final String APP_URL = BuildConfig.APP_URL;
    private static final int FILE_CHOOSER_REQUEST = 701;
    private static final int MEDIA_PERMISSION_REQUEST = 702;
    private static final int CONTACTS_PERMISSION_REQUEST = 704;
    private static final int VPN_IMPORT_REQUEST = 705;
    private static final int VPN_CONSENT_REQUEST = 706;
    private String pendingVpnProfileId;
    private boolean vpnRecoveryInProgress;
    private volatile boolean mainFrameLoadFailed;

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingPermission;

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
        @JavascriptInterface public String getVpnStatus() {
            try {
                ConnectivityManager manager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
                Network active = manager == null ? null : manager.getActiveNetwork();
                NetworkCapabilities caps = manager == null || active == null ? null : manager.getNetworkCapabilities(active);
                boolean vpnActive = caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
                JSONObject status = new JSONObject();
                boolean snichatTunnel = SnichatVpnService.isTunnelRunning();
                status.put("vpnActive", vpnActive);
                status.put("policy", snichatTunnel ? "snichat_vpn_active" : (vpnActive ? "reuse_existing_vpn" : "no_vpn_detected"));
                status.put("tunnelReady", snichatTunnel);
                status.put("message", snichatTunnel
                        ? "Защищённое соединение Snichat активно."
                        : (vpnActive
                            ? "Обнаружен активный системный VPN. Snichat не будет его заменять."
                            : "Встроенный туннель Snichat не запущен."));
                return status.toString();
            } catch (Exception e) {
                return "{\"vpnActive\":false,\"tunnelReady\":false,\"error\":\"network_state_unavailable\"}";
            }
        }
        @JavascriptInterface public String getFcmToken() {
            return getSharedPreferences("snichat_push", MODE_PRIVATE).getString("fcm_token", "");
        }
        @JavascriptInterface public void retryConnection() {
            runOnUiThread(() -> {
                if (webView != null) webView.loadUrl(APP_URL);
            });
        }
        @JavascriptInterface public void savePhotoToGallery(String photoUrl) {
            new Thread(() -> savePhotoToMediaStore(photoUrl, null, true), "snichat-photo-save").start();
        }
        @JavascriptInterface public void saveIncomingPhotoToGallery(String photoUrl, String photoId) {
            if (photoId == null || photoId.trim().isEmpty()) return;
            new Thread(() -> savePhotoToMediaStore(photoUrl, photoId, false), "snichat-auto-photo-save").start();
        }
    }

    private String getOrCreateBootstrapInstallId() {
        android.content.SharedPreferences prefs = getSharedPreferences("snichat_vpn_settings", MODE_PRIVATE);
        String id = prefs.getString("bootstrap_install_id", "");
        if (!id.matches("^[0-9a-fA-F-]{36}$")) {
            id = java.util.UUID.randomUUID().toString();
            prefs.edit().putString("bootstrap_install_id", id).apply();
        }
        return id;
    }

    /**
     * Fetches the public AVS bootstrap natively so profile JSON never enters the
     * WebView JavaScript heap. It works before login and does not depend on page JS.
     * The endpoint is reached through the configured edge origin when deployed.
     */
    private void bootstrapVpnProfileAsync() {
        new Thread(() -> {
            SnichatAvsProfileCatalog.Entry cachedEntry = SnichatAvsProfileCatalog.find("de_lte_2");
            android.content.SharedPreferences bootstrapPrefs =
                    getSharedPreferences("snichat_vpn_settings", MODE_PRIVATE);
            long lastBootstrapAt = bootstrapPrefs.getLong("vpn_profile_bootstrap_at", 0L);
            if (cachedEntry != null && SnichatVpnLauncher.hasStoredProfile(this, cachedEntry.label)
                    && System.currentTimeMillis() - lastBootstrapAt < 24L * 60L * 60L * 1000L) {
                return;
            }
            for (int attempt = 1; attempt <= 6; attempt++) {
                HttpURLConnection connection = null;
                try {
                    String endpoint = Uri.parse(APP_URL).buildUpon()
                            .appendPath("vpn").appendPath("profiles").build().toString();
                    connection = (HttpURLConnection) new URL(endpoint).openConnection();
                    connection.setRequestMethod("POST");
                    connection.setConnectTimeout(12000);
                    connection.setReadTimeout(12000);
                    connection.setUseCaches(false);
                    connection.setInstanceFollowRedirects(false);
                    connection.setDoOutput(true);
                    connection.setRequestProperty("Content-Type", "application/json");
                    connection.setRequestProperty("Accept", "application/json");
                    connection.setRequestProperty("Cache-Control", "no-store");
                    connection.setRequestProperty("X-Snichat-Install-ID", getOrCreateBootstrapInstallId());
                    byte[] requestBody = "{}".getBytes(java.nio.charset.StandardCharsets.UTF_8);
                    connection.setFixedLengthStreamingMode(requestBody.length);
                    try (OutputStream out = connection.getOutputStream()) {
                        out.write(requestBody);
                        out.flush();
                    }
                    int status = connection.getResponseCode();
                    if (status == HttpURLConnection.HTTP_OK) {
                        try (InputStream in = connection.getInputStream();
                             ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                            byte[] buffer = new byte[8192];
                            int count;
                            while ((count = in.read(buffer)) != -1) {
                                if (bytes.size() + count > 512 * 1024) {
                                    throw new IllegalStateException("VPN bootstrap response is too large");
                                }
                                bytes.write(buffer, 0, count);
                            }
                            JSONObject response = new JSONObject(bytes.toString("UTF-8"));
                            JSONObject profiles = response.optJSONObject("profiles");
                            JSONObject profile = profiles == null ? null : profiles.optJSONObject("de_lte_2");
                            if (profile == null) throw new IllegalArgumentException("VPN profile missing from bootstrap response");
                            String profileJson = profile.toString();
                            SnichatAvsProfileCatalog.validate("de_lte_2", profileJson);
                            SnichatAvsProfileCatalog.Entry entry = SnichatAvsProfileCatalog.find("de_lte_2");
                            if (entry == null) throw new IllegalStateException("VPN profile catalog entry missing");
                            SnichatVpnProfileStore.save(this, entry.label, profileJson);
                            android.content.SharedPreferences prefs =
                                    getSharedPreferences("snichat_vpn_settings", MODE_PRIVATE);
                            android.content.SharedPreferences.Editor edit = prefs.edit()
                                    .putLong("vpn_profile_bootstrap_at", System.currentTimeMillis());
                            if (prefs.getString("last_profile_id", "").isEmpty()) {
                                edit.putString("last_profile_id", "de_lte_2");
                            }
                            edit.apply();
                            android.util.Log.i("Snichat", "VPN bootstrap profile stored in Android Keystore");
                            runOnUiThread(() -> {
                                if (mainFrameLoadFailed && !isFinishing()) {
                                    if (!tryAutoRecoverWithVpn()) {
                                        showConnectionError("Основное соединение недоступно. Повторите подключение.");
                                    }
                                }
                            });
                            return;
                        }
                    }
                    android.util.Log.w("Snichat", "VPN profile bootstrap returned HTTP " + status + " (attempt " + attempt + "/6)");
                } catch (Exception e) {
                    android.util.Log.w("Snichat", "VPN profile bootstrap failed (attempt " + attempt + "/6): " + e.getClass().getSimpleName());
                } finally {
                    if (connection != null) connection.disconnect();
                }
                try {
                    Thread.sleep(Math.min(30000L, 2000L * attempt));
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }, "snichat-vpn-bootstrap").start();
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
            HttpURLConnection connection = (HttpURLConnection) parsed.openConnection();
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
        FrameLayout rootLayout = new FrameLayout(this);
        rootLayout.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(rootLayout);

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
                DownloadManager.Request request = new DownloadManager.Request(uri);
                request.setMimeType(mimeType);
                String cookies = CookieManager.getInstance().getCookie(url);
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
                    mainFrameLoadFailed = true;
                    // A blocked/unreachable backend commonly arrives as a WebView network
                    // error rather than HTTP 503. Try the saved AVS profile before showing
                    // the offline screen; the recovery method never replaces another VPN.
                    if (tryAutoRecoverWithVpn()) return;
                    String description = error == null ? "Ошибка сети" : String.valueOf(error.getDescription());
                    showConnectionError(description);
                }
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                super.onReceivedError(view, errorCode, description, failingUrl);
                if (failingUrl != null && (failingUrl.equals(APP_URL) || failingUrl.startsWith(APP_URL))) {
                    mainFrameLoadFailed = true;
                    if (tryAutoRecoverWithVpn()) return;
                    showConnectionError(description);
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, android.webkit.WebResourceResponse response) {
                super.onReceivedHttpError(view, request, response);
                if (request.isForMainFrame()) {
                    int status = response.getStatusCode();
                    mainFrameLoadFailed = status >= 500 || status == 403;
                    if ((status == 503 || status == 403) && tryAutoRecoverWithVpn()) return;
                    showConnectionError("Ошибка сервера: HTTP " + status);
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                mainFrameLoadFailed = true;
                if (tryAutoRecoverWithVpn()) return;
                showConnectionError("Не удалось проверить защищённое соединение.");
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                if (url != null && url.startsWith(APP_URL)) mainFrameLoadFailed = false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url != null && url.startsWith(APP_URL)) {
                    refreshFcmToken();
                    // VPN profile provisioning runs in native code before/alongside WebView loading.
                }
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                Uri appOrigin = Uri.parse(APP_URL);
                if ("https".equalsIgnoreCase(uri.getScheme())
                        && appOrigin.getHost() != null
                        && appOrigin.getHost().equalsIgnoreCase(uri.getHost())) return false;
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

        // Always reload the app URL when Android recreates the Activity.
        // WebView state snapshots can restore a stale login screen and skip the
        // page's localStorage-based automatic session verification.
        webView.loadUrl(APP_URL);
        bootstrapVpnProfileAsync();
        autoStartSavedVpnProfile();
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
            return;
        }
        if (requestCode == VPN_IMPORT_REQUEST && resultCode == RESULT_OK && data != null) {
            importSelectedAvsProfiles(data);
            return;
        }
        if (requestCode == VPN_CONSENT_REQUEST) {
            if (resultCode == RESULT_OK && pendingVpnProfileId != null) {
                startSelectedVpnProfile(pendingVpnProfileId);
                if (vpnRecoveryInProgress) waitForVpnThenReload(45000L);
            } else {
                vpnRecoveryInProgress = false;
                Toast.makeText(this, "Разрешение Android на VPN не получено", Toast.LENGTH_LONG).show();
            }
            pendingVpnProfileId = null;
        }
    }

    private void showVpnMenu() {
        String[] actions = {"Импортировать AVS JSON-файлы", "Вставить JSON из сообщения", "Подключить AVS-профиль", "Отключить встроенный VPN", "Лицензии открытых компонентов"};
        new AlertDialog.Builder(this)
                .setTitle("Защищённое соединение Snichat")
                .setItems(actions, (dialog, which) -> {
                    if (which == 0) openAvsImportPicker();
                    else if (which == 1) showManualAvsImportDialog();
                    else if (which == 2) showStoredVpnProfiles();
                    else if (which == 3) {
                        getSharedPreferences("snichat_vpn_settings", MODE_PRIVATE)
                                .edit().putBoolean("auto_connect", false).apply();
                        SnichatVpnLauncher.stop(this);
                        Toast.makeText(this, "Встроенный VPN отключается; автозапуск выключен", Toast.LENGTH_SHORT).show();
                    } else {
                        showOpenSourceNotices();
                    }
                })
                .setNegativeButton("Закрыть", null)
                .show();
    }

    private void showOpenSourceNotices() {
        try (InputStream in = getAssets().open("licenses/NOTICE.txt");
             ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int count;
            while ((count = in.read(buffer)) != -1) bytes.write(buffer, 0, count);
            new AlertDialog.Builder(this)
                    .setTitle("Открытые компоненты")
                    .setMessage(bytes.toString("UTF-8"))
                    .setNegativeButton("Закрыть", null)
                    .setNeutralButton("LGPL-3.0", (dialog, which) -> showLicenseFile("LGPL-3.0.txt"))
                    .setPositiveButton("GPL-3.0", (dialog, which) -> showLicenseFile("GPL-3.0.txt"))
                    .show();
        } catch (Exception e) {
            Toast.makeText(this, "Не удалось открыть сведения о лицензиях", Toast.LENGTH_SHORT).show();
        }
    }

    private void showLicenseFile(String fileName) {
        try (InputStream in = getAssets().open("licenses/" + fileName);
             ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int count;
            while ((count = in.read(buffer)) != -1) bytes.write(buffer, 0, count);
            TextView text = new TextView(this);
            int padding = (int) (16 * getResources().getDisplayMetrics().density);
            text.setPadding(padding, padding, padding, padding);
            text.setTextSize(12);
            text.setText(bytes.toString("UTF-8"));
            ScrollView scroll = new ScrollView(this);
            scroll.addView(text);
            new AlertDialog.Builder(this)
                    .setTitle(fileName)
                    .setView(scroll)
                    .setPositiveButton("Закрыть", null)
                    .show();
        } catch (Exception e) {
            Toast.makeText(this, "Не удалось открыть файл лицензии", Toast.LENGTH_SHORT).show();
        }
    }

    /**
     * Allows importing a single profile directly from a copied chat message.
     * If remarks are absent or unfamiliar, the user selects its catalog identity.
     * The JSON is validated and encrypted immediately; it is never sent to the WebView.
     */
    private void showManualAvsImportDialog() {
        EditText editor = new EditText(this);
        editor.setHint("Вставь полный JSON одного AVS-профиля");
        editor.setGravity(Gravity.TOP | Gravity.START);
        editor.setInputType(InputType.TYPE_CLASS_TEXT
                | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        editor.setMinLines(10);
        editor.setMaxLines(18);
        editor.setTextSize(12);
        int padding = (int) (12 * getResources().getDisplayMetrics().density);
        editor.setPadding(padding, padding, padding, padding);

        new AlertDialog.Builder(this)
                .setTitle("Импорт AVS из сообщения")
                .setMessage("Вставь один полный JSON. После проверки он сохранится в зашифрованном хранилище телефона.")
                .setView(editor)
                .setPositiveButton("Проверить и сохранить", (dialog, which) -> {
                    String json = editor.getText().toString().trim();
                    try {
                        String id;
                        try {
                            id = SnichatAvsProfileCatalog.identifyProfileId(json);
                        } catch (Exception unknownLabel) {
                            showManualProfileIdentityPicker(json);
                            return;
                        }
                        saveManualAvsProfile(json, id);
                    } catch (Exception e) {
                        showManualImportError(e);
                    }
                })
                .setNegativeButton("Отмена", null)
                .show();
    }

    private void showManualProfileIdentityPicker(String json) {
        java.util.List<SnichatAvsProfileCatalog.Entry> entries = SnichatAvsProfileCatalog.all();
        String[] labels = new String[entries.size()];
        for (int i = 0; i < entries.size(); i++) labels[i] = entries.get(i).label;
        new AlertDialog.Builder(this)
                .setTitle("Не найдено название профиля")
                .setMessage("Выбери соответствующий сервер. Протокол JSON всё равно будет проверен.")
                .setItems(labels, (dialog, which) -> {
                    try {
                        saveManualAvsProfile(json, entries.get(which).id);
                    } catch (Exception e) {
                        showManualImportError(e);
                    }
                })
                .setNegativeButton("Отмена", null)
                .show();
    }

    private void saveManualAvsProfile(String json, String id) throws Exception {
        SnichatAvsProfileCatalog.validate(id, json);
        SnichatAvsProfileCatalog.Entry entry = SnichatAvsProfileCatalog.find(id);
        if (entry == null) throw new IllegalArgumentException("Неизвестный AVS-профиль");
        SnichatVpnProfileStore.save(this, entry.label, json);
        Toast.makeText(this, "Сохранён профиль: " + entry.label, Toast.LENGTH_LONG).show();
    }

    private void showManualImportError(Exception error) {
        String message = "Не удалось проверить VPN-профиль. Проверьте формат JSON и поддерживаемый протокол.";
        new AlertDialog.Builder(this)
                .setTitle("Ошибка импорта")
                .setMessage(message)
                .setPositiveButton("ОК", null)
                .show();
    }

    private void openAvsImportPicker() {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.setType("*/*");
        picker.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/json", "text/plain", "application/octet-stream"});
        picker.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            startActivityForResult(picker, VPN_IMPORT_REQUEST);
        } catch (Exception e) {
            Toast.makeText(this, "Не удалось открыть выбор JSON-файлов", Toast.LENGTH_LONG).show();
        }
    }

    private void importSelectedAvsProfiles(Intent data) {
        new Thread(() -> {
            try {
                ArrayList<Uri> uris = new ArrayList<>();
                ClipData clip = data.getClipData();
                if (clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        Uri uri = clip.getItemAt(i).getUri();
                        if (uri != null) uris.add(uri);
                    }
                } else if (data.getData() != null) {
                    uris.add(data.getData());
                }
                if (uris.isEmpty() || uris.size() > SnichatAvsProfileCatalog.all().size()) {
                    throw new IllegalArgumentException("Выбери от 1 до 9 AVS JSON-файлов.");
                }

                java.util.LinkedHashMap<String, String> profiles = new java.util.LinkedHashMap<>();
                for (Uri uri : uris) {
                    String json = readProfileJson(uri);
                    String id = SnichatAvsProfileCatalog.identifyProfileId(json);
                    SnichatAvsProfileCatalog.validate(id, json);
                    if (profiles.put(id, json) != null) {
                        throw new IllegalArgumentException("Один из AVS-профилей выбран дважды");
                    }
                }

                // Validate the entire selected batch before writing any profile.
                // Profiles are then stored individually, so the user can import
                // the available exports now and add the remaining profiles later.
                for (java.util.Map.Entry<String, String> profile : profiles.entrySet()) {
                    SnichatAvsProfileCatalog.Entry entry = SnichatAvsProfileCatalog.find(profile.getKey());
                    SnichatVpnProfileStore.save(this, entry.label, profile.getValue());
                }
                int importedCount = profiles.size();
                runOnUiThread(() -> new AlertDialog.Builder(this)
                        .setTitle("Импорт завершён")
                        .setMessage("Проверено и сохранено профилей: " + importedCount + ". Остальные можно добавить позже.")
                        .setPositiveButton("Выбрать профиль", (d, w) -> showStoredVpnProfiles())
                        .setNegativeButton("Закрыть", null)
                        .show());
            } catch (Exception e) {
                String message = "Не удалось импортировать один или несколько VPN-профилей. Проверьте формат файлов.";
                runOnUiThread(() -> new AlertDialog.Builder(this)
                        .setTitle("Ошибка импорта")
                        .setMessage(message)
                        .setPositiveButton("ОК", null)
                        .show());
            }
        }, "snichat-avs-import").start();
    }

    private String readProfileJson(Uri uri) throws Exception {
        try (InputStream input = getContentResolver().openInputStream(uri);
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            if (input == null) throw new IllegalArgumentException("Не удалось прочитать выбранный JSON-файл");
            byte[] buffer = new byte[8192];
            int total = 0;
            int read;
            while ((read = input.read(buffer)) != -1) {
                total += read;
                if (total > 2_000_000) throw new IllegalArgumentException("JSON-файл превышает лимит 2 МБ");
                output.write(buffer, 0, read);
            }
            return output.toString("UTF-8");
        }
    }

    private void showStoredVpnProfiles() {
        java.util.List<String> stored = SnichatVpnProfileStore.labels(this);
        ArrayList<SnichatAvsProfileCatalog.Entry> available = new ArrayList<>();
        for (SnichatAvsProfileCatalog.Entry entry : SnichatAvsProfileCatalog.all()) {
            if (stored.contains(entry.label)) available.add(entry);
        }
        if (available.isEmpty()) {
            new AlertDialog.Builder(this)
                    .setTitle("Профили не импортированы")
                    .setMessage("Сначала импортируй хотя бы один AVS JSON-файл через пункт «Импортировать».")
                    .setPositiveButton("Импортировать", (d, w) -> openAvsImportPicker())
                    .setNegativeButton("Закрыть", null)
                    .show();
            return;
        }
        String[] labels = new String[available.size()];
        for (int i = 0; i < available.size(); i++) labels[i] = available.get(i).label;
        new AlertDialog.Builder(this)
                .setTitle("Выбери AVS-сервер")
                .setItems(labels, (dialog, which) -> requestVpnStart(available.get(which).id))
                .setNegativeButton("Отмена", null)
                .show();
    }

    private void requestVpnStart(String profileId) {
        ConnectivityManager manager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        Network active = manager == null ? null : manager.getActiveNetwork();
        NetworkCapabilities caps = manager == null || active == null ? null : manager.getNetworkCapabilities(active);
        if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
            Toast.makeText(this,
                    "Уже включён другой VPN. Snichat не будет его отключать или заменять; попробуем открыть приложение через текущее соединение.",
                    Toast.LENGTH_LONG).show();
            if (webView != null && !isFinishing()) webView.loadUrl(APP_URL);
            return;
        }
        try {
            Intent consent = SnichatVpnLauncher.prepareConsent(this);
            pendingVpnProfileId = profileId;
            if (consent != null) startActivityForResult(consent, VPN_CONSENT_REQUEST);
            else startSelectedVpnProfile(profileId);
        } catch (Exception e) {
            Toast.makeText(this, "Не удалось подготовить VPN. Проверьте разрешение Android и сохранённый профиль.", Toast.LENGTH_LONG).show();
        }
    }

    private void startSelectedVpnProfile(String profileId) {
        try {
            SnichatAvsProfileCatalog.Entry entry = SnichatAvsProfileCatalog.find(profileId);
            if (entry == null) throw new IllegalArgumentException("Неизвестный AVS-профиль");
            getSharedPreferences("snichat_vpn_settings", MODE_PRIVATE)
                    .edit().putString("last_profile_id", profileId).putBoolean("auto_connect", true).apply();
            SnichatVpnLauncher.startStoredProfile(this, entry.label);
            Toast.makeText(this, "Запуск профиля: " + entry.label, Toast.LENGTH_LONG).show();
        } catch (Exception e) {
            Toast.makeText(this, "Не удалось запустить VPN. Проверьте профиль и разрешение Android.", Toast.LENGTH_LONG).show();
        }
    }

    /**
     * On HTTP 503, retry the app through the previously provisioned AVS profile.
     * Android's one-time VPN consent remains mandatory; an existing third-party VPN
     * is never replaced. Fresh installs need a profile provisioned before this can work.
     */
    private boolean tryAutoRecoverWithVpn() {
        if (vpnRecoveryInProgress || isFinishing()) return vpnRecoveryInProgress;
        ConnectivityManager manager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        Network active = manager == null ? null : manager.getActiveNetwork();
        NetworkCapabilities caps = manager == null || active == null ? null : manager.getNetworkCapabilities(active);
        if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return false;

        android.content.SharedPreferences prefs = getSharedPreferences("snichat_vpn_settings", MODE_PRIVATE);
        String profileId = prefs.getString("last_profile_id", "");
        SnichatAvsProfileCatalog.Entry entry = SnichatAvsProfileCatalog.find(profileId);
        if (entry == null || !SnichatVpnLauncher.hasStoredProfile(this, entry.label)) return false;

        vpnRecoveryInProgress = true;
        pendingVpnProfileId = profileId;
        try {
            Intent consent = SnichatVpnLauncher.prepareConsent(this);
            if (consent != null) {
                Toast.makeText(this, "Snichat подключит защищённое соединение. Подтвердите запрос Android.", Toast.LENGTH_LONG).show();
                startActivityForResult(consent, VPN_CONSENT_REQUEST);
            } else {
                startSelectedVpnProfile(profileId);
                waitForVpnThenReload(45000L);
            }
            return true;
        } catch (Exception e) {
            vpnRecoveryInProgress = false;
            pendingVpnProfileId = null;
            android.util.Log.e("Snichat", "Automatic VPN recovery failed: " + e.getClass().getSimpleName());
            return false;
        }
    }

    /**
     * Waits for an actual HTTPS probe through the established tunnel before
     * reloading the messenger. Starting Xray alone does not prove connectivity.
     */
    private void waitForVpnThenReload(long timeoutMs) {
        final long deadline = System.currentTimeMillis() + timeoutMs;
        final Runnable[] check = new Runnable[1];
        check[0] = () -> {
            if (isFinishing() || webView == null) {
                vpnRecoveryInProgress = false;
                return;
            }
            if (SnichatVpnService.isTunnelHealthy()) {
                vpnRecoveryInProgress = false;
                webView.loadUrl(APP_URL);
                return;
            }
            if (System.currentTimeMillis() >= deadline) {
                vpnRecoveryInProgress = false;
                showConnectionError("Встроенный VPN не подтвердил доступ к серверу. Проверьте состояние VPN-профиля и повторите попытку.");
                return;
            }
            webView.postDelayed(check[0], 1000L);
        };
        webView.postDelayed(check[0], 1000L);
    }

    /** Reconnects the last user-selected profile on app launch, without
     * requesting first-time consent or replacing another app's active VPN. */
    private void autoStartSavedVpnProfile() {
        android.content.SharedPreferences prefs = getSharedPreferences("snichat_vpn_settings", MODE_PRIVATE);
        if (!prefs.getBoolean("auto_connect", false) || SnichatVpnService.isTunnelRunning()) return;
        String profileId = prefs.getString("last_profile_id", "");
        SnichatAvsProfileCatalog.Entry entry = SnichatAvsProfileCatalog.find(profileId);
        if (entry == null || !SnichatVpnLauncher.hasStoredProfile(this, entry.label)) return;

        ConnectivityManager manager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        Network active = manager == null ? null : manager.getActiveNetwork();
        NetworkCapabilities caps = manager == null || active == null ? null : manager.getNetworkCapabilities(active);
        if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return;

        // If Android consent was revoked, wait for the user's next explicit connect action.
        if (SnichatVpnLauncher.prepareConsent(this) != null) return;
        try {
            SnichatVpnLauncher.startStoredProfile(this, entry.label);
        } catch (Exception e) {
            Toast.makeText(this, "Автоподключение Snichat не удалось. Повторите подключение из меню VPN.", Toast.LENGTH_LONG).show();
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
    protected void onDestroy() {
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
        }
        super.onDestroy();
    }
}
