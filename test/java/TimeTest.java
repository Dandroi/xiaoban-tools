package com.xiaoban.tools;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** 使用时光机会话重建的 JVM 单测（不依赖 Android）。 */
public final class TimeTest {
    static int total, failed;

    static void ok(String label, boolean cond) {
        total++;
        if (cond) System.out.println("  ✓ " + label);
        else { failed++; System.out.println("  ✗ " + label); }
    }

    static final long DAY = 1798041600000L;     // 2026-12-24 00:00 (UTC+8)
    static final long MIN = 60000L;
    static final Set<String> LAUNCH = new HashSet<String>(Arrays.asList("com.miui.home"));
    static final Set<String> OVERLAY = new HashSet<String>(Arrays.asList("com.android.systemui", "com.sohu.inputmethod.sogou"));

    static TimeEvent ev(long t, String ty, String pkg) { return new TimeEvent(t, ty, pkg); }

    static List<TimeEvent> evs(TimeEvent... a) {
        List<TimeEvent> l = new ArrayList<TimeEvent>(Arrays.asList(a));
        return l;
    }

    static TimeSessions.Day build(List<TimeEvent> e, long ds, long de) {
        return TimeSessions.build(e, ds, de, LAUNCH, OVERLAY);
    }

    static int count(TimeSessions.Day d, String kind, String pkg) {
        int n = 0;
        for (TimeSessions.Session s : d.sessions)
            if (kind.equals(s.kind) && (pkg == null || pkg.equals(s.pkg))) n++;
        return n;
    }

    static TimeSessions.Session first(TimeSessions.Day d, String kind, String pkg) {
        for (TimeSessions.Session s : d.sessions)
            if (kind.equals(s.kind) && (pkg == null || pkg.equals(s.pkg))) return s;
        return null;
    }

    static TimeSessions.Day build(List<TimeEvent> e) {
        return build(e, DAY, DAY + 86400000L);
    }


