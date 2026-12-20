package com.messenger.cosmic;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Expected identities for the nine AVS Xray profiles; labels do not imply JSON payload availability. */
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
        entries.add(new Entry("nl_star", "🇳🇱 Нидерланды ⭐️", "vless"));
        entries.add(new Entry("japan", "🇯🇵 Япония ⭐", "vless"));
        entries.add(new Entry("de_lte_2", "🇩🇪 Германия LTE №2", "vless"));
        entries.add(new Entry("de_lte_4", "🇩🇪 Германия LTE №4", "vless"));
        entries.add(new Entry("pl_lte_3", "🇵🇱 Польша LTE №3", "vless"));
        entries.add(new Entry("us_lte_1", "🇺🇸 США LTE №1", "vless"));
        entries.add(new Entry("de_tls_tcp", "🇩🇪 Германия TLS", "trojan"));
        entries.add(new Entry("de_ws", "🇩🇪 Германия WS", "trojan"));
        entries.add(new Entry("de_xhttp", "🇩🇪 Германия XHTTP", "vless"));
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

    /** Validate one desktop Xray export without logging credential-bearing fields. */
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
            if (outbound != null && expected.protocol.equalsIgnoreCase(outbound.optString("protocol", ""))) {
                protocolFound = true;
                break;
            }
        }
        if (!protocolFound) {
            throw new IllegalArgumentException(
                    "Неверный протокол для " + expected.label + "; ожидался " + expected.protocol.toUpperCase());
        }
    }

    /** Validate the entire nine-profile batch before persisting any item. */
    public static void validateCompleteSet(Map<String, String> profiles) throws Exception {
        if (profiles == null || profiles.size() != ENTRIES.size()) {
            throw new IllegalArgumentException("Для комплекта AVS нужны все 9 профилей");
        }
        for (Entry entry : ENTRIES) {
            String json = profiles.get(entry.id);
            if (json == null) throw new IllegalArgumentException("Не получен профиль: " + entry.label);
            validate(entry.id, json);
        }
        for (String id : profiles.keySet()) {
            if (!BY_ID.containsKey(id)) throw new IllegalArgumentException("В комплекте есть неизвестный профиль");
        }
    }

    /** Identify a pasted desktop export by its non-secret remarks label. */
    public static String identifyProfileId(String profileJson) throws Exception {
        JSONObject root = new JSONObject(profileJson);
        String remarks = root.optString("remarks", "").toLowerCase(java.util.Locale.ROOT);
        if (remarks.contains("нидерланд")) return "nl_star";
        if (remarks.contains("япони")) return "japan";
        if (remarks.contains("германия") && remarks.contains("lte") && remarks.contains("№2")) return "de_lte_2";
        if (remarks.contains("германия") && remarks.contains("lte") && remarks.contains("№4")) return "de_lte_4";
        if (remarks.contains("польша") && remarks.contains("lte") && remarks.contains("№3")) return "pl_lte_3";
        if (remarks.contains("сша") && remarks.contains("lte") && remarks.contains("№1")) return "us_lte_1";
        if (remarks.contains("германия") && remarks.contains("tls")) return "de_tls_tcp";
        if (remarks.contains("германия") && remarks.contains("ws")) return "de_ws";
        if (remarks.contains("германия") && remarks.contains("xhttp")) return "de_xhttp";
        throw new IllegalArgumentException("Не удалось определить профиль по полю remarks");
    }

    public static String labelForId(String id) {
        Entry entry = find(id);
        if (entry == null) throw new IllegalArgumentException("Неизвестный AVS-профиль");
        return entry.label;
    }

    public static List<String> labels() {
        ArrayList<String> labels = new ArrayList<>();
        for (Entry entry : ENTRIES) labels.add(entry.label);
        return Collections.unmodifiableList(labels);
    }
}
