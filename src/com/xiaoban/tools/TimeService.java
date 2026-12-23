package com.xiaoban.tools;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * 使用时光机的前台采集服务：只做「每 45 秒问一次系统 usage 事件并增量落盘」。
 * 不依赖 Activity/WebView 的生命周期；开关在 SharedPreferences 里由页面控制。
 */
public class TimeService extends Service {
    private static final String CH = "time";
    private static final int NID = 1002;
    private static final long PERIOD = 45000L;

    private volatile boolean running = true;
    private static volatile boolean alive = false;
    private Thread worker;

    static boolean isEnabled(Context c) {
        return new TimeStore(c).settings().optBoolean("enabled", true);
    }

    static boolean isRunning() { return alive; }

    static void start(Context c) {
        try {
            Intent it = new Intent(c, TimeService.class);
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(it);
            else c.startService(it);
        } catch (Exception ignored) { }
    }

    static void stop(Context c) {
        try { c.stopService(new Intent(c, TimeService.class)); } catch (Exception ignored) { }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationChannel ch = new NotificationChannel(CH, "使用时光机", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.createNotificationChannel(ch);
        startForeground(NID, build("使用时光机", "正在记录使用情况"));
        alive = true;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!isEnabled(this)) { stopSelf(); return START_NOT_STICKY; }
        if (worker == null || !worker.isAlive()) {
            running = true;
            worker = new Thread(new Runnable() {
                public void run() { loop(); }
            }, "xb-time");
            worker.start();
        }
        return START_STICKY;
    }

    private void loop() {
        while (running && isEnabled(this)) {
            JSONObject r = null;
            try {
                synchronized (TimeStore.LOCK) {
                    r = TimeCollector.collectLocked(this, new TimeStore(this));
                }
            } catch (Throwable ignored) { }
            if (!running) break;
            String txt;
            if (r == null) txt = "正在记录使用情况";
            else if (r.optBoolean("ok", false))
                txt = "已记录 · " + new SimpleDateFormat("HH:mm", Locale.US).format(new Date()) + " 同步";
            else {
                String e = r.optString("error", "");
                txt = "no_permission".equals(e) ? "需要「使用情况访问」权限" : "这轮没读到，稍后重试";
            }
            updateNotification(txt);
            try { Thread.sleep(PERIOD); } catch (InterruptedException e) { break; }
        }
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

    private void updateNotification(String text) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) try { nm.notify(NID, build("使用时光机", text)); } catch (Exception ignored) { }
    }

    @Override
    public void onDestroy() {
        running = false;
        alive = false;
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
