package com.luminote.pro;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class MainActivity extends Activity {

    private static final String VIRTUAL_HOST = "appassets.luminote.local";
    private static final String START_URL = "https://" + VIRTUAL_HOST + "/index.html";
    private static final String PREFS_NAME = "luminote_google_oauth";
    private static final String GDRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile";
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final int PERMISSION_REQ = 1002;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingWebPermission;
    private volatile ServerSocket activeOAuthServer;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window win = getWindow();
        if (win != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            win.setStatusBarColor(0xFFE5A900);
        }

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);

        webView.addJavascriptInterface(new AndroidNativeBridge(), "AndroidNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && VIRTUAL_HOST.equalsIgnoreCase(uri.getHost())) {
                    String path = uri.getPath();
                    if (path == null || path.isEmpty() || "/".equals(path)) {
                        path = "/index.html";
                    }
                    String assetPath = "www" + path;
                    try {
                        InputStream is = getAssets().open(assetPath);
                        String mime = guessMime(path);
                        Map<String, String> headers = new HashMap<>();
                        headers.put("Access-Control-Allow-Origin", "*");
                        headers.put("Cache-Control", "no-cache");
                        return new WebResourceResponse(mime, "UTF-8", 200, "OK", headers, is);
                    } catch (IOException e) {
                        if (!path.contains(".")) {
                            try {
                                InputStream is = getAssets().open("www/index.html");
                                return new WebResourceResponse("text/html", "UTF-8", is);
                            } catch (IOException ignored) {
                            }
                        }
                        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                String host = uri.getHost();
                if (VIRTUAL_HOST.equalsIgnoreCase(host)) {
                    return false;
                }
                String scheme = uri.getScheme();
                if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme) || "mailto".equalsIgnoreCase(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                return false;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                try {
                    Intent intent = params.createIntent();
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    startActivityForResult(Intent.createChooser(intent, "選擇檔案或圖片"), FILE_CHOOSER_REQ);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "無法開啟檔案選擇器", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    List<String> needed = new ArrayList<>();
                    for (String res : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)
                                && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                            needed.add(Manifest.permission.RECORD_AUDIO);
                        }
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)
                                && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                            needed.add(Manifest.permission.CAMERA);
                        }
                    }
                    if (needed.isEmpty()) {
                        request.grant(request.getResources());
                    } else {
                        pendingWebPermission = request;
                        requestPermissions(needed.toArray(new String[0]), PERMISSION_REQ);
                    }
                });
            }
        });

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(START_URL);
        }
    }

    @Override
    protected void onDestroy() {
        closeOAuthServer();
        super.onDestroy();
    }

    private void closeOAuthServer() {
        ServerSocket ss = activeOAuthServer;
        activeOAuthServer = null;
        if (ss != null) {
            try { ss.close(); } catch (IOException ignored) {}
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == PERMISSION_REQ && pendingWebPermission != null) {
            boolean allGranted = true;
            for (int r : grantResults) {
                if (r != PackageManager.PERMISSION_GRANTED) {
                    allGranted = false;
                    break;
                }
            }
            if (allGranted) {
                pendingWebPermission.grant(pendingWebPermission.getResources());
            } else {
                pendingWebPermission.deny();
            }
            pendingWebPermission = null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQ && filePathCallback != null) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null) {
            webView.evaluateJavascript(
                "(function(){ var m=document.querySelector('.modal-backdrop.open'); if(m){m.classList.remove('open');return 'handled';} var s=document.getElementById('appShell'); if(s&&s.classList.contains('mobile-editor-open')){s.classList.remove('mobile-editor-open');return 'handled';} var sb=document.getElementById('sidebarPane'); if(sb&&sb.classList.contains('mobile-open')){sb.classList.remove('mobile-open'); var sc=document.getElementById('sidebarScrim'); if(sc)sc.classList.remove('visible'); return 'handled';} return 'exit'; })()",
                value -> {
                    if (value == null || !value.contains("handled")) {
                        runOnUiThread(MainActivity.super::onBackPressed);
                    }
                }
            );
        } else {
            super.onBackPressed();
        }
    }

    private String guessMime(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js")) return "application/javascript";
        if (lower.endsWith(".json") || lower.endsWith(".webmanifest")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        return "application/octet-stream";
    }

    private String httpPostForm(String endpoint, Map<String, String> form) throws IOException {
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> entry : form.entrySet()) {
            if (entry.getValue() == null || entry.getValue().isEmpty()) continue;
            if (sb.length() > 0) sb.append('&');
            sb.append(URLEncoder.encode(entry.getKey(), "UTF-8"));
            sb.append('=');
            sb.append(URLEncoder.encode(entry.getValue(), "UTF-8"));
        }
        byte[] bodyBytes = sb.toString().getBytes(StandardCharsets.UTF_8);
        HttpURLConnection conn = (HttpURLConnection) new URL(endpoint).openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(15000);
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
        try (OutputStream os = conn.getOutputStream()) {
            os.write(bodyBytes);
        }
        InputStream is = conn.getResponseCode() >= 400 ? conn.getErrorStream() : conn.getInputStream();
        return readStream(is);
    }

    private String httpGetAuth(String endpoint, String bearerToken) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(endpoint).openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(15000);
        conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
        InputStream is = conn.getResponseCode() >= 400 ? conn.getErrorStream() : conn.getInputStream();
        return readStream(is);
    }

    private String readStream(InputStream is) throws IOException {
        if (is == null) return "{}";
        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            return sb.toString();
        }
    }

    private void notifyWebGoogleAuth(JSONObject payload) {
        final String jsArg = JSONObject.quote(payload.toString());
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript("window.__onAndroidGoogleAuth && window.__onAndroidGoogleAuth(" + jsArg + ");", null);
            }
        });
    }

    public class AndroidNativeBridge {
        @JavascriptInterface
        public boolean saveFile(String filename, String base64Content, String mimeType) {
            try {
                byte[] bytes = Base64.decode(base64Content, Base64.DEFAULT);
                String safeName = filename.replaceAll("[^a-zA-Z0-9._\\-\\u4e00-\\u9fa5]", "_");
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, mimeType != null ? mimeType : "application/octet-stream");
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/LumiNotePro");
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                        if (os == null) return false;
                        os.write(bytes);
                    }
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "LumiNotePro");
                    if (!dir.exists()) dir.mkdirs();
                    File out = new File(dir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(out)) {
                        fos.write(bytes);
                    }
                }
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "已儲存至 下載/LumiNotePro/" + safeName, Toast.LENGTH_LONG).show());
                return true;
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "儲存失敗：" + e.getMessage(), Toast.LENGTH_SHORT).show());
                return false;
            }
        }

        @JavascriptInterface
        public void shareText(String title, String text) {
            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType("text/plain");
            intent.putExtra(Intent.EXTRA_SUBJECT, title);
            intent.putExtra(Intent.EXTRA_TEXT, text);
            startActivity(Intent.createChooser(intent, "分享筆記"));
        }

        /**
         * Native RFC 8252 OAuth 2.0 PKCE Loopback Login via System Browser.
         * Avoids Google's WebView 403 block and stores a permanent refresh_token for continuous backup.
         */
        @JavascriptInterface
        public void startGoogleLogin(final String clientId, final String clientSecret) {
            new Thread(() -> {
                closeOAuthServer();
                try {
                    ServerSocket server = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
                    activeOAuthServer = server;
                    server.setSoTimeout(180000);
                    int port = server.getLocalPort();
                    String redirectUri = "http://127.0.0.1:" + port + "/oauth2callback";

                    // PKCE code_verifier & S256 code_challenge
                    byte[] rand = new byte[32];
                    new SecureRandom().nextBytes(rand);
                    String codeVerifier = Base64.encodeToString(rand, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
                    byte[] digest = MessageDigest.getInstance("SHA-256").digest(codeVerifier.getBytes(StandardCharsets.US_ASCII));
                    String codeChallenge = Base64.encodeToString(digest, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);

                    String authUrl = "https://accounts.google.com/o/oauth2/v2/auth"
                            + "?client_id=" + URLEncoder.encode(clientId, "UTF-8")
                            + "&redirect_uri=" + URLEncoder.encode(redirectUri, "UTF-8")
                            + "&response_type=code"
                            + "&scope=" + URLEncoder.encode(GDRIVE_SCOPE, "UTF-8")
                            + "&access_type=offline"
                            + "&prompt=consent"
                            + "&code_challenge=" + URLEncoder.encode(codeChallenge, "UTF-8")
                            + "&code_challenge_method=S256";

                    runOnUiThread(() -> {
                        Intent browser = new Intent(Intent.ACTION_VIEW, Uri.parse(authUrl));
                        browser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(browser);
                    });

                    Socket socket = server.accept();
                    String authCode = null;
                    String oauthError = null;
                    try {
                        BufferedReader in = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
                        String reqLine = in.readLine();
                        if (reqLine != null && reqLine.contains("?")) {
                            String query = reqLine.split(" ")[1];
                            query = query.substring(query.indexOf('?') + 1);
                            for (String pair : query.split("&")) {
                                String[] kv = pair.split("=", 2);
                                if (kv.length == 2) {
                                    String k = URLDecoder.decode(kv[0], "UTF-8");
                                    String v = URLDecoder.decode(kv[1], "UTF-8");
                                    if ("code".equals(k)) authCode = v;
                                    if ("error".equals(k)) oauthError = v;
                                }
                            }
                        }
                        boolean okPage = authCode != null;
                        String html = "<!DOCTYPE html><html lang=\"zh-Hant\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>LumiNote Pro</title></head><body style=\"font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#F5F5F7;margin:0\"><div style=\"background:#fff;padding:28px;border-radius:18px;text-align:center;box-shadow:0 8px 28px rgba(0,0,0,0.08);max-width:340px\"><div style=\"font-size:40px\">"
                                + (okPage ? "✅" : "⚠️")
                                + "</div><h2 style=\"margin:10px 0 6px\">"
                                + (okPage ? "Google 登入成功！" : "授權已取消")
                                + "</h2><p style=\"font-size:14px;color:#666\">請返回 <b>LumiNote Pro</b>，系統已自動開啟持續雲端備份。</p></div></body></html>";
                        byte[] htmlBytes = html.getBytes(StandardCharsets.UTF_8);
                        OutputStream out = socket.getOutputStream();
                        String header = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: " + htmlBytes.length + "\r\nConnection: close\r\n\r\n";
                        out.write(header.getBytes(StandardCharsets.US_ASCII));
                        out.write(htmlBytes);
                        out.flush();
                    } finally {
                        try { socket.close(); } catch (IOException ignored) {}
                        closeOAuthServer();
                    }

                    if (authCode == null) {
                        JSONObject fail = new JSONObject();
                        fail.put("ok", false);
                        fail.put("error", oauthError != null ? oauthError : "未收到 Google 授權碼");
                        notifyWebGoogleAuth(fail);
                        return;
                    }

                    Map<String, String> form = new HashMap<>();
                    form.put("code", authCode);
                    form.put("client_id", clientId);
                    if (clientSecret != null && !clientSecret.isEmpty()) {
                        form.put("client_secret", clientSecret);
                    }
                    form.put("code_verifier", codeVerifier);
                    form.put("redirect_uri", redirectUri);
                    form.put("grant_type", "authorization_code");

                    String tokenRespStr = httpPostForm("https://oauth2.googleapis.com/token", form);
                    JSONObject tokenJson = new JSONObject(tokenRespStr);
                    String accessToken = tokenJson.optString("access_token", "");
                    String refreshToken = tokenJson.optString("refresh_token", "");
                    long expiresIn = tokenJson.optLong("expires_in", 3600);
                    if (accessToken.isEmpty()) {
                        JSONObject fail = new JSONObject();
                        fail.put("ok", false);
                        fail.put("error", tokenJson.optString("error_description", "無法取得 Google 存取權杖"));
                        notifyWebGoogleAuth(fail);
                        return;
                    }

                    long expiresAt = System.currentTimeMillis() + (expiresIn - 120) * 1000L;
                    String email = "";
                    String name = "";
                    try {
                        JSONObject uJson = new JSONObject(httpGetAuth("https://www.googleapis.com/oauth2/v2/userinfo", accessToken));
                        email = uJson.optString("email", "");
                        name = uJson.optString("name", "");
                    } catch (Exception ignored) {}

                    SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
                    SharedPreferences.Editor ed = prefs.edit();
                    ed.putString("clientId", clientId);
                    ed.putString("clientSecret", clientSecret != null ? clientSecret : "");
                    ed.putString("accessToken", accessToken);
                    if (!refreshToken.isEmpty()) ed.putString("refreshToken", refreshToken);
                    ed.putLong("expiresAt", expiresAt);
                    ed.putString("email", email);
                    ed.putString("name", name);
                    ed.apply();

                    // Bring LumiNote Pro back to foreground
                    runOnUiThread(() -> {
                        Intent back = new Intent(MainActivity.this, MainActivity.class);
                        back.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                        startActivity(back);
                    });

                    JSONObject ok = new JSONObject();
                    ok.put("ok", true);
                    ok.put("accessToken", accessToken);
                    ok.put("expiresAt", expiresAt);
                    ok.put("email", email);
                    ok.put("name", name);
                    ok.put("hasRefreshToken", !prefs.getString("refreshToken", "").isEmpty());
                    notifyWebGoogleAuth(ok);
                } catch (Exception e) {
                    closeOAuthServer();
                    try {
                        JSONObject fail = new JSONObject();
                        fail.put("ok", false);
                        fail.put("error", e.getMessage() != null ? e.getMessage() : "Google 登入逾時或失敗");
                        notifyWebGoogleAuth(fail);
                    } catch (Exception ignored) {}
                }
            }).start();
        }

        @JavascriptInterface
        public String getGoogleAuthStatus() {
            try {
                SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
                String refresh = prefs.getString("refreshToken", "");
                String access = prefs.getString("accessToken", "");
                JSONObject obj = new JSONObject();
                obj.put("connected", !refresh.isEmpty() || !access.isEmpty());
                obj.put("hasRefreshToken", !refresh.isEmpty());
                obj.put("email", prefs.getString("email", ""));
                obj.put("name", prefs.getString("name", ""));
                return obj.toString();
            } catch (Exception e) {
                return "{\"connected\":false}";
            }
        }

        /**
         * Silently returns a valid Google OAuth access token, auto-refreshing via refresh_token forever.
         */
        @JavascriptInterface
        public String getFreshGoogleToken() {
            try {
                SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
                String accessToken = prefs.getString("accessToken", "");
                long expiresAt = prefs.getLong("expiresAt", 0);
                String email = prefs.getString("email", "");
                long now = System.currentTimeMillis();

                if (!accessToken.isEmpty() && expiresAt > now + 180000L) {
                    JSONObject ok = new JSONObject();
                    ok.put("accessToken", accessToken);
                    ok.put("expiresAt", expiresAt);
                    ok.put("email", email);
                    return ok.toString();
                }

                String refreshToken = prefs.getString("refreshToken", "");
                String clientId = prefs.getString("clientId", "");
                String clientSecret = prefs.getString("clientSecret", "");
                if (refreshToken.isEmpty() || clientId.isEmpty()) {
                    JSONObject err = new JSONObject();
                    err.put("error", "缺少永久續期權杖，請重新登入 Google 帳號");
                    return err.toString();
                }

                Map<String, String> form = new HashMap<>();
                form.put("client_id", clientId);
                if (!clientSecret.isEmpty()) form.put("client_secret", clientSecret);
                form.put("refresh_token", refreshToken);
                form.put("grant_type", "refresh_token");

                String respStr = httpPostForm("https://oauth2.googleapis.com/token", form);
                JSONObject json = new JSONObject(respStr);
                String newAccess = json.optString("access_token", "");
                long expiresIn = json.optLong("expires_in", 3600);
                if (newAccess.isEmpty()) {
                    JSONObject err = new JSONObject();
                    err.put("error", json.optString("error_description", "自動續期失敗，請重新登入 Google"));
                    return err.toString();
                }

                long newExpiresAt = now + (expiresIn - 120) * 1000L;
                prefs.edit()
                        .putString("accessToken", newAccess)
                        .putLong("expiresAt", newExpiresAt)
                        .apply();

                JSONObject ok = new JSONObject();
                ok.put("accessToken", newAccess);
                ok.put("expiresAt", newExpiresAt);
                ok.put("email", email);
                return ok.toString();
            } catch (Exception e) {
                return "{\"error\":\"" + (e.getMessage() != null ? e.getMessage().replace("\"", "'") : "續期錯誤") + "\"}";
            }
        }

        @JavascriptInterface
        public void signOutGoogle() {
            getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit().clear().apply();
        }
    }
}
