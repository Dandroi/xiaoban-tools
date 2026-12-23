package com.xiaoban.tools;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.IBinder;

import android.content.SharedPreferences;
import android.os.Build;
import android.os.SystemClock;
import android.os.UserManager;
import android.provider.Settings;

/** Notifications track command readiness. ROM-specific maintenance is explicitly opt-in. */
public class GuardianService extends Service {
    private static final String CH = "guardian";
    private static final int NID = 1001;
    private static final long PERIOD = 40000L;
    private static final String MILLET = "MILLET_NO_RESTRICT_APP";
    private final GuardPolicy policy = new GuardPolicy();
    private volatile boolean running = true;
    private Thread worker;

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationChannel ch = new NotificationChannel(CH, "小斑守护", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.createNotificationChannel(ch);
        startForeground(NID, build("正在守护", "盯着手机上的小斑服务"));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!getSharedPreferences("xb_tools",0).getBoolean("guardian",true)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (worker == null || !worker.isAlive()) {
            running = true;
            worker = new Thread(new Runnable() {
                public void run() { loop(); }
            });
            worker.start();
        }
        return START_STICKY;
    }

    private void loop() {
        SharedPreferences prefs = getSharedPreferences("xb_tools",0);
        while (running && prefs.getBoolean("guardian",true)) {
            if (policy.maintenanceDue(SystemClock.elapsedRealtime(), prefs.getBoolean("millet",false)))
                checkMillet(prefs);
            String change = policy.probe(MainActivity.commandReady());
            if (!running) break;
            if ("ready".equals(change)) update("命令服务正常", "本机命令已验证");
            if ("checking".equals(change)) update("命令暂时没响应", "下一轮再确认");
            if ("down".equals(change)) update("命令服务不可用", "请检查 Termux 和本机命令服务");
            try { Thread.sleep(PERIOD); } catch (InterruptedException e) { break; }
        }
    }

    private void checkMillet(SharedPreferences prefs) {
        String status = "当前系统不支持";
        try {
            UserManager users = getSystemService(UserManager.class);
            if ("xiaomi".equalsIgnoreCase(Build.MANUFACTURER) && users != null && users.isSystemUser()) {
                String old = Settings.System.getString(getContentResolver(), MILLET);
                String next = GuardPolicy.normalize(old);
                status = "名单缺失或格式未知，请检查 Termux 后台省电设置";
                if (next != null) {
                    status = "名单正常";
                    if (!next.equals(old) && running && prefs.getBoolean("millet",false) && prefs.getBoolean("guardian",true)) {
                        status = "名单已变化，等待下次核对";
                        if (old.equals(Settings.System.getString(getContentResolver(),MILLET))) {
                            boolean ok = Settings.System.putString(getContentResolver(),MILLET,next);
                            status = ok && next.equals(Settings.System.getString(getContentResolver(),MILLET)) ?
                                    "已维护并核对" : "维护未生效";
                        }
                    }
                }
            }
        } catch (RuntimeException e) { status = "无权限或系统限制"; }
        if (running && prefs.getBoolean("millet",false)) prefs.edit().putString("milletStatus",status).apply();
    }

    private Notification build(String title, String text) {
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CH)
                .setContentTitle(title)
                .setContentText(text)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentIntent(pi)
                .setOngoing(true)
                .setShowWhen(false)
                .build();
    }

    private void update(String title, String text) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(NID, build(title, text));
    }

    @Override
    public void onDestroy() {
        running = false;
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
