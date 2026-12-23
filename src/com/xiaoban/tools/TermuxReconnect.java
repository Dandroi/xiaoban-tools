package com.xiaoban.tools;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ComponentName;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.SystemClock;
import android.provider.Settings;
import android.widget.Toast;
import com.xiaoban.tools.CommandScheduler.Status;

/** Optional foreground-only recovery. No path, arguments or Intent extras come from the WebView. */
final class TermuxReconnect {
    private static final String TERMUX = "com.termux";
    private static final String PERMISSION = "com.termux.permission.RUN_COMMAND";
    private static final String PREF = "recover_termux";
    private static final ComponentName SERVICE = new ComponentName(TERMUX, "com.termux.app.RunCommandService");
    private static final ReconnectPolicy POLICY = new ReconnectPolicy();
    static final int REQUEST = 132;

    private final Activity activity;
    private final SharedPreferences prefs;
    private final Runnable refresh;
    private AlertDialog prompt;
    private volatile boolean resumed, focused;
    private volatile int generation;

    TermuxReconnect(Activity activity, SharedPreferences prefs, Runnable refresh) {
        this.activity = activity;
        this.prefs = prefs;
        this.refresh = refresh;
    }

    void resume(boolean visible) {
        resumed = visible;
        if (!visible) generation++;
    }
    void focus(boolean hasFocus) { focused = hasFocus; }
    void destroy() {
        resume(false);
        if (prompt != null) prompt.dismiss();
    }

    static void observedReady() { POLICY.reset(); }

    int session() { return generation; }
    private boolean active(int session) { return resumed && focused && session == generation; }
    private boolean granted() { return activity.checkSelfPermission(PERMISSION) == PackageManager.PERMISSION_GRANTED; }
    private boolean enabled() { return prefs.getBoolean(PREF, false); }

    String state() {
        if (enabled()) return granted() ? "on" : "revoked";
        return granted() ? "off_granted" : "off";
    }

    String after(Status status, int session, DeviceGate writes) {
        boolean allow = status == Status.TIMEOUT && enabled();
        return POLICY.after(status, active(session), allow, allow && granted(), writes.busy(),
                SystemClock.elapsedRealtime(), () -> {
                    PackageManager pm = activity.getPackageManager();
                    ApplicationInfo app = pm.getApplicationInfo(TERMUX, 0);
                    if ((app.flags & ApplicationInfo.FLAG_STOPPED) != 0) return "stopped";
                    if (!app.enabled || !pm.getServiceInfo(SERVICE, 0).enabled) return "blocked";
                    if (!active(session) || !enabled() || !granted() || writes.busy()) return "blocked";
                    return SERVICE.equals(activity.startService(wakeRequest())) ? "reconnecting" : "blocked";
                });
    }

    static Intent wakeRequest() {
        return new Intent("com.termux.RUN_COMMAND").setComponent(SERVICE)
                .putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/usr/bin/true")
                .putExtra("com.termux.RUN_COMMAND_BACKGROUND", true);
    }

    private void message(String text) {
        Toast.makeText(activity, text, Toast.LENGTH_LONG).show();
    }

    void details(boolean self) {
        if (!resumed) return;
        try {
            String pkg = self ? activity.getPackageName() : TERMUX;
            activity.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + pkg)));
        } catch (RuntimeException e) { message("请在系统设置中打开应用详情"); }
    }

    private void save(boolean on) {
        prefs.edit().putBoolean(PREF, on).apply();
        POLICY.reset();
        refresh.run();
    }

    void permissionResult(String[] names, int[] results) {
        if (names.length == 1 && PERMISSION.equals(names[0]) && results.length == 1
                && results[0] == PackageManager.PERMISSION_GRANTED && granted()) {
            save(true);
        } else {
            save(false);
            message("未开启自动唤醒。可在小斑工具的应用权限中检查 Termux 授权");
        }
    }

    void configure() {
        if (!resumed || !focused || prompt != null || activity.isFinishing()) return;
        if (enabled()) { save(false); message("已关闭唤醒。系统授权可在小斑工具的应用权限中撤销"); return; }
        try {
            activity.getPackageManager().getServiceInfo(SERVICE, 0);
            prompt = new AlertDialog.Builder(activity)
                    .setTitle("允许尝试唤醒 Termux？")
                    .setMessage("仅在小斑工具位于前台、命令和 HTTP 检查都超时时，向 Termux 发送一次后台空操作 true，不打开终端窗口。\n\n"
                            + "授权本身允许执行任意 Termux 命令。还需你在 Termux 的 ~/.termux/termux.properties 中允许 allow-external-apps=true，这也会影响其他已获授权的应用。请先确认信任这些应用。\n\n"
                            + "小斑工具不会替你修改该文件。取消后仍可手动重试。")
                    .setPositiveButton("同意并继续", (dialog, which) -> {
                        if (!resumed || activity.isFinishing()) return;
                        if (granted()) save(true);
                        else try { activity.requestPermissions(new String[]{PERMISSION}, REQUEST); }
                        catch (RuntimeException unavailable) { message("无法申请权限，请检查小斑工具的应用权限"); }
                    })
                    .setNegativeButton("取消", null)
                    .setOnDismissListener(d -> prompt = null)
                    .show();
        } catch (Exception unavailable) { message("请确认已安装支持 RUN_COMMAND 的 Termux"); }
    }
}