    public static void main(String[] args) {
        // 1) A → B → A
        {
            List<TimeEvent> e = evs(
                    ev(DAY + 60 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 60 * MIN + 1000, TimeEvent.UNLOCK, null),
                    ev(DAY + 60 * MIN + 2000, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 70 * MIN, TimeEvent.APP_PAUSED, "com.a"),
                    ev(DAY + 70 * MIN + 1, TimeEvent.APP_RESUMED, "com.b"),
                    ev(DAY + 80 * MIN, TimeEvent.APP_PAUSED, "com.b"),
                    ev(DAY + 80 * MIN + 1, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 90 * MIN, TimeEvent.APP_PAUSED, "com.a"),
                    ev(DAY + 90 * MIN, TimeEvent.APP_STOPPED, "com.a"));
            TimeSessions.Day d = build(e);
            ok("A→B→A 三个应用会话", count(d, TimeSessions.KIND_APP, (String) null) == 3);
            ok("A→B→A 切换 2 次", d.switchCount == 2);
            ok("A 约 20 分钟", Math.abs(d.appMs.get("com.a") - 20 * MIN) <= 3000);
            ok("B 约 10 分钟", Math.abs(d.appMs.get("com.b") - 10 * MIN) <= 3000);
            ok("用过 2 个应用", d.appCount == 2);
            ok("有效使用 = 会话时长之和", Math.abs(d.effectiveMs - (30 * MIN - 2000)) <= 1000);
        }

        // 2) 同一应用内多个 Activity 切换
        {
            List<TimeEvent> e = evs(
                    ev(DAY + 100 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 100 * MIN, TimeEvent.UNLOCK, null),
                    ev(DAY + 100 * MIN + 500, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 105 * MIN, TimeEvent.APP_PAUSED, "com.a"),
                    ev(DAY + 105 * MIN + 40, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 110 * MIN, TimeEvent.APP_PAUSED, "com.a"),
                    ev(DAY + 110 * MIN + 1, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 115 * MIN, TimeEvent.APP_STOPPED, "com.a"));
            TimeSessions.Day d = build(e);
            ok("Activity 切换只算一个应用会话", count(d, TimeSessions.KIND_APP, (String) null) == 1);
            ok("Activity 切换不算应用切换", d.switchCount == 0);
            TimeSessions.Session s = first(d, TimeSessions.KIND_APP, "com.a");
            ok("会话从首次 Resumed 到 Stop", s != null && s.start == DAY + 100 * MIN + 500 && s.end == DAY + 115 * MIN);
        }

        // 3) 锁屏停留后重新解锁；亮屏 ≠ 解锁
        {
            List<TimeEvent> e = evs(
                    ev(DAY + 200 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 200 * MIN + 1000, TimeEvent.UNLOCK, null),
                    ev(DAY + 200 * MIN + 2000, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 210 * MIN, TimeEvent.APP_PAUSED, "com.a"),
                    ev(DAY + 210 * MIN, TimeEvent.SCREEN_OFF, null),
                    ev(DAY + 210 * MIN + 1000, TimeEvent.LOCK, null),
                    // 中途亮屏看时间但没解锁
                    ev(DAY + 230 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 230 * MIN + 5000, TimeEvent.SCREEN_OFF, null),
                    ev(DAY + 260 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 260 * MIN + 1000, TimeEvent.UNLOCK, null),
                    ev(DAY + 260 * MIN + 2000, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 270 * MIN, TimeEvent.APP_PAUSED, "com.a"),
                    ev(DAY + 270 * MIN + 500, TimeEvent.SCREEN_OFF, null),
                    ev(DAY + 270 * MIN + 500, TimeEvent.LOCK, null));
            TimeSessions.Day d = build(e);
            ok("解锁 2 次，不等于亮屏 3 次", d.unlockCount == 2);
            ok("锁屏期间不计有效使用", Math.abs(d.effectiveMs - (20 * MIN - 4000)) <= 10);
            ok("锁屏/解锁标记都进了时间线", d.marks.size() == 4);
            TimeSessions.Session s = first(d, TimeSessions.KIND_APP, "com.a");
            ok("锁屏截断会话", s != null && s.end == DAY + 210 * MIN);
        }

        // 3b) 真实事件顺序：同一秒里 RESUMED 排在 UNLOCK 前面，解锁次数不能丢
        {
            List<TimeEvent> e = evs(
                    ev(DAY + 220 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 220 * MIN, TimeEvent.UNLOCK, null),
                    ev(DAY + 220 * MIN, TimeEvent.APP_PAUSED, "com.a"),
                    ev(DAY + 220 * MIN + 1000, TimeEvent.SCREEN_OFF, null),
                    ev(DAY + 220 * MIN + 1000, TimeEvent.LOCK, null),
                    // 下面这段：亮屏同秒里先 APP_RESUMED 再 UNLOCK（本机 dumpsys 真实顺序）
                    ev(DAY + 240 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 240 * MIN, TimeEvent.APP_RESUMED, "com.miui.home"),
                    ev(DAY + 240 * MIN, TimeEvent.UNLOCK, null),
                    ev(DAY + 241 * MIN, TimeEvent.APP_PAUSED, "com.miui.home"),
                    ev(DAY + 241 * MIN, TimeEvent.SCREEN_OFF, null));
            TimeSessions.Day d = build(e);
            ok("RESUMED 先于 UNLOCK 的同一秒仍计解锁", d.unlockCount == 2);
        }

        // 3c) B 站播放时常见的 PAUSED→RESUMED→STOPPED 同秒连发（旧实例 STOPPED 不能关掉会话）
        {
            List<TimeEvent> e = evs(
                    ev(DAY + 230 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 230 * MIN, TimeEvent.UNLOCK, null),
                    ev(DAY + 230 * MIN, TimeEvent.APP_RESUMED, "tv.danmaku.bili"),
                    ev(DAY + 235 * MIN, TimeEvent.APP_PAUSED, "tv.danmaku.bili"),
                    ev(DAY + 235 * MIN, TimeEvent.APP_RESUMED, "tv.danmaku.bili"),
                    ev(DAY + 235 * MIN, TimeEvent.APP_STOPPED, "tv.danmaku.bili"),
                    ev(DAY + 245 * MIN, TimeEvent.APP_PAUSED, "tv.danmaku.bili"),
                    ev(DAY + 245 * MIN, TimeEvent.SCREEN_OFF, null));
            TimeSessions.Day d = build(e);
            TimeSessions.Session s = first(d, TimeSessions.KIND_APP, "tv.danmaku.bili");
            ok("同秒 RESUMED 后的 STOPPED 不关会话", count(d, TimeSessions.KIND_APP, "tv.danmaku.bili") == 1
                    && s != null && s.end == DAY + 245 * MIN);
            ok("这段没有被记成未知区间", d.unknownMs == 0);
        }

        // 4) 跨午夜持续使用
        {
            long ds1 = DAY - 86400000L;
            List<TimeEvent> e = evs(
                    ev(DAY - 20 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY - 20 * MIN + 1000, TimeEvent.UNLOCK, null),
                    ev(DAY - 20 * MIN + 2000, TimeEvent.APP_RESUMED, "com.night"),
                    ev(DAY + 15 * MIN, TimeEvent.APP_PAUSED, "com.night"),
                    ev(DAY + 15 * MIN, TimeEvent.SCREEN_OFF, null));
            TimeSessions.Day d1 = build(e, ds1, DAY);
            TimeSessions.Day d2 = build(e, DAY, DAY + 86400000L);
            TimeSessions.Session s1 = first(d1, TimeSessions.KIND_APP, "com.night");
            TimeSessions.Session s2 = first(d2, TimeSessions.KIND_APP, "com.night");
            ok("第一天会话截止到 24:00 且标 incomplete", s1 != null && s1.end == DAY && s1.incomplete);
            ok("第二天会话从 00:00 开始且标 incomplete", s2 != null && s2.start == DAY && s2.incomplete);
            ok("两天时长相加 = 实际 35 分钟", s1 != null && s2 != null && s1.dur() + s2.dur() == 35 * MIN - 2000);
        }

        // 5) 进程被杀 → 没有结束事件，未闭合会话不伪造
        {
            long tenAm = DAY + 10 * 3600000L;
            List<TimeEvent> e = evs(
                    ev(DAY + 9 * 3600000L, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 9 * 3600000L, TimeEvent.UNLOCK, null),
                    ev(DAY + 9 * 3600000L + 1000, TimeEvent.APP_RESUMED, "com.a"));
            TimeSessions.Day d = build(e, DAY, tenAm);
            TimeSessions.Session s = first(d, TimeSessions.KIND_APP, "com.a");
            ok("未闭合会话保留并标 incomplete", s != null && s.incomplete && s.confidence.equals("low"));
            ok("未闭合会话不超过数据末尾", s != null && s.end == tenAm);
        }

        // 6) 设备重启
        {
            List<TimeEvent> e = evs(
                    ev(DAY + 60 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 60 * MIN, TimeEvent.UNLOCK, null),
                    ev(DAY + 60 * MIN + 500, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 70 * MIN, TimeEvent.DEVICE_SHUTDOWN, null),
                    ev(DAY + 75 * MIN, TimeEvent.DEVICE_STARTUP, null),
                    ev(DAY + 76 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 76 * MIN + 500, TimeEvent.UNLOCK, null),
                    ev(DAY + 76 * MIN + 900, TimeEvent.APP_RESUMED, "com.b"),
                    ev(DAY + 80 * MIN, TimeEvent.APP_PAUSED, "com.b"));
            TimeSessions.Day d = build(e);
            TimeSessions.Session a = first(d, TimeSessions.KIND_APP, "com.a");
            ok("重启为会话强制定界", a != null && a.end == DAY + 70 * MIN);
            ok("重启前后的两个会话都在", count(d, TimeSessions.KIND_APP, (String) null) == 2);
            ok("重启后解锁计数不重复", d.unlockCount == 2);
        }

        // 7) 重复事件（同一批读两遍）
        {
            List<TimeEvent> e = evs(
                    ev(DAY + 60 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 60 * MIN, TimeEvent.UNLOCK, null),
                    ev(DAY + 60 * MIN + 500, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 70 * MIN, TimeEvent.APP_PAUSED, "com.a"));
            List<TimeEvent> twice = new ArrayList<TimeEvent>(e);
            twice.addAll(e);
            Collections.sort(twice, (x, y) -> Long.compare(x.t, y.t));
            TimeSessions.Day d1 = build(e);
            TimeSessions.Day d2 = build(twice);
            ok("重复事件不改变统计", d1.effectiveMs == d2.effectiveMs && d1.switchCount == d2.switchCount
                    && d1.unlockCount == d2.unlockCount && d1.sessions.size() == d2.sessions.size());
        }

        // 8) 异常时间戳
        {
            List<TimeEvent> e = evs(
                    ev(-5, TimeEvent.APP_RESUMED, "com.bad"),
                    ev(0, TimeEvent.APP_RESUMED, "com.bad"),
                    ev(DAY + 50 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 50 * MIN, TimeEvent.UNLOCK, null),
                    ev(DAY + 50 * MIN + 500, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 40 * MIN, TimeEvent.APP_PAUSED, "com.a"),   // 乱序
                    ev(DAY + 60 * MIN, TimeEvent.APP_PAUSED, "com.a"));
            TimeSessions.Day d = build(e);
            ok("负时间戳事件被忽略", !d.appMs.containsKey("com.bad"));
            ok("乱序事件不破坏会话", d.appMs.containsKey("com.a") && d.appMs.get("com.a") == 10 * MIN - 500);
        }

        // 9) 桌面 / 系统界面 / 输入法 / 排除应用
        {
            TimeEvent excl = new TimeEvent(DAY + 135 * MIN + 500, TimeEvent.APP_RESUMED, "x9f8e7d6c5b");
            excl.excluded = true;
            List<TimeEvent> e = evs(
                    ev(DAY + 120 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 120 * MIN, TimeEvent.UNLOCK, null),
                    ev(DAY + 120 * MIN + 500, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 121 * MIN, TimeEvent.APP_RESUMED, "com.android.systemui"),  // 通知栏
                    ev(DAY + 121 * MIN + 500, TimeEvent.APP_RESUMED, "com.sohu.inputmethod.sogou"),
                    ev(DAY + 122 * MIN, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 125 * MIN, TimeEvent.APP_RESUMED, "com.miui.home"),
                    ev(DAY + 126 * MIN, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 130 * MIN, TimeEvent.APP_PAUSED, "com.a"),
                    ev(DAY + 130 * MIN + 1000, TimeEvent.APP_RESUMED, "com.miui.home"),
                    ev(DAY + 135 * MIN, TimeEvent.APP_PAUSED, "com.miui.home"),
                    excl,
                    ev(DAY + 140 * MIN, TimeEvent.APP_PAUSED, excl.pkg),
                    ev(DAY + 140 * MIN, TimeEvent.SCREEN_OFF, null));
            TimeSessions.Day d = build(e);
            ok("系统界面/输入法不打断 com.a 的会话", d.sessions.size() > 0 && first(d, TimeSessions.KIND_APP, "com.a").start == DAY + 120 * MIN + 500);
            ok("桌面单独记 home，不靠算应用", count(d, TimeSessions.KIND_HOME, "com.miui.home") == 2);
            ok("排除应用记为 excluded", count(d, TimeSessions.KIND_EXCLUDED, excl.pkg) == 1);
            ok("桌面与排除应用不进应用排行", !d.appMs.containsKey("com.miui.home") && d.appMs.size() == 1);
            ok("应用切换只看应用：a→a(桌面回来) 不算切换，a→excluded 不算", d.switchCount == 0);
            long sum = 0;
            for (TimeSessions.Session s : d.sessions) if (!TimeSessions.KIND_UNKNOWN.equals(s.kind)) sum += s.dur();
            ok("effective 含桌面与排除会话", d.effectiveMs == sum && d.effectiveMs > 15 * MIN);
        }

        // 10) 未知区间：解锁后没有可确认的前台应用
        {
            List<TimeEvent> e = evs(
                    ev(DAY + 300 * MIN, TimeEvent.SCREEN_ON, null),
                    ev(DAY + 300 * MIN, TimeEvent.UNLOCK, null),
                    ev(DAY + 305 * MIN, TimeEvent.APP_RESUMED, "com.a"),
                    ev(DAY + 310 * MIN, TimeEvent.APP_PAUSED, "com.a"),
                    ev(DAY + 320 * MIN, TimeEvent.SCREEN_OFF, null));
            TimeSessions.Day d = build(e);
            TimeSessions.Session u = first(d, TimeSessions.KIND_UNKNOWN, null);
            ok("无前台应用区间记为 unknown", u != null && u.start == DAY + 300 * MIN && u.end == DAY + 305 * MIN);
            ok("unknown 不计入有效使用", d.unknownMs == 15 * MIN && d.effectiveMs == 5 * MIN);
            ok("未知区间不会归给上一个应用", d.appMs.get("com.a") == 5 * MIN);
        }

        // 11) 性能：十万级事件
        {
            List<TimeEvent> big = new ArrayList<TimeEvent>();
            String[] pk = {"com.a", "com.b", "com.c", "com.miui.home"};
            long t = DAY;
            for (int i = 0; i < 100000; i++) {
                t = DAY + (long) i * 800L;
                int r = i % 7;
                if (r == 0) big.add(ev(t, i % 2 == 0 ? TimeEvent.SCREEN_ON : TimeEvent.SCREEN_OFF, null));
                else if (r == 1) big.add(ev(t, TimeEvent.UNLOCK, null));
                else if (r < 5) big.add(ev(t, TimeEvent.APP_RESUMED, pk[i % 4]));
                else big.add(ev(t, TimeEvent.APP_PAUSED, pk[i % 4]));
            }
            long t0 = System.currentTimeMillis();
            TimeSessions.Day d = build(big);
            long ms = System.currentTimeMillis() - t0;
            System.out.println("    [性能] 10 万事件重建耗时 " + ms + " ms，会话 " + d.sessions.size() + " 个");
            ok("十万级事件 1 秒内完成", ms < 1000);
            ok("大事件量下产出会话", d.sessions.size() > 0);
        }

        System.out.println("\n通过 " + (total - failed) + " / 失败 " + failed);
        if (failed > 0) System.exit(1);
    }
}
