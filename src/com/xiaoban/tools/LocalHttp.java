package com.xiaoban.tools;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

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
            if (code < 200 || code >= 300) throw new IOException("HTTP " + code);
            return read(c.getInputStream(), kind == CommandScheduler.Kind.PROBE ? 8192 : 4 * 1024 * 1024);
        } finally { c.disconnect(); }
    }
}
