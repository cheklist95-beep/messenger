package com.messenger.cosmic;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.VpnService;
import android.os.Build;

/** Native-only entry point. Never expose profile JSON through a WebView JavaScript bridge. */
public final class SnichatVpnLauncher {
    private SnichatVpnLauncher() {}

    /** Returns Android's consent intent, or null when consent was already granted. */
    public static Intent prepareConsent(Activity activity) {
        return VpnService.prepare(activity);
    }

    /** Starts the service after the caller has completed VpnService.prepare() consent. */
    public static void startWithProtectedConfig(Context context, String configJson) {
        if (configJson == null || configJson.trim().isEmpty()) {
            throw new IllegalArgumentException("A protected Xray profile is required");
        }
        Intent intent = new Intent(context, SnichatVpnService.class);
        intent.setAction(SnichatVpnService.ACTION_START);
        intent.putExtra(SnichatVpnService.EXTRA_CONFIG_JSON, configJson);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    public static void stop(Context context) {
        Intent intent = new Intent(context, SnichatVpnService.class);
        intent.setAction(SnichatVpnService.ACTION_STOP);
        context.startService(intent);
    }
}
