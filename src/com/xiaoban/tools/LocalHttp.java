package com.xiaoban.tools;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import com.xiaoban.tools.CommandScheduler.Status;

final class LocalHttp {
    private static final String API = "http://127.0.0.1:9999";
    private LocalHttp() {}

    static String read(InputStream in, int limit) throws IOException {
        try (InputStream stream = in) {
            ByteArrayOutputStream dst = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = stream.read(buf)) > 0) {
                if (dst.size() + n > limit) throw new IOException("Response too long");
                dst.write(buf, 0, n);
            }
            return new String(dst.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static HttpURLConnection open(String path, String token, int timeout) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(API + path).openConnection();
        c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);
        c.setConnectTimeout(3000);
        c.setReadTimeout(timeout);
        c.setRequestProperty("X-Token", token);
        return c;
    }

    static String config(String token) throws IOException {
        HttpURLConnection c = open("/file/tools-config.json", token, 8000);
        try {
            if (c.getResponseCode() != 200) throw new IOException("Config unavailable");
            return read(c.getInputStream(), 512 * 1024);
        } finally { c.disconnect(); }
    }

    private static final class HttpError extends IOException {
        final int code;
        HttpError(int code) { super("HTTP " + code); this.code = code; }
    }

    private static Status reached(int code) {
        if (code == 401 || code == 403) return Status.AUTH;
        return code >= 100 ? Status.COMMAND : Status.UNAVAILABLE;
    }

    // Only /run can establish readiness. A 404 on /ping still proves the HTTP server replied.
    static Status probe(String token) {
        try {
            String raw = post(token, "echo xb", CommandScheduler.Kind.PROBE);
            JSONObject reply = new JSONObject(raw);
            return Integer.valueOf(0).equals(reply.opt("code")) && "xb".equals(reply.optString("out").trim())
                    ? Status.READY : Status.COMMAND;
        } catch (HttpError http) {
            return reached(http.code);
        } catch (org.json.JSONException invalid) {
            return Status.COMMAND;
        } catch (ConnectException refused) {
            return Status.REFUSED;
        } catch (SocketTimeoutException timeout) {
            try {
                HttpURLConnection c = open("/ping", token, 800);
                try {
                    c.setConnectTimeout(800);
                    return reached(c.getResponseCode());
                } finally { c.disconnect(); }
            } catch (ConnectException refused) {
                return Status.REFUSED;
            } catch (SocketTimeoutException quiet) {
                return Status.TIMEOUT;
            } catch (IOException unknown) {
                return Status.UNAVAILABLE;
            }
        } catch (Exception unknown) {
            return Status.UNAVAILABLE;
        }
    }

    // Manual comparisons only. No command, authentication header or response body crosses ports.
    static String peers() throws Exception {
        return new JSONObject().put("agent", peer("http://127.0.0.1:7912/ping"))
                .put("images", peer("http://127.0.0.1:8420/s/kaixin.png")).toString();
    }

    private static String peer(String url) {
        try {
            HttpURLConnection c = (HttpURLConnection)new URL(url).openConnection();
            try {
                c.setInstanceFollowRedirects(false);
                c.setUseCaches(false);
                c.setConnectTimeout(800);
                c.setReadTimeout(800);
                int code = c.getResponseCode();
                return code >= 100 ? String.valueOf(code) : "unknown";
            } finally { c.disconnect(); }
        } catch (SocketTimeoutException timeout) { return "timeout"; }
        catch (ConnectException refused) { return "refused"; }
        catch (IOException unknown) { return "unknown"; }
    }

    static String post(String token, String cmd, CommandScheduler.Kind kind) throws Exception {
        HttpURLConnection c = open("/run", token, kind.readMs);
        try {
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            byte[] body = new JSONObject().put("cmd", cmd).put("timeout", kind.seconds)
                    .toString().getBytes(StandardCharsets.UTF_8);
            c.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = c.getOutputStream()) { out.write(body); }
            int code = c.getResponseCode();
            if (code < 200 || code >= 300) throw new HttpError(code);
            return read(c.getInputStream(), kind == CommandScheduler.Kind.PROBE ? 8192 : 4 * 1024 * 1024);
        } finally { c.disconnect(); }
    }
}
