package com.xiaoban.tools;

import android.content.ComponentName;
import android.content.Intent;
import android.os.Bundle;

/** Inspect the Android request only. The test never starts a service or runs a command. */
public final class WakeIntentTest {
    private static int total;
    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
        System.out.println("  ✓ " + label);
        total++;
    }

    public static void main(String[] args) {
        Intent request = TermuxReconnect.wakeRequest();
        check(new ComponentName("com.termux", "com.termux.app.RunCommandService").equals(request.getComponent())
                && "com.termux.RUN_COMMAND".equals(request.getAction()), "显式指定 Termux 命令服务");
        Bundle extras = request.getExtras();
        check(extras.getBoolean("com.termux.RUN_COMMAND_BACKGROUND", false), "只请求后台执行");
        check("/data/data/com.termux/files/usr/bin/true".equals(extras.getString("com.termux.RUN_COMMAND_PATH"))
                && extras.size() == 2, "固定空操作，不接受参数或其他命令");
        check(request.getData()==null && request.getClipData()==null && request.getFlags()==0,
                "不携带数据、剪贴板内容或额外标志");
        System.out.println("唤醒请求检查通过 " + total);
    }
}
