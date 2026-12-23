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
import android.util.AtomicFile;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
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
import java.util.concurrent.Executors;

/**
 * 小斑工具 —— 界面是 WebView 里的网页，真正的 shell 活全交给 Termux 里的 cmdserver
 * （127.0.0.1:9999，shell 权限）。app 自己没有任何系统权限，所以按钮失效 = Termux 没跑。
 */
public class MainActivity extends Activity {

    private static final String API = "http://127.0.0.1:9999";
    private static final String PREFS = "xb_tools";
    private static final String TOKEN = "xb7f3a9c2e";

    private WebView wv;
    private final ExecutorService pool = Executors.newFixedThreadPool(3);

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        wv = new WebView(this);
        wv.setBackgroundColor(Color.parseColor("#0a0c12"));
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        wv.setWebChromeClient(new WebChromeClient());
        wv.setVerticalScrollBarEnabled(false);
        wv.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        wv.addJavascriptInterface(new Bridge(), "Native");
        setContentView(wv);
        wv.loadUrl("file:///android_asset/index.html");

        // 通知权限（Android 13+ 才有这一项）
        if (android.os.Build.VERSION.SDK_INT >= 33
                && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != 0) {
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 9);
        }
        if (getSharedPreferences(PREFS, 0).getBoolean("guardian", true)) startGuardian();
    }

    private void startGuardian() {
        Intent it = new Intent(this, GuardianService.class);
        if (android.os.Build.VERSION.SDK_INT >= 26) startForegroundService(it);
        else startService(it);
    }

    private void stopGuardian() {
        stopService(new Intent(this, GuardianService.class));
    }

    public class Bridge {
        /** 拉远程配置（小斑改了配置文件，app 打开即生效，不用重装） */
        @JavascriptInterface
        public String fetchConfig() {
            HttpURLConnection c = null;
            try {
                URL u = new URL(API + "/file/tools-config.json");
                c = (HttpURLConnection) u.openConnection();
                c.setConnectTimeout(3000);
                c.setReadTimeout(8000);
                c.setRequestProperty("X-Token", TOKEN);
                InputStream is = c.getInputStream();
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = is.read(buf)) > 0) bo.write(buf, 0, n);
                is.close();
                return new String(bo.toByteArray(), "UTF-8");
            } catch (Exception e) {
                return "";
            } finally {
                if (c != null) c.disconnect();
            }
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

        /* ---------- 场景事务快照：App 私有目录里一个固定文件，AtomicFile 原子写入 ----------
         * 不开放任意路径；save 返回 OK 时已经落盘。
         * load：state=none（没有）/ ok（text 是原文）/ corrupt（文件坏了，不能当没有）。 */
        private static final String SCENE_TXN = "scene_txn.json";

        @JavascriptInterface
        public String saveSceneSnapshot(String json) {
            if (json == null) return "err:empty";
            try {
                File f = new File(getFilesDir(), SCENE_TXN);
                AtomicFile af = new AtomicFile(f);
                FileOutputStream os = af.startWrite();
                try {
                    os.write(json.getBytes("UTF-8"));
                    af.finishWrite(os);
                } catch (Exception e) {
                    try { af.failWrite(os); } catch (Exception ignored) {}
                    return "err:" + e.getClass().getSimpleName() + ":" + e.getMessage();
                }
                return "ok";
            } catch (Exception e) {
                return "err:" + e.getClass().getSimpleName() + ":" + e.getMessage();
            }
        }

        @JavascriptInterface
        public String loadSceneSnapshot() {
            try {
                File f = new File(getFilesDir(), SCENE_TXN);
                if (!f.exists()) return "{\"state\":\"none\"}";
                AtomicFile af = new AtomicFile(f);
                byte[] b = af.readFully();
                JSONObject o = new JSONObject();
                o.put("state", "ok");
                o.put("text", new String(b, "UTF-8"));
                return o.toString();
            } catch (Exception e) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("state", "corrupt");
                    o.put("error", String.valueOf(e.getMessage()));
                    return o.toString();
                } catch (Exception e2) {
                    return "{\"state\":\"corrupt\"}";
                }
            }
        }

        @JavascriptInterface
        public String clearSceneSnapshot() {
            try {
                File f = new File(getFilesDir(), SCENE_TXN);
                if (f.exists() && !f.delete()) return "err:delete_failed";
                return "ok";
            } catch (Exception e) {
                return "err:" + e.getMessage();
            }
        }

        /** 用系统浏览器 / 对应 App 打开网址（充值页一键跳转） */
        @JavascriptInterface
        public void openUrl(final String url) {
            if (url == null || url.length() < 6) return;
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        Intent it = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url));
                        it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(it);
                    } catch (Exception e) {
                        android.widget.Toast.makeText(MainActivity.this, "打不开这个网址", android.widget.Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        /** 打开一个 App（服务体检卡的「打开 Termux」用） */
        @JavascriptInterface
        public void openApp(final String pkg) {
            if (pkg == null) return;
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
        @JavascriptInterface
        public String usageWeek() {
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
                long today = cal.getTimeInMillis();
                long DAY = 86400000L;
                for (int d = 6; d >= 0; d--) {
                    long start = today - d * DAY;
                    long end = start + DAY;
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
        @JavascriptInterface
        public String apps() {            PackageManager pm = getPackageManager();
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

        /** 异步执行一条手机命令，跑完回调 window.__sh(id, json) */
        @JavascriptInterface
        public void run(final String cmd, final String cbId) {
            pool.execute(new Runnable() {
                public void run() {
                    String res;
                    try {
                        res = post(cmd);
                    } catch (Exception e) {
                        try {
                            JSONObject err = new JSONObject();
                            err.put("code", -1);
                            err.put("out", "");
                            err.put("err", e.getClass().getSimpleName() + ": " + e.getMessage());
                            res = err.toString();
                        } catch (Exception e2) {
                            res = "{\"code\":-1,\"out\":\"\",\"err\":\"encode\"}";
                        }
                    }
                    final String out = res;
                    runOnUiThread(new Runnable() {
                        public void run() {
                            wv.evaluateJavascript(
                                    "window.__sh(" + JSONObject.quote(cbId) + "," + JSONObject.quote(out) + ")",
                                    null);
                        }
                    });
                }
            });
        }
    }

    private String post(String cmd) throws Exception {
        URL url = new URL(API + "/run");
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setRequestMethod("POST");
        c.setConnectTimeout(4000);
        c.setReadTimeout(150000);
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        c.setRequestProperty("X-Token", TOKEN);
        JSONObject body = new JSONObject();
        body.put("cmd", cmd);
        body.put("timeout", 120);
        OutputStream os = c.getOutputStream();
        os.write(body.toString().getBytes("UTF-8"));
        os.close();
        int code = c.getResponseCode();
        InputStream is = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) bo.write(buf, 0, n);
        is.close();
        return new String(bo.toByteArray(), "UTF-8");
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
