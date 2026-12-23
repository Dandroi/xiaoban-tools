package com.xiaoban.tools;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import static com.xiaoban.tools.CommandScheduler.Kind.*;

/** Inspect the actual serialized request without opening a network socket or running a command. */
public final class LocalHttpTest {
    private static int total, responseCode = 200;
    private static Mock last;

    private static final class Mock extends HttpURLConnection {
        final ByteArrayOutputStream body = new ByteArrayOutputStream();
        boolean closed;
        Mock(URL url) { super(url); }
        public void connect() {}
        public boolean usingProxy() { return false; }
        public void disconnect() { closed = true; }
        public int getResponseCode() { return LocalHttpTest.responseCode; }
        public OutputStream getOutputStream() { return body; }
        public InputStream getInputStream() {
            return new ByteArrayInputStream("{\"code\":0,\"out\":\"xb\"}".getBytes(StandardCharsets.UTF_8));
        }
    }

    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
        System.out.println("  ✓ " + label);
        total++;
    }

    private static void verify(CommandScheduler.Kind kind, int seconds, int ms) throws Exception {
        String raw = LocalHttp.post("fixture", "test input", kind);
        JSONObject reply = new JSONObject(raw);
        JSONObject request = new JSONObject(last.body.toString("UTF-8"));
        check(request.getInt("timeout")==seconds && last.getReadTimeout()==ms &&
              last.getConnectTimeout()==3000, kind + " 发送超时与本机读取超时");
        check("POST".equals(last.getRequestMethod()) && "/run".equals(last.getURL().getPath()) &&
              "fixture".equals(last.getRequestProperty("X-Token")) &&
              !last.getInstanceFollowRedirects() && last.closed && "test input".equals(request.getString("cmd")) &&
              Integer.valueOf(0).equals(reply.opt("code")), kind + " 请求格式、响应、连接关闭");
    }

    public static void main(String[] args) throws Exception {
        URL.setURLStreamHandlerFactory(protocol -> "http".equals(protocol) ? new URLStreamHandler() {
            protected URLConnection openConnection(URL url) {
                last = new Mock(url);
                return last;
            }
        } : null);
        verify(PROBE,3,4500);
        verify(SUMMARY,17,20000);
        verify(COMMAND,120,150000);
        verify(WRITE,120,150000);
        responseCode = 503;
        boolean error = false;
        try { LocalHttp.post("fixture","test input",SUMMARY); }
        catch (IOException e) { error = true; }
        check(error && last.closed, "503 不作为成功响应，抛错后释放连接");
        System.out.println("HTTP 检查通过 " + total);
    }
}
