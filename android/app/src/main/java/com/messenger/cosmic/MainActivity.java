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
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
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
import android.net.VpnService;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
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
import android.widget.Toast;

public class MainActivity extends Activity {
    private static final String APP_URL = "https://messenger-ovzp.onrender.com/";
    private static final int FILE_CHOOSER_REQUEST = 701;
    private static final int MEDIA_PERMISSION_REQUEST = 702;
    private static final int CONTACTS_PERMISSION_REQUEST = 704;
    private static final int VPN_PERMISSION_REQUEST = 705;

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingPermission;
    private final Handler connectionHandler = new Handler(Looper.getMainLooper());
    private int connectionRetryCount = 0;
    private boolean connectionRetryPending = false;
    private boolean waitingForVpnStartup = false;
    private boolean initialPageLoaded = false;
    private boolean vpnReceiverRegistered = false;
    private boolean vpnStoppedForBackground = false;
    private boolean vpnPermissionInProgress = false;
    private final BroadcastReceiver vpnStateReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String action = intent.getAction();
            if (XrayVpnService.ACTION_CONNECTED.equals(action) || XrayVpnService.ACTION_FAILED.equals(action)) {
                waitingForVpnStartup = false;
                connectionHandler.removeCallbacks(vpnStartupTimeout);
                if (XrayVpnService.ACTION_FAILED.equals(action)) {
                    String message = intent.getStringExtra("message");
                    showConnectionError(message == null ? "VPN не подключён. Повторите запуск." : message);
                } else {
                    loadInitialPage();
                }
            }
        }
    };
    private final Runnable vpnStartupTimeout = () -> {
        if (waitingForVpnStartup) {
            waitingForVpnStartup = false;
            showConnectionError("VPN не подтвердил запуск за 60 секунд. Интернет Snichat не запущен вне VPN. Нажмите «Повторить».");
        }
    };
    private static final long[] CONNECTION_RETRY_DELAYS_MS = {2000L, 4000L, 8000L, 12000L, 15000L, 15000L, 15000L, 15000L, 15000L, 15000L, 15000L, 15000L};

    private boolean ensureVpnConnected() {
        if (!XrayVpnService.isProfileConfigured(this)) {
            waitingForVpnStartup = false;
            connectionHandler.removeCallbacks(vpnStartupTimeout);
            showConnectionError("VPN-профиль отсутствует или не содержит рабочего VLESS-сервера. Snichat заблокирован, чтобы не подключаться в обход VPN.");
            return false;
        }
        Intent permissionIntent = VpnService.prepare(this);
        waitingForVpnStartup = true;
        connectionHandler.postDelayed(vpnStartupTimeout, 60000L);
        if (permissionIntent != null) {
            vpnPermissionInProgress = true;
            startActivityForResult(permissionIntent, VPN_PERMISSION_REQUEST);
        } else {
            startVpnService();
        }
        return false;
    }

    private void registerVpnStateReceiver() {
        IntentFilter filter = new IntentFilter();
        filter.addAction(XrayVpnService.ACTION_CONNECTED);
        filter.addAction(XrayVpnService.ACTION_FAILED);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(vpnStateReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(vpnStateReceiver, filter);
        vpnReceiverRegistered = true;
    }

    private void loadInitialPage() {
        if (initialPageLoaded || webView == null || isFinishing()) return;
        initialPageLoaded = true;
        webView.loadUrl(APP_URL);
    }

    private void startVpnService() {
        Intent vpnIntent = new Intent(this, XrayVpnService.class);
        vpnIntent.setAction(XrayVpnService.ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(vpnIntent);
        else startService(vpnIntent);
    }

    private void resetConnectionRetries() {
        connectionHandler.removeCallbacksAndMessages(null);
        connectionRetryCount = 0;
        connectionRetryPending = false;
    }

    private void retryMainFrame(String details) {
        if (webView == null || isFinishing() || connectionRetryPending) return;
        if (connectionRetryCount >= CONNECTION_RETRY_DELAYS_MS.length) {
            showConnectionError(details);
            return;
        }
        long delay = CONNECTION_RETRY_DELAYS_MS[connectionRetryCount++];
        connectionRetryPending = true;
        connectionHandler.postDelayed(() -> {
            connectionRetryPending = false;
            if (webView != null && !isFinishing()) webView.loadUrl(APP_URL);
        }, delay);
    }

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
            runOnUiThread(() -> {
                if (webView == null || isFinishing()) return;
                resetConnectionRetries();
                initialPageLoaded = false;
                boolean loadWithoutVpn = ensureVpnConnected();
                if (loadWithoutVpn) loadInitialPage();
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
        registerVpnStateReceiver();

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
                    String description = error == null ? "Ошибка сети" : String.valueOf(error.getDescription());
                    retryMainFrame(description);
                }
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                super.onReceivedError(view, errorCode, description, failingUrl);
                if (failingUrl != null && (failingUrl.equals(APP_URL) || failingUrl.startsWith(APP_URL))) {
                    // Older WebView callback: retry transient failures instead of
                    // immediately replacing the page with an error screen.
                    retryMainFrame(description);
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, android.webkit.WebResourceResponse response) {
                super.onReceivedHttpError(view, request, response);
                if (request.isForMainFrame()) {
                    int status = response.getStatusCode();
                    if (status >= 500 || status == 429) {
                        retryMainFrame("Сервер временно занят: HTTP " + status);
                    } else {
                        showConnectionError("Сервер вернул HTTP " + status);
                    }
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
                if (url != null && url.startsWith(APP_URL)) {
                    resetConnectionRetries();
                    refreshFcmToken();
                }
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

        boolean loadWithoutVpn = ensureVpnConnected();

        // Always reload the app URL when Android recreates the Activity.
        // WebView state snapshots can restore a stale login screen and skip the
        // page's localStorage-based automatic session verification.
        if (loadWithoutVpn) loadInitialPage();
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
        if (requestCode == VPN_PERMISSION_REQUEST) {
            vpnPermissionInProgress = false;
            if (resultCode == RESULT_OK) startVpnService();
            else {
                waitingForVpnStartup = false;
                connectionHandler.removeCallbacks(vpnStartupTimeout);
                showConnectionError("Разрешение Android на VPN не выдано. Snichat не будет открывать соединение в обход VPN.");
            }
            return;
        }
        if (requestCode == FILE_CHOOSER_REQUEST && fileCallback != null) {
            Uri[] result = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            fileCallback.onReceiveValue(result);
            fileCallback = null;
        }
    }

    @Override
    protected void onStop() {
        super.onStop();
        // Keep the tunnel strictly scoped to the foreground Snichat app.
        // Android's VPN consent screen temporarily backgrounds this Activity;
        // do not stop the service while that system permission flow is active.
        if (!isChangingConfigurations() && !isFinishing() && !vpnPermissionInProgress) {
            vpnStoppedForBackground = true;
            initialPageLoaded = false;
            resetConnectionRetries();
            stopService(new Intent(this, XrayVpnService.class));
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (vpnStoppedForBackground && !isFinishing()) {
            vpnStoppedForBackground = false;
            resetConnectionRetries();
            initialPageLoaded = false;
            boolean loadWithoutVpn = ensureVpnConnected();
            if (loadWithoutVpn) loadInitialPage();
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
        if (isFinishing()) {
            Intent stopIntent = new Intent(this, XrayVpnService.class);
            stopIntent.setAction(XrayVpnService.ACTION_STOP);
            startService(stopIntent);
        }
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        connectionHandler.removeCallbacksAndMessages(null);
        if (vpnReceiverRegistered) {
            try { unregisterReceiver(vpnStateReceiver); } catch (Exception ignored) {}
            vpnReceiverRegistered = false;
        }
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
        }
        super.onDestroy();
    }
}
