package org.hivemind.workfloor;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.*;
import android.widget.*;
import java.io.ByteArrayInputStream;

public final class MainActivity extends Activity {
    private WebView page;
    private ValueCallback<Uri[]> picker;
    private static final int PICK = 17;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().getDecorView().setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        String address = getPreferences(0).getString("ip", "");
        if (!address.isEmpty()) {
            try {
                open(new Server(address));
                return;
            } catch (IllegalArgumentException invalid) {
                getPreferences(0).edit().remove("ip").apply();
            }
        }
        setup("Enter the Docker host's private IPv4 address. Use trusted Wi-Fi for the first connection. The app remembers the server key.");
    }

    private void setup(String message) {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(0xff091126);
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        int unit = Math.round(16 * getResources().getDisplayMetrics().density);
        panel.setPadding(unit, 3 * unit, unit, unit);
        scroll.addView(panel);
        TextView title = new TextView(this);
        title.setText("HIVEMIND / CONNECT");
        title.setTextColor(0xff63edff);
        title.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        title.setTextSize(24);
        panel.addView(title);
        TextView help = new TextView(this);
        help.setText(message);
        help.setPadding(0, unit, 0, unit);
        help.setTextSize(16);
        panel.addView(help);
        EditText ip = new EditText(this);
        ip.setHint("192.168.1.20");
        ip.setSingleLine();
        ip.setText(getPreferences(0).getString("ip", ""));
        panel.addView(ip);
        Button connect = new Button(this);
        connect.setText("CONNECT / HTTPS 8443");
        connect.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        connect.setBackgroundColor(0xffffcf76);
        connect.setTextColor(0xff091126);
        connect.setOnClickListener(v -> {
            String address = ip.getText().toString().trim();
            Server server;
            try { server = new Server(address); }
            catch (IllegalArgumentException invalid) {
                ip.setError("Use a private IPv4 address without a port");
                return;
            }
            getPreferences(0).edit().putString("ip", address).apply();
            open(server);
        });
        panel.addView(connect);
        setContentView(scroll);
        releasePage();
    }

    private void open(Server server) {
        page = new WebView(this);
        page.clearSslPreferences();
        CookieManager.getInstance().setAcceptCookie(true);
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        page.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !server.allows(request.getUrl().toString());
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (server.allows(request.getUrl().toString())) return null;
                return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) failed(view);
            }

            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler,
                    android.net.http.SslError error) {
                String problem = "Server identity check failed. Check the IP and device clock.";
                if (view == page && server.allows(error.getUrl())
                        && (error.getPrimaryError() == android.net.http.SslError.SSL_UNTRUSTED
                            || error.getPrimaryError() == android.net.http.SslError.SSL_IDMISMATCH)
                        && error.getCertificate() != null) {
                    String id = "key:" + server.origin;
                    String saved = getPreferences(0).getString(id, null);
                    try {
                        String key = Identity.verify(server, error.getCertificate().getX509Certificate(), saved);
                        if (saved != null || getPreferences(0).edit().putString(id, key).commit()) {
                            handler.proceed();
                            return;
                        }
                    } catch (Identity.KeyChanged changed) {
                        problem = "Server key changed. Connection blocked. Verify the Docker host before resetting app storage.";
                    } catch (java.security.GeneralSecurityException invalid) {
                        // Keep the connection closed.
                    }
                }
                handler.cancel();
                if (view == page) {
                    String reason = problem;
                    view.post(() -> { if (page == view) setup(reason); });
                }
            }
        });
        page.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> result,
                    FileChooserParams params) {
                if (picker != null) return false;
                picker = result;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                try { startActivityForResult(intent, PICK); }
                catch (android.content.ActivityNotFoundException unavailable) {
                    picker = null;
                    return false;
                }
                return true;
            }
        });
        setContentView(page);
        page.loadUrl(server.origin + "/");
    }

    private void failed(WebView view) {
        view.post(() -> {
            if (page == view) setup("Connection failed. Check Wi-Fi, the Docker host IP and port 8443.");
        });
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK || picker == null) return;
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        picker.onReceiveValue(uri != null && "content".equals(uri.getScheme()) ? new Uri[]{uri} : null);
        picker = null;
    }

    @Override public void onBackPressed() {
        if (page == null) super.onBackPressed();
        else if (page.canGoBack()) page.goBack();
        else setup("Connect to the Docker host on your private network.");
    }

    private void releasePage() {
        if (picker != null) picker.onReceiveValue(null);
        picker = null;
        if (page != null) page.destroy();
        page = null;
    }

    @Override protected void onStop() {
        CookieManager.getInstance().flush();
        super.onStop();
    }

    @Override protected void onDestroy() {
        releasePage();
        super.onDestroy();
    }
}
