package com.xiaoban.tools;

import android.app.Activity;
import android.app.AlertDialog;
import android.util.Log;
import android.webkit.JsResult;
import com.xiaoban.tools.CommandScheduler.Kind;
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
    private AlertDialog question;
    private JsResult decision;
    private volatile boolean closed;
    private SceneFile snapshots;
    private final CommandScheduler commands = new CommandScheduler();
    private final ExecutorService info = CommandScheduler.workers(2, 8);
    private final ExecutorService timePool = CommandScheduler.workers(1, 4);
    private TermuxReconnect reconnect;
    private boolean returning;
    private static final CommandScheduler.Probe PROBE = new CommandScheduler.Probe(() -> LocalHttp.probe(TOKEN));
    static boolean commandReady() {
        if (PROBE.check() != CommandScheduler.Status.READY) return false;
        TermuxReconnect.observedReady();
        return true;
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        reconnect = new TermuxReconnect(this, getSharedPreferences(PREFS, 0),
                () -> notifyLink("settingsChanged"));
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
        wv.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                // Some WebView versions supply just the file origin for local dialogs.
                boolean local = ENTRY.equals(url) || "file://".equals(url) || "file:///".equals(url);
                if (closed || isFinishing() || view != wv || !local || !ENTRY.equals(view.getUrl()) || decision != null) {
                    result.cancel();
                    return true;
                }
                decision = result;
                try {
                    question = new AlertDialog.Builder(MainActivity.this)
                            .setTitle(R.string.app_name).setMessage(message)
                            .setPositiveButton("确认", (d, which) -> answer(result, true))
                            .setNegativeButton("取消", (d, which) -> answer(result, false))
                            .setOnCancelListener(d -> answer(result, false))
                            .setOnDismissListener(d -> answer(result, false))
                            .create();
                    question.show();
                } catch (RuntimeException unavailable) { answer(result, false); }
                return true;
            }
        });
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

    private void notifyLink(String event) {
        if (closed || wv == null || !ENTRY.equals(wv.getUrl())) return;
        wv.evaluateJavascript("window.XB && XB.link && XB.link." + event + "()", null);
    }

    @Override protected void onResume() {
        super.onResume();
        if (returning) PROBE.invalidate();
        reconnect.resume(true);
    }

    @Override protected void onPause() {
        reconnect.resume(false);
        returning = true;
        super.onPause();
    }

    @Override public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (reconnect == null) return;
        reconnect.focus(focus);
        if (focus && returning) {
            returning = false;
            notifyLink("returned");
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        super.onRequestPermissionsResult(code, names, results);
        if (!closed && code == TermuxReconnect.REQUEST) reconnect.permissionResult(names, results);
    }

    private void answer(JsResult result, boolean accepted) {
        if (decision != result || result == null) return;
        decision = null;
        question = null;
        if (accepted && !closed && !isFinishing()) result.confirm();
        else result.cancel();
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
        @JavascriptInterface public String reconnectState() { return reconnect.state(); }
        @JavascriptInterface public void configureReconnect() { runOnUiThread(reconnect::configure); }
        @JavascriptInterface public void openAppDetails(boolean self) {
            runOnUiThread(() -> reconnect.details(self));
        }

        @JavascriptInterface public void requestInfo(String kind, String id) {
            if (closed) return;
            try {
                info.execute(() -> {
                    if (closed) return;
                    String output;
                    try {
                        if ("config".equals(kind)) output = LocalHttp.config(TOKEN);
                        else if ("peers".equals(kind)) output = LocalHttp.peers();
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

        @JavascriptInterface public boolean suggestMillet() {
            android.content.SharedPreferences prefs = getSharedPreferences(PREFS, 0);
            if (prefs.contains("millet") || !"xiaomi".equalsIgnoreCase(android.os.Build.MANUFACTURER))
                return false;
            try {
                UserManager users = getSystemService(UserManager.class);
                android.content.pm.PackageInfo app = getPackageManager().getPackageInfo(getPackageName(), 0);
                boolean upgrade = app.firstInstallTime > 0 && app.firstInstallTime < app.lastUpdateTime;
                return GuardPolicy.suggestMillet(users != null && users.isSystemUser(), upgrade,
                        guardianOn(), prefs.contains("millet"));
            } catch (Exception unknown) { return false; }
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

        @JavascriptInterface public void run(String cmd, String id) {
            submit(cmd, id, "echo xb".equals(cmd) ? Kind.PROBE : Kind.COMMAND);
        }
        @JavascriptInterface public void query(String cmd, String id) { submit(cmd, id, Kind.SUMMARY); }
        @JavascriptInterface public void runWrite(String cmd, String id) { submit(cmd, id, Kind.WRITE); }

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

    private void submit(String cmd, String id, Kind kind) {
        if (closed) return;
        int session = reconnect.session();
        boolean write = kind == Kind.WRITE;
        if (cmd == null || cmd.isEmpty() || cmd.length() > 262144 || (write && !WRITES.submitted(owner))) {
            respond("__sh", id, "{\"code\":-1,\"out\":\"\",\"err\":\"rejected\"}");
            return;
        }
        Runnable busy = () -> {
            if (write) WRITES.finished(owner);
            if (!closed) Log.w("XbTools", kind + " queue busy");
            respond("__sh", id, "{\"code\":-1,\"out\":\"\",\"err\":\"busy\"}");
        };
        try {
            commands.execute(kind, () -> {
                String result;
                long start = System.nanoTime();
                try {
                    if (closed) return;
                    if (kind == Kind.PROBE) {
                        CommandScheduler.Status status = PROBE.check();
                        String reason = reconnect.after(status, session, WRITES);
                        result = status == CommandScheduler.Status.READY ? "{\"code\":0,\"out\":\"xb\"}" :
                                new JSONObject().put("code", -1).put("out", "").put("err", reason).toString();
                    } else {
                        String request = write ? "[ \"$(am get-current-user)\" = 0 ] || exit 125\n" + cmd : cmd;
                        result = LocalHttp.post(TOKEN, request, kind);
                    }
                } catch (Exception e) {
                    result = "{\"code\":-1,\"out\":\"\",\"err\":\"outcome_unknown\"}";
                } finally {
                    if (write) WRITES.finished(owner);
                    long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
                    // Never include commands, response bodies, credentials or exception messages.
                    if (ms >= 4000) Log.w("XbTools", kind + " took " + ms + " ms");
                }
                respond("__sh", id, result);
            }, busy);
        } catch (RejectedExecutionException e) { busy.run(); }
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
        reconnect.destroy();
        AlertDialog pending = question;
        answer(decision, false);
        if (pending != null) pending.dismiss();
        commands.close();
        info.shutdownNow();
        timePool.shutdownNow();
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
