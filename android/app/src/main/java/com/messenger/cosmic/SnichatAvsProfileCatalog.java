package com.messenger.cosmic;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Canonical inventory of the six AVS exports recorded in VPN_INTEGRATION.md.
 * Credentials and endpoints are intentionally not embedded in the APK or source.
 */
public final class SnichatAvsProfileCatalog {
    public static final class Entry {
        public final String id;
        public final String label;
        public final String protocol;

        private Entry(String id, String label, String protocol) {
            this.id = id;
            this.label = label;
            this.protocol = protocol;
        }
    }

    private static final List<Entry> ENTRIES;
    private static final Map<String, Entry> BY_ID;

    static {
        ArrayList<Entry> entries = new ArrayList<>();
        entries.add(new Entry("de_lte_2", "🇩🇪 Германия LTE №2", "vless"));
        entries.add(new Entry("japan", "🇯🇵 Япония", "vless"));
        entries.add(new Entry("de_lte_1", "🇩🇪 Германия LTE №1", "vless"));
        entries.add(new Entry("us_lte_2", "🇺🇸 США LTE №2", "vless"));
        entries.add(new Entry("de_tls", "🇩🇪 Германия TLS", "trojan"));
        entries.add(new Entry("pl_lte_4", "🇵🇱 Польша LTE №4", "vless"));
        ENTRIES = Collections.unmodifiableList(entries);

        LinkedHashMap<String, Entry> byId = new LinkedHashMap<>();
        for (Entry entry : entries) byId.put(entry.id, entry);
        BY_ID = Collections.unmodifiableMap(byId);
    }

    private SnichatAvsProfileCatalog() {}

    public static List<Entry> all() {
        return ENTRIES;
    }

    public static Entry find(String id) {
        return BY_ID.get(id);
    }

    /**
     * Validates one desktop Xray export against its expected AVS protocol.
     * Does not log or return any credential-bearing field.
     */
    public static void validate(String id, String profileJson) throws Exception {
        Entry expected = find(id);
        if (expected == null) throw new IllegalArgumentException("Неизвестный AVS-профиль");

        if (profileJson == null || profileJson.trim().isEmpty() || profileJson.length() > 2_000_000) {
            throw new IllegalArgumentException("Пустой или слишком большой AVS-профиль: " + expected.label);
        }

        JSONObject root = new JSONObject(profileJson);
        JSONArray outbounds = root.optJSONArray("outbounds");
        if (outbounds == null || outbounds.length() == 0) {
            throw new IllegalArgumentException("В профиле отсутствуют outbounds: " + expected.label);
        }

        boolean protocolFound = false;
        for (int i = 0; i < outbounds.length(); i++) {
            JSONObject outbound = outbounds.optJSONObject(i);
            if (outbound == null) continue;
            if (expected.protocol.equalsIgnoreCase(outbound.optString("protocol", ""))) {
                protocolFound = true;
                break;
            }
        }

        if (!protocolFound) {
            throw new IllegalArgumentException(
                    "Неверный протокол для " + expected.label + "; ожидался " + expected.protocol.toUpperCase());
        }
    }

    /**
     * Validates the complete six-profile set before any profile is persisted.
     * Map keys must be the stable catalog IDs, not display labels.
     */
    public static void validateCompleteSet(Map<String, String> profiles) throws Exception {
        if (profiles == null || profiles.size() != ENTRIES.size()) {
            throw new IllegalArgumentException("Для комплекта AVS нужны все 6 профилей");
        }

        for (Entry entry : ENTRIES) {
            String json = profiles.get(entry.id);
            if (json == null) {
                throw new IllegalArgumentException("Не получен профиль: " + entry.label);
            }
            validate(entry.id, json);
        }

        for (String id : profiles.keySet()) {
            if (!BY_ID.containsKey(id)) throw new IllegalArgumentException("В комплекте есть неизвестный профиль");
        }
    }

    public static List<String> labels() {
        ArrayList<String> labels = new ArrayList<>();
        for (Entry entry : ENTRIES) labels.add(entry.label);
        return Collections.unmodifiableList(labels);
    }
}
