package com.messenger.cosmic;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.LinkedHashMap;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Encrypted local storage for user-provided AVS Xray profiles.
 *
 * Profile JSON is encrypted with AES-256-GCM. The encryption key is generated
 * inside Android Keystore and is never exported or written to app preferences.
 * No profile contents, UUIDs, passwords, public keys or endpoints are logged.
 */
public final class SnichatVpnProfileStore {
    private static final String PREFS = "snichat_vpn_profiles_v1";
    private static final String KEY_ALIAS = "snichat_avs_profile_aes_v1";
    private static final String PREFIX = "profile:";
    private static final int MAX_PROFILES = 12;
    private static final int GCM_TAG_BITS = 128;

    private SnichatVpnProfileStore() {}

    public static synchronized void save(Context context, String label, String profileJson) throws Exception {
        String safeLabel = normalizeLabel(label);
        validateProfile(profileJson);

        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String storageKey = PREFIX + Base64.encodeToString(
                safeLabel.getBytes(StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP);

        if (!prefs.contains(storageKey) && count(prefs) >= MAX_PROFILES) {
            throw new IllegalStateException("Достигнут лимит сохранённых VPN-профилей");
        }

        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey());
        byte[] iv = cipher.getIV();
        byte[] encrypted = cipher.doFinal(profileJson.getBytes(StandardCharsets.UTF_8));
        JSONObject envelope = new JSONObject();
        envelope.put("v", 1);
        envelope.put("iv", Base64.encodeToString(iv, Base64.NO_WRAP));
        envelope.put("data", Base64.encodeToString(encrypted, Base64.NO_WRAP));

        if (!prefs.edit().putString(storageKey, envelope.toString()).commit()) {
            throw new IllegalStateException("Не удалось сохранить зашифрованный VPN-профиль");
        }
    }

    /**
     * Validates and stores the complete six-profile AVS set.
     * Existing entries are restored if any encrypted write fails.
     */
    public static synchronized void saveCompleteAvsSet(Context context, Map<String, String> profilesById) throws Exception {
        SnichatAvsProfileCatalog.validateCompleteSet(profilesById);

        LinkedHashMap<String, String> previous = new LinkedHashMap<>();
        ArrayList<String> newlyCreated = new ArrayList<>();
        for (SnichatAvsProfileCatalog.Entry entry : SnichatAvsProfileCatalog.all()) {
            String old = load(context, entry.label);
            previous.put(entry.label, old);
            if (old == null) newlyCreated.add(entry.label);
        }

        try {
            for (SnichatAvsProfileCatalog.Entry entry : SnichatAvsProfileCatalog.all()) {
                save(context, entry.label, profilesById.get(entry.id));
            }
        } catch (Exception failure) {
            for (SnichatAvsProfileCatalog.Entry entry : SnichatAvsProfileCatalog.all()) {
                String old = previous.get(entry.label);
                try {
                    if (old == null) delete(context, entry.label);
                    else save(context, entry.label, old);
                } catch (Exception rollbackFailure) {
                    failure.addSuppressed(rollbackFailure);
                }
            }
            throw failure;
        }
    }

    public static synchronized String load(Context context, String label) throws Exception {
        String safeLabel = normalizeLabel(label);
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String storageKey = PREFIX + Base64.encodeToString(
                safeLabel.getBytes(StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP);
        String encoded = prefs.getString(storageKey, null);
        if (encoded == null) return null;

        JSONObject envelope = new JSONObject(encoded);
        if (envelope.optInt("v", 0) != 1) throw new IllegalStateException("Неизвестная версия хранилища VPN");
        byte[] iv = Base64.decode(envelope.getString("iv"), Base64.NO_WRAP);
        byte[] encrypted = Base64.decode(envelope.getString("data"), Base64.NO_WRAP);

        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), new GCMParameterSpec(GCM_TAG_BITS, iv));
        String json = new String(cipher.doFinal(encrypted), StandardCharsets.UTF_8);
        validateProfile(json);
        return json;
    }

    public static synchronized List<String> labels(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        ArrayList<String> result = new ArrayList<>();
        for (String key : prefs.getAll().keySet()) {
            if (!key.startsWith(PREFIX)) continue;
            try {
                byte[] raw = Base64.decode(key.substring(PREFIX.length()), Base64.URL_SAFE | Base64.NO_WRAP);
                result.add(new String(raw, StandardCharsets.UTF_8));
            } catch (Exception ignored) {
                // Ignore malformed preference keys; never expose stored profile data.
            }
        }
        Collections.sort(result);
        return result;
    }

    public static synchronized boolean delete(Context context, String label) {
        String safeLabel = normalizeLabel(label);
        String storageKey = PREFIX + Base64.encodeToString(
                safeLabel.getBytes(StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP);
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().remove(storageKey).commit();
    }

    private static int count(SharedPreferences prefs) {
        int total = 0;
        for (String key : prefs.getAll().keySet()) if (key.startsWith(PREFIX)) total++;
        return total;
    }

    private static String normalizeLabel(String label) {
        if (label == null) throw new IllegalArgumentException("Не задано имя VPN-профиля");
        String value = label.trim();
        if (value.isEmpty() || value.length() > 80) {
            throw new IllegalArgumentException("Имя VPN-профиля должно содержать от 1 до 80 символов");
        }
        return value;
    }

    private static void validateProfile(String json) throws Exception {
        if (json == null || json.trim().isEmpty() || json.length() > 2_000_000) {
            throw new IllegalArgumentException("Пустой или слишком большой VPN-профиль");
        }
        JSONObject root = new JSONObject(json);
        JSONArray outbounds = root.optJSONArray("outbounds");
        if (outbounds == null || outbounds.length() == 0) {
            throw new IllegalArgumentException("В Xray-профиле отсутствуют outbounds");
        }
        boolean supported = false;
        for (int i = 0; i < outbounds.length(); i++) {
            JSONObject outbound = outbounds.optJSONObject(i);
            if (outbound == null) continue;
            String protocol = outbound.optString("protocol", "").toLowerCase();
            if ("vless".equals(protocol) || "trojan".equals(protocol)) supported = true;
        }
        if (!supported) {
            throw new IllegalArgumentException("Профиль не содержит поддерживаемый AVS-протокол VLESS или Trojan");
        }
    }

    private static SecretKey getOrCreateKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        java.security.Key existing = keyStore.getKey(KEY_ALIAS, null);
        if (existing instanceof SecretKey) return (SecretKey) existing;

        KeyGenerator generator = KeyGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .setUserAuthenticationRequired(false)
                .build());
        return generator.generateKey();
    }
}
