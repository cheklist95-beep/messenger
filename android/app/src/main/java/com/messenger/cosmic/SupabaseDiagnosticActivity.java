package com.messenger.cosmic;

import android.app.Activity;
import android.os.Bundle;
import android.graphics.Color;
import android.graphics.Typeface;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicReferenceArray;

public class SupabaseDiagnosticActivity extends Activity {
    private static final String[][] TARGETS = {
        {"Supabase health", "https://thlbgbmyaeuqpcikexsv.supabase.co/functions/v1/health"},
        {"Edge auth-actions (ожидается HTTP 405)", "https://thlbgbmyaeuqpcikexsv.supabase.co/functions/v1/auth-actions"},
        {"Edge send-message (ожидается HTTP 405)", "https://thlbgbmyaeuqpcikexsv.supabase.co/functions/v1/send-message"},
        {"Edge sync-inbox (ожидается HTTP 405)", "https://thlbgbmyaeuqpcikexsv.supabase.co/functions/v1/sync-inbox"},
        {"Edge chat-actions (ожидается HTTP 405)", "https://thlbgbmyaeuqpcikexsv.supabase.co/functions/v1/chat-actions"},
        {"Edge contacts-profile (ожидается HTTP 405)", "https://thlbgbmyaeuqpcikexsv.supabase.co/functions/v1/contacts-profile"},
        {"Edge group-actions (ожидается HTTP 405)", "https://thlbgbmyaeuqpcikexsv.supabase.co/functions/v1/group-actions"},
        {"Edge media-actions (ожидается HTTP 405)", "https://thlbgbmyaeuqpcikexsv.supabase.co/functions/v1/media-actions"},
        {"Edge push-actions (ожидается HTTP 200 или 405)", "https://thlbgbmyaeuqpcikexsv.supabase.co/functions/v1/push-actions"},
        {"Edge push-delivery (ожидается HTTP 405)", "https://thlbgbmyaeuqpcikexsv.supabase.co/functions/v1/push-delivery"},
        {"Vercel platform", "https://vercel.app/"},
        {"Netlify platform", "https://netlify.app/"},
        {"GitHub", "https://github.com/"},
        {"Render", "https://render.com/"},
        {"Cloudflare Workers", "https://workers.dev/"},
        {"Yandex main site", "https://yandex.ru/"},
        {"Yandex Cloud", "https://yandex.cloud/"},
        {"Yandex Object Storage", "https://storage.yandexcloud.net/"},
        {"Yandex Cloud API (Functions)", "https://serverless-functions.api.cloud.yandex.net/"},
        {"Yandex Cloud API (Containers)", "https://serverless-containers.api.cloud.yandex.net/"},
        {"Yandex Cloud API (API Gateway)", "https://serverless-apigateway.api.cloud.yandex.net/"},
        {"Yandex Cloud API (common)", "https://api.cloud.yandex.net/"},
        {"Yandex Container Registry API", "https://container-registry.api.cloud.yandex.net/"},
        {"Yandex Cloud API (incorrect legacy test)", "https://api.yandexcloud.net/"},
        {"RuStore website", "https://rustore.ru/"},
        {"RuStore Public API (new)", "https://public-api-m.rustore.ru/"},
        {"RuStore Push API (new)", "https://vkpns-dg.rustore.ru/"},
        {"RuStore Universal Push API", "https://vkpns-universal.rustore.ru/"},
        {"RuStore Push API (legacy)", "https://vkpns.rustore.ru/"},
        {"Cloud.ru main site", "https://cloud.ru/"},
        {"Cloud.ru IAM API", "https://iam.api.cloud.ru/"},
        {"Cloud.ru Compute API", "https://compute.api.cloud.ru/"},
        {"Cloud.ru Resource Manager API", "https://resource-manager.api.cloud.ru/"},
        {"Selectel main site", "https://selectel.ru/"},
        {"Selectel API", "https://api.selectel.ru/"},
        {"Selectel Identity API", "https://cloud.api.selcloud.ru/identity/v3/"},
        {"Timeweb Cloud main site", "https://timeweb.cloud/"},
        {"Timeweb Cloud API", "https://api.timeweb.cloud/api/v1/"},
        {"Cloud.ru Organization API", "https://organization.api.cloud.ru/"},
        {"Cloud.ru Object Storage API", "https://s3.cloud.ru/"},
        {"Selectel service endpoints API", "https://api.selectel.ru/ones/paas/v2/service/endpoints"},
        {"Selectel Identity token endpoint", "https://cloud.api.selcloud.ru/identity/v3/auth/tokens"},
        {"K2 Cloud main site", "https://k2.cloud/"},
        {"K2 Cloud IAM API", "https://iam.k2.cloud/"},
        {"K2 Cloud Compute API Moscow", "https://ec2.ru-msk.k2.cloud/"},
        {"K2 Cloud PaaS API Moscow", "https://paas.ru-msk.k2.cloud/"},
        {"K2 Cloud Object Storage Moscow", "https://s3.ru-msk.k2.cloud/"},
        {"K2 Cloud DNS API", "https://route53.k2.cloud/"},
        {"REG.RU Cloud API", "https://api.cloudvps.reg.ru/v1"},
        {"Beget API", "https://api.beget.com/api/user/getAccountInfo"},
        {"Beget Cloud platform", "https://beget.com/cloud"},
        {"Layero platform", "https://layero.ru/"},
        {"Layero documentation", "https://docs.layero.ru/"},
        {"VDS.RENT platform", "https://vds.rent/"},
    };

