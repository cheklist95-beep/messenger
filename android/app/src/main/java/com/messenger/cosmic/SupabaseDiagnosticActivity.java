package com.messenger.cosmic;

import android.app.Activity;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.graphics.Color;
import android.graphics.Typeface;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;

public class SupabaseDiagnosticActivity extends Activity {
    private static final String HEALTH_URL =
            "https://thlbgbmyaeuqpcikexsv.supabase.co/functions/v1/health";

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
        title.setText("Проверка соединения Snichat");
        title.setTextColor(Color.WHITE);
        title.setTextSize(23);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        content.addView(title);

        TextView description = new TextView(this);
        description.setText("Проверка нового сервера Supabase напрямую с телефона. Для проверки отключи VPN и мобильный прокси.");
        description.setTextColor(Color.rgb(190, 202, 225));
        description.setTextSize(15);
        LinearLayout.LayoutParams descriptionParams =
                new LinearLayout.LayoutParams(-1, -2);
        descriptionParams.topMargin = dp(14);
        content.addView(description, descriptionParams);

        testButton = new Button(this);
        testButton.setText("Проверить Supabase");
        LinearLayout.LayoutParams buttonParams =
                new LinearLayout.LayoutParams(-1, -2);
        buttonParams.topMargin = dp(24);
        content.addView(testButton, buttonParams);

        resultView = new TextView(this);
        resultView.setText("Проверка ещё не запускалась.");
        resultView.setTextColor(Color.WHITE);
        resultView.setTextSize(14);
        resultView.setTextIsSelectable(true);
        LinearLayout.LayoutParams resultParams =
                new LinearLayout.LayoutParams(-1, -2);
        resultParams.topMargin = dp(22);
        content.addView(resultView, resultParams);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(content);
        setContentView(scroll);

        testButton.setOnClickListener(v -> runHealthCheck());
    }

    private void runHealthCheck() {
        testButton.setEnabled(false);
        resultView.setText("Подключаемся к Supabase…");
        new Thread(() -> {
            HttpURLConnection connection = null;
            long started = System.currentTimeMillis();
            String message;
            try {
                URL url = new URL(HEALTH_URL);
                connection = (HttpURLConnection) url.openConnection();
                connection.setRequestMethod("GET");
                connection.setConnectTimeout(10000);
                connection.setReadTimeout(10000);
                connection.setInstanceFollowRedirects(false);
                connection.setRequestProperty("Accept", "application/json");
                int status = connection.getResponseCode();
                InputStream stream = status >= 200 && status < 400
                        ? connection.getInputStream() : connection.getErrorStream();
                StringBuilder body = new StringBuilder();
                if (stream != null) {
                    try (BufferedReader reader = new BufferedReader(
                            new InputStreamReader(stream, "UTF-8"))) {
                        String line;
                        while ((line = reader.readLine()) != null) {
                            if (body.length() < 12000) body.append(line).append('\n');
                        }
                    }
                }
                long elapsed = System.currentTimeMillis() - started;
                message = "HTTP: " + status + "\nВремя ответа: " + elapsed + " мс\n\n"
                        + (body.length() == 0 ? "Сервер вернул пустой ответ." : body.toString());
            } catch (Exception e) {
                long elapsed = System.currentTimeMillis() - started;
                message = "СОЕДИНЕНИЕ НЕ УДАЛОСЬ\nВремя до ошибки: " + elapsed
                        + " мс\nТип ошибки: " + e.getClass().getSimpleName()
                        + "\nОписание: " + String.valueOf(e.getMessage());
            } finally {
                if (connection != null) connection.disconnect();
            }
            final String result = message;
            runOnUiThread(() -> {
                resultView.setText(result);
                testButton.setEnabled(true);
            });
        }, "snichat-supabase-health-check").start();
    }

    private int dp(int value) {
        return (int) (value * getResources().getDisplayMetrics().density + 0.5f);
    }
}
