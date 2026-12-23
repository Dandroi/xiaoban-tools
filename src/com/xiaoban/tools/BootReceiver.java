package com.xiaoban.tools;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 开机 / App 被更新后，把守护服务接上（前提：守护开关是开的） */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (ctx.getSharedPreferences("xb_tools", 0).getBoolean("guardian", true)) {
            Intent it = new Intent(ctx, GuardianService.class);
            try {
                if (android.os.Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(it);
                else ctx.startService(it);
            } catch (Exception ignored) {
            }
        }
        /* 使用时光机：开关开着就把采集服务接上（独立服务，不依赖守护） */
        if (TimeService.isEnabled(ctx)) TimeService.start(ctx);
    }
}
