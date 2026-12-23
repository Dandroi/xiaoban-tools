package com.xiaoban.tools;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.IBinder;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;

/**
 * 常驻守护：每 40 秒探一次手机上的小斑服务（atx-agent 7912 / cmdserver 9999）。
 * 连续两次都探不到，就把通知栏那行字改成「服务断了」提醒航航，**不再自己把 Termux 弹出来**
 *（2026-12-08 航航说他会自己开 Termux，自动弹反而打扰）。
 */
public class GuardianService extends Service {

    static final String CH = "guardian";
    static final int NID = 1001;
    static final long PERIOD = 40000L;
    static final long WAKE_COOLDOWN = 120000L;

    private volatile boolean running = true;
    private Thread worker;
    private boolean lastOk = true;
    private int failCount = 0;
    private long lastWake = 0;
    private long lastMilletFix = 0;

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
        while (running) {
            long now = System.currentTimeMillis();
            if (now - lastMilletFix > 40000L) {
                lastMilletFix = now;
                ensureMillet();
            }
            String down = firstDown();
            boolean ok = (down == null);
            if (ok) {
                if (!lastOk) update("服务已恢复", "小斑又能使唤手机了");
                else if (failCount > 0) update("服务正常", "刚才是抖动，已经好了");
                lastOk = true;
                failCount = 0;
            } else {
                failCount++;
                if (failCount >= 2) {
                    failCount = 2;
                    if (System.currentTimeMillis() - lastWake > WAKE_COOLDOWN) {
                        lastWake = System.currentTimeMillis();
                        update("服务断了", down + " · 打开一下 Termux 就回来了");
                        lastOk = false;
                    }
                } else if (lastOk) {
                    /* 只在刚见第一眼时显示「再确认一次」，报警后别把「服务断了」盖掉 */
                    update("没探到服务", "再确认一次…");
                }
            }
            sleep(PERIOD);
        }
    }

    /** 逐个探一遍常驻服务，返回第一个没起来的名字；都正常返回 null */
    private String firstDown() {
        if (!ping("http://127.0.0.1:9999/ping") && !ping("http://127.0.0.1:7912/ping"))
            return "遥控服务断了";
        if (!ping("http://127.0.0.1:6800/jsonrpc"))
            return "下载服务没起";
        if (!ping("http://127.0.0.1:8420/s/kaixin.png"))
            return "表情服务没起";
        if (!ping("http://127.0.0.1:8894/health"))
            return "游戏下载服务没起";
        return null;
    }

    /**
     * 守一下小米的「无限制」白名单：逗号后的空格会让 MILLET 匹配不上包名，
     * 导致 Termux 明明设了无限制还是被 millet_monitor 冻结。
     * 每 5 分钟通过 atx-agent 的 shell 通道检查一次，有空格或缺 com.termux/api 就改回来。
     */
    private void ensureMillet() {
        // 1) 首选：已授 WRITE_SECURE_SETTINGS 时直接写系统设置，不依赖 Termux/atx-agent
        try {
            android.content.ContentResolver cr = getContentResolver();
            String cur = android.provider.Settings.System.getString(cr, "MILLET_NO_RESTRICT_APP");
            if (cur != null) {
                String fixed = normalizeMillet(cur);
                if (!fixed.equals(cur)) {
                    boolean ok = android.provider.Settings.System.putString(cr, "MILLET_NO_RESTRICT_APP", fixed);
                    android.util.Log.i("xbguard", "direct put millet ok=" + ok);
                    if (ok) return;
                } else {
                    return;
                }
            }
        } catch (Exception e) {
            android.util.Log.e("xbguard", "direct millet failed: " + e);
        }
        // 2) 兜底：通过 atx-agent 的 shell 通道改（Termux 活着时才可用）
        HttpURLConnection c = null;
        try {
            String cmd = "L=$(settings get system MILLET_NO_RESTRICT_APP); N=$(echo \"$L\" | tr -d ' '); "
                    + "echo \"$N\" | tr ',' '\\n' | grep -qx com.termux || N=\"$N,com.termux\"; "
                    + "echo \"$N\" | tr ',' '\\n' | grep -qx com.termux.api || N=\"$N,com.termux.api\"; "
                    + "[ \"$L\" = \"$N\" ] || settings put system MILLET_NO_RESTRICT_APP \"$N\"";
            URL u = new URL("http://127.0.0.1:7912/shell");
            c = (HttpURLConnection) u.openConnection();
            c.setConnectTimeout(2500);
            c.setReadTimeout(4000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            OutputStream os = c.getOutputStream();
            os.write(("command=" + URLEncoder.encode(cmd, "UTF-8")).getBytes("UTF-8"));
            os.close();
            int rc = c.getResponseCode();
            android.util.Log.i("xbguard", "atx millet rc=" + rc);
        } catch (Exception e) {
            android.util.Log.e("xbguard", "atx millet failed: " + e);
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** 去掉空白、去重，并保证 com.termux / com.termux.api 在名单里，逗号拼接不留空格 */
    private static String normalizeMillet(String raw) {
        java.util.LinkedHashSet<String> set = new java.util.LinkedHashSet<String>();
        for (String s : raw.split(",")) {
            String p = s.replaceAll("\\s+", "");
            if (!p.isEmpty()) set.add(p);
        }
        set.add("com.termux");
        set.add("com.termux.api");
        StringBuilder sb = new StringBuilder();
        for (String p : set) {
            if (sb.length() > 0) sb.append(',');
            sb.append(p);
        }
        return sb.toString();
    }

    private boolean ping(String urlStr) {
        HttpURLConnection c = null;
        try {
            URL u = new URL(urlStr);
            c = (HttpURLConnection) u.openConnection();
            c.setConnectTimeout(2500);
            c.setReadTimeout(2500);
            c.setRequestMethod("GET");
            int code = c.getResponseCode();
            return code >= 200 && code < 500;
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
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

    private void update(String title, String text) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(NID, build(title, text));
    }

    private void sleep(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) {}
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
