package com.xiaoban.tools;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import com.xiaoban.tools.CommandScheduler.Status;
import static com.xiaoban.tools.CommandScheduler.Kind.*;

/** Inspect the actual serialized request without opening a network socket or running a command. */
public final class LocalHttpTest {
    private static int total, responseCode = 200;
    private static Mock last;
    private static final String OK = "{\"code\":0,\"out\":\"xb\"}";
    private static String reply = OK;
    private static int pingCode = 200;
    private static final java.util.List<Mock> requests = new java.util.ArrayList<>();

    private static final class Mock extends HttpURLConnection {
        final ByteArrayOutputStream body = new ByteArrayOutputStream();
        boolean closed;
        Mock(URL url) { super(url); }
        public void connect() {}
        public boolean usingProxy() { return false; }
        public void disconnect() { closed = true; }
        public int getResponseCode() throws IOException {
            int code = "/run".equals(url.getPath()) ? LocalHttpTest.responseCode : pingCode;
            if (code == -2) throw new SocketTimeoutException();
            if (code == -3) throw new ConnectException();
            if (code == -4) throw new IOException();
            return code;
        }
        public OutputStream getOutputStream() { return body; }
        public InputStream getInputStream() {
            return new ByteArrayInputStream(reply.getBytes(StandardCharsets.UTF_8));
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
                requests.add(last);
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
        requests.clear();
        responseCode = 200;
        check(LocalHttp.probe("fixture")==Status.READY && requests.size()==1 &&
              "echo xb".equals(new JSONObject(last.body.toString("UTF-8")).opt("cmd")), "真实检查只提交一次固定命令");
        for (String bad : new String[]{"{", "{\"code\":\"0\",\"out\":\"xb\"}", "{\"code\":0,\"out\":\"wrong\"}",
                                      "{\"code\":1,\"out\":\"xb\"}"}) {
            reply=bad;
            check(LocalHttp.probe("fixture")==Status.COMMAND, "响应格式或命令结果不对时保持离线");
        }
        reply=OK;
        for (int code : new int[]{401,403,503,-3,-4}) {
            responseCode=code;
            int old=requests.size();
            Status expected=code==503?Status.COMMAND:code==-3?Status.REFUSED:code==-4?Status.UNAVAILABLE:Status.AUTH;
            check(LocalHttp.probe("fixture")==expected && requests.size()==old+1 && last.closed,
                  "非超时错误不尝试唤醒或重复探测 " + code);
        }
        responseCode=-2;
        for (int code : new int[]{200,404,401,-2,-3,-4}) {
            pingCode=code;
            int old=requests.size();
            Status expected=code==-2?Status.TIMEOUT:code==-3?Status.REFUSED:code==-4?Status.UNAVAILABLE:
                    code==401?Status.AUTH:Status.COMMAND;
            check(LocalHttp.probe("fixture")==expected && requests.size()==old+2 && last.closed &&
                    "GET".equals(last.getRequestMethod()) && "/ping".equals(last.getURL().getPath()) &&
                    last.getReadTimeout()==800 && last.getConnectTimeout()==800 &&
                    "fixture".equals(last.getRequestProperty("X-Token")) && !last.getInstanceFollowRedirects(),
                    "命令超时后直接检查 HTTP，探活结果不能当作命令成功 " + code);
        }
        check(requests.stream().allMatch(c -> c.closed), "所有错误分支都释放连接");
        requests.clear();
        pingCode=204;
        JSONObject peer = new JSONObject(LocalHttp.peers());
        check(requests.size()==2 && requests.get(0).getURL().getPort()==7912 && last.getURL().getPort()==8420 &&
              "204".equals(peer.opt("agent")) && "204".equals(peer.opt("images")) &&
              requests.stream().allMatch(c -> c.closed && "127.0.0.1".equals(c.getURL().getHost()) &&
                      c.getRequestProperty("X-Token")==null && !c.getInstanceFollowRedirects() &&
                      "GET".equals(c.getRequestMethod()) && c.body.size()==0), "对照检查直接只读本机，不转发验证头");
        pingCode=-2;
        check("timeout".equals(new JSONObject(LocalHttp.peers()).opt("images")), "独立服务探测也区分超时");
        System.out.println("HTTP 检查通过 " + total);
    }
}
