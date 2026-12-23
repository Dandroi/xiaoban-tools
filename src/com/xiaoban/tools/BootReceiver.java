package com.xiaoban.tools;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 开机 / App 被更新后，把守护服务接上（前提：守护开关是开的） */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (!ctx.getSharedPreferences("xb_tools", 0).getBoolean("guardian", true)) return;
        Intent it = new Intent(ctx, GuardianService.class);
        try {
            if (android.os.Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(it);
            else ctx.startService(it);
        } catch (Exception ignored) {
        }
    }
}
