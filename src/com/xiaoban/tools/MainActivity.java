package com.xiaoban.tools;

import android.app.Activity;
import android.app.AppOpsManager;
import android.app.usage.UsageStats;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Bundle;
import android.net.Uri;
import android.os.UserManager;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.RejectedExecutionException;

/** Local-only UI. Settings, usage access and the Termux bridge have separate lifetimes. */
public class MainActivity extends Activity {
    private static final DeviceGate WRITES = new DeviceGate();
    private final Object owner = new Object();
    private static final String ENTRY = "file:///android_asset/index.html";
    private static final String PREFS = "xb_tools";
    private static final String TOKEN = "xb7f3a9c2e";

    private WebView wv;
    private volatile boolean closed;
    private SceneFile snapshots;
    private static ExecutorService workers(int count, int limit) {
        return new ThreadPoolExecutor(count, count, 30, TimeUnit.SECONDS, new ArrayBlockingQueue<Runnable>(limit));
    }
    private final ExecutorService pool = workers(3, 24);
    private final ExecutorService info = workers(2, 8);
    private final ExecutorService changes = workers(1, 2);
    private final ExecutorService timePool = workers(1, 4);

    static boolean commandReady() {
        try {
            JSONObject reply = new JSONObject(LocalHttp.post(TOKEN, "echo xb", true));
            return reply.getInt("code") == 0 && "xb".equals(reply.optString("out").trim());
        } catch (Exception e) { return false; }
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        snapshots = new SceneFile(getFilesDir());
        wv = new WebView(this);
        wv.setBackgroundColor(Color.parseColor("#0a0c12"));
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setBlockNetworkLoads(true);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        wv.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return true; // openUrl handles explicit taps in the system browser.
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                String u = req.getUrl().toString();
                if (ENTRY.equals(u) || u.matches("file:///android_asset/(js/[a-z0-9-]+[.]js|css/app[.]css)")) return null;
                return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
            }
        });
        s.setTextZoom(100);
        s.setSupportZoom(false);
        wv.setWebChromeClient(new WebChromeClient());
        wv.setVerticalScrollBarEnabled(false);
        wv.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        wv.addJavascriptInterface(new Bridge(), "Native");
        setContentView(wv);
        wv.loadUrl(ENTRY);

        // 通知权限（Android 13+ 才有这一项）
        if (android.os.Build.VERSION.SDK_INT >= 33
                && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != 0) {
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 9);
        }
        if (getSharedPreferences(PREFS, 0).getBoolean("guardian", true)) startGuardian();
        if (TimeService.isEnabled(this)) TimeService.start(this);
    }

    private void startGuardian() {
        Intent it = new Intent(this, GuardianService.class);
        try { startForegroundService(it); }
        catch (RuntimeException e) {
            getSharedPreferences(PREFS, 0).edit().putBoolean("guardian", false).apply();
            runOnUiThread(() -> android.widget.Toast.makeText(this, "守护启动失败，请检查后台运行权限", android.widget.Toast.LENGTH_LONG).show());
        }
    }

    private void stopGuardian() {
        stopService(new Intent(this, GuardianService.class));
    }

    public class Bridge {
        @JavascriptInterface public void requestInfo(String kind, String id) {
            if (closed) return;
            try {
                info.execute(() -> {
                    if (closed) return;
                    String output;
                    try {
                        if ("config".equals(kind)) output = LocalHttp.config(TOKEN);
                        else if ("usageWeek".equals(kind)) output = usageWeek();
                        else if ("apps".equals(kind)) output = apps();
                        else output = "";
                    } catch (Exception e) { output = ""; }
                    respond("__info", id, output);
                });
            } catch (RejectedExecutionException full) { respond("__info", id, ""); }
        }

        @JavascriptInterface public void openUsageSettings() {
            runOnUiThread(() -> {
                if (closed) return;
                try { startActivity(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)); }
                catch (RuntimeException e) {
                    android.widget.Toast.makeText(MainActivity.this, "请在系统设置中查找使用情况访问", android.widget.Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface public boolean milletOn() {
            return getSharedPreferences(PREFS, 0).getBoolean("millet", false);
        }
        @JavascriptInterface public String milletStatus() {
            return getSharedPreferences(PREFS, 0).getString("milletStatus","等待检查");
        }
        @JavascriptInterface public void setMillet(boolean on) {
            getSharedPreferences(PREFS, 0).edit().putBoolean("millet", on).remove("milletStatus").apply();
        }

        @JavascriptInterface
        public boolean guardianOn() {
            return getSharedPreferences(PREFS, 0).getBoolean("guardian", true);
        }

        @JavascriptInterface
        public void setGuardian(boolean on) {
            getSharedPreferences(PREFS, 0).edit().putBoolean("guardian", on).apply();
            if (on) startGuardian();
            else stopGuardian();
        }

        @JavascriptInterface public boolean beginWrite() {
            synchronized (WRITES) {
                UserManager users = getSystemService(UserManager.class);
                return !closed && users != null && users.isSystemUser() && WRITES.begin(owner);
            }
        }
        @JavascriptInterface public void endWrite() { WRITES.end(owner); }
        @JavascriptInterface public String loadSceneSnapshot() { return snapshots.load(); }
        @JavascriptInterface public String updateSceneSnapshot(String expected, String next) {
            synchronized (WRITES) {
                if (closed || !WRITES.owns(owner)) return "err:busy";
                return snapshots.change(expected, next);
            }
        }

        @JavascriptInterface public void openUrl(String url) {
            if (url == null) return;
            final Uri uri = Uri.parse(url);
            if (!("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))
                    || uri.getHost() == null || uri.getHost().isEmpty() || uri.getUserInfo() != null) return;
            runOnUiThread(() -> {
                if (closed) return;
                try { startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)); }
                catch (RuntimeException e) {
                    android.widget.Toast.makeText(MainActivity.this, "打不开这个网址", android.widget.Toast.LENGTH_SHORT).show();
                }
            });
        }

        /** 打开一个 App（服务体检卡的「打开 Termux」用） */
        @JavascriptInterface
        public void openApp(final String pkg) {
            if (!"com.termux".equals(pkg) || closed) return;
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        Intent it = getPackageManager().getLaunchIntentForPackage(pkg);
                        if (it == null) {
                            android.widget.Toast.makeText(MainActivity.this, "没装这个 App", android.widget.Toast.LENGTH_SHORT).show();
                            return;
                        }
                        it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(it);
                    } catch (Exception e) {
                        android.widget.Toast.makeText(MainActivity.this, "打不开这个 App", android.widget.Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        /** 最近 7 天屏幕使用时间（要「使用情况访问」权限） */
        private String usageWeek() {
            try {
                AppOpsManager aom = (AppOpsManager) getSystemService(Context.APP_OPS_SERVICE);
                if (aom != null) {
                    int mode = aom.checkOpNoThrow("android:get_usage_stats",
                            android.os.Process.myUid(), getPackageName());
                    if (mode != AppOpsManager.MODE_ALLOWED) return "{\"error\":\"no_permission\"}";
                }
                UsageStatsManager usm = (UsageStatsManager) getSystemService(Context.USAGE_STATS_SERVICE);
                if (usm == null) return "{\"error\":\"no_service\"}";
                PackageManager pm = getPackageManager();
                SimpleDateFormat fmt = new SimpleDateFormat("MM-dd", Locale.CHINA);
                JSONArray days = new JSONArray();
                Calendar cal = Calendar.getInstance();
                cal.set(Calendar.HOUR_OF_DAY, 0);
                cal.set(Calendar.MINUTE, 0);
                cal.set(Calendar.SECOND, 0);
                cal.set(Calendar.MILLISECOND, 0);
                cal.add(Calendar.DAY_OF_YEAR, -6);
                for (int d = 6; d >= 0; d--) {
                    long start = cal.getTimeInMillis();
                    cal.add(Calendar.DAY_OF_YEAR, 1);
                    long end = Math.min(cal.getTimeInMillis(), System.currentTimeMillis());
                    List<UsageStats> list = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, start, end);
                    HashMap<String, Long> by = new HashMap<String, Long>();
                    if (list != null) {
                        for (UsageStats st : list) {
                            long ms = st.getTotalTimeInForeground();
                            if (ms <= 0) continue;
                            String pk = st.getPackageName();
                            if (pk == null) continue;
                            if (pk.equals(getPackageName())) continue;
                            if (pk.equals("com.miui.home") || pk.equals("com.android.systemui")) continue;
                            Long old = by.get(pk);
                            by.put(pk, (old == null ? 0L : old) + ms);
                        }
                    }
                    long total = 0;
                    for (Long v : by.values()) total += v;
                    ArrayList<Map.Entry<String, Long>> arr =
                            new ArrayList<Map.Entry<String, Long>>(by.entrySet());
                    Collections.sort(arr, new Comparator<Map.Entry<String, Long>>() {
                        public int compare(Map.Entry<String, Long> a, Map.Entry<String, Long> b) {
                            return b.getValue().compareTo(a.getValue());
                        }
                    });
                    JSONArray top = new JSONArray();
                    for (int i = 0; i < arr.size() && i < 3; i++) {
                        String pk = arr.get(i).getKey();
                        String label = pk;
                        try {
                            ApplicationInfo ai = pm.getApplicationInfo(pk, 0);
                            label = pm.getApplicationLabel(ai).toString();
                        } catch (Exception ignored) {
                        }
                        JSONArray item = new JSONArray();
                        item.put(label);
                        item.put(arr.get(i).getValue());
                        top.put(item);
                    }
                    JSONObject day = new JSONObject();
                    day.put("d", fmt.format(new java.util.Date(start)));
                    day.put("t", total);
                    day.put("top", top);
                    days.put(day);
                }
                JSONObject out = new JSONObject();
                out.put("days", days);
                return out.toString();
            } catch (Exception e) {
                return "{\"error\":\"fail\"}";
            }
        }

        /** 已安装并且有启动图标的应用，给「添加应用」用 */
        private String apps() {
            PackageManager pm = getPackageManager();
            JSONArray arr = new JSONArray();
            try {
                List<ApplicationInfo> list = pm.getInstalledApplications(PackageManager.GET_META_DATA);
                for (ApplicationInfo ai : list) {
                    if (pm.getLaunchIntentForPackage(ai.packageName) == null) continue;
                    JSONObject o = new JSONObject();
                    o.put("pkg", ai.packageName);
                    o.put("label", pm.getApplicationLabel(ai).toString());
                    arr.put(o);
                }
            } catch (Exception ignored) {
            }
            return arr.toString();
        }

        @JavascriptInterface public void run(String cmd, String id) { submit(cmd, id, false); }
        @JavascriptInterface public void runWrite(String cmd, String id) { submit(cmd, id, true); }

        /** 使用时光机：op = state | day | setEnabled | setExcluded | collect | clear | export | icons */
        @JavascriptInterface public void timeRequest(String op, String arg, String id) {
            if (closed || op == null || id == null) return;
            try {
                timePool.execute(() -> {
                    if (closed) return;
                    String value;
                    try { value = TimeApi.handle(MainActivity.this, op, arg == null ? "" : arg); }
                    catch (Throwable t) { value = "{\"e\":\"fail\"}"; }
                    respond("__tr", id, value);
                });
            } catch (RejectedExecutionException full) {
                respond("__tr", id, "{\"e\":\"busy\"}");
            }
        }
    }

    private void submit(String cmd, String id, boolean write) {
        if (closed) return;
        if (cmd == null || cmd.isEmpty() || cmd.length() > 262144 || (write && !WRITES.submitted(owner))) {
            respond("__sh", id, "{\"code\":-1,\"out\":\"\",\"err\":\"rejected\"}");
            return;
        }
        try {
            (write ? changes : pool).execute(() -> {
                String result;
                try {
                    if (closed) return;
                    // If the foreground Android user changed after the last read, do not mutate user 0.
                    String request = write ? "[ \"$(am get-current-user)\" = 0 ] || exit 125\n" + cmd : cmd;
                    result = LocalHttp.post(TOKEN, request, "echo xb".equals(cmd));
                } catch (Exception e) {
                    result = "{\"code\":-1,\"out\":\"\",\"err\":\"outcome_unknown\"}";
                } finally { if (write) WRITES.finished(owner); }
                respond("__sh", id, result);
            });
        } catch (RejectedExecutionException e) {
            if (write) WRITES.finished(owner);
            respond("__sh", id, "{\"code\":-1,\"out\":\"\",\"err\":\"busy\"}");
        }
    }

    private void respond(String handler, String id, String value) {
        if (closed || id == null) return;
        runOnUiThread(() -> {
            if (closed || wv == null || !ENTRY.equals(wv.getUrl())) return;
            wv.evaluateJavascript("window." + handler + "(" + JSONObject.quote(id) + "," + JSONObject.quote(value) + ")", null);
        });
    }

    @Override protected void onDestroy() {
        synchronized (WRITES) { closed = true; WRITES.end(owner); }
        pool.shutdownNow();
        info.shutdownNow();
        timePool.shutdownNow();
        changes.shutdown(); // release the lease in finally, even if the Activity was closed.
        if (wv != null) {
            wv.removeJavascriptInterface("Native");
            wv.stopLoading();
            if (wv.getParent() instanceof android.view.ViewGroup)
                ((android.view.ViewGroup) wv.getParent()).removeView(wv);
            wv.destroy();
            wv = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (wv == null) { super.onBackPressed(); return; }
        /* 先问页面：子页面/非首页会自己返回上一级；首页返回 0 才退出 App */
        wv.evaluateJavascript("(window.__xbBack && window.__xbBack()) ? '1' : '0'",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (!"\"1\"".equals(value)) finish();
                    }
                });
    }
}