    private TextView resultView;
    private Button testButton;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(22), dp(28), dp(22), dp(22));
        content.setBackgroundColor(Color.rgb(8, 13, 32));

        TextView title = new TextView(this);
        title.setText("Проверка сети Snichat");
        title.setTextColor(Color.WHITE);
        title.setTextSize(23);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        content.addView(title);

        TextView description = new TextView(this);
        description.setText("Проверяем доступность Supabase Edge Functions и резервных платформ без VPN. HTTP 405 для POST-функции означает, что адрес отвечает, но GET для неё не разрешён. Старый мессенджер и его данные не затрагиваются.");
        description.setTextColor(Color.rgb(190, 202, 225));
        description.setTextSize(15);
        LinearLayout.LayoutParams descriptionParams = new LinearLayout.LayoutParams(-1, -2);
        descriptionParams.topMargin = dp(14);
        content.addView(description, descriptionParams);

        testButton = new Button(this);
        testButton.setText("Проверить серверы");
        LinearLayout.LayoutParams buttonParams = new LinearLayout.LayoutParams(-1, -2);
        buttonParams.topMargin = dp(24);
        content.addView(testButton, buttonParams);

        resultView = new TextView(this);
        resultView.setText("Проверка ещё не запускалась.");
        resultView.setTextColor(Color.WHITE);
        resultView.setTextSize(14);
        resultView.setTextIsSelectable(true);
        LinearLayout.LayoutParams resultParams = new LinearLayout.LayoutParams(-1, -2);
        resultParams.topMargin = dp(22);
        content.addView(resultView, resultParams);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(content);
        setContentView(scroll);

        testButton.setOnClickListener(v -> runNetworkChecks());
    }

    private void runNetworkChecks() {
        testButton.setEnabled(false);
        resultView.setText("Проверяем серверные адреса параллельно…");
        new Thread(() -> {
            CountDownLatch latch = new CountDownLatch(TARGETS.length);
            AtomicReferenceArray<String> results = new AtomicReferenceArray<>(TARGETS.length);

            for (int i = 0; i < TARGETS.length; i++) {
                final int index = i;
                new Thread(() -> {
                    results.set(index, checkUrl(TARGETS[index][1]));
                    latch.countDown();
                }, "snichat-net-check-" + i).start();
            }

            try {
                latch.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }

            StringBuilder output = new StringBuilder();
            output.append("Результаты проверки без VPN\n");
            output.append("================================\n\n");
            for (int i = 0; i < TARGETS.length; i++) {
                output.append(TARGETS[i][0]).append("\n");
                output.append(TARGETS[i][1]).append("\n");
                output.append(results.get(i) == null ? "Проверка прервана" : results.get(i));
                output.append("\n\n");
            }
            final String finalOutput = output.toString();
            runOnUiThread(() -> {
                resultView.setText(finalOutput);
                testButton.setEnabled(true);
            });
        }, "snichat-network-checks").start();
    }

    private String checkUrl(String address) {
        HttpURLConnection connection = null;
        long started = System.currentTimeMillis();
        try {
            connection = (HttpURLConnection) new URL(address).openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(7000);
            connection.setReadTimeout(7000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("User-Agent", "Snichat-Network-Diagnostic/1.0");
            int status = connection.getResponseCode();
            long elapsed = System.currentTimeMillis() - started;
            return "ДОСТУПЕН: HTTP " + status + ", " + elapsed + " мс";
        } catch (Exception e) {
            long elapsed = System.currentTimeMillis() - started;
            return "НЕТ ДОСТУПА: " + e.getClass().getSimpleName()
                    + ", " + elapsed + " мс, " + String.valueOf(e.getMessage());
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private int dp(int value) {
        return (int) (value * getResources().getDisplayMetrics().density + 0.5f);
    }
}
