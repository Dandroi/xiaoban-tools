package com.xiaoban.tools;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 使用时光机：会话重建与统计（纯 Java，不依赖 Android，可跑 JVM 单测）。
 *
 * 输入是已按时间排序（乱序会被跳过）的原始事件；输出是「某一天」的会话、时间线标记与统计。
 * 状态机只做可解释的推断：
 *  - 应用会话起点 = ACTIVITY_RESUMED；终点 = PAUSED / STOPPED / 切到别的应用 / 熄屏 / 锁屏。
 *  - 同一应用内 Activity 切换（PAUSED + RESUMED 同包名）合并为同一会话。
 *  - 桌面（launcher）记为 home；系统界面/输入法视为浮层，不打断当前会话，也不算应用切换。
 *  - 屏幕交互 + 未锁屏但没有可确认的前台应用 → unknown（未知区间），不归给上一个应用。
 *  - 没有结束事件、跨午夜切分、跨开机、数据到边界中断 → incomplete=true，置信度降级。
 */
public final class TimeSessions {
    public static final String KIND_APP = "app";
    public static final String KIND_HOME = "home";
    public static final String KIND_EXCLUDED = "excluded";
    public static final String KIND_UNKNOWN = "unknown";

    /** 同一应用因 Activity 切换拆出的相邻会话合并阈值。 */
    public static final long MERGE_GAP_MS = 1500L;
    /** 未知区间短于该值视为噪声（解锁到应用出现的那几百毫秒）。 */
    public static final long UNKNOWN_MIN_MS = 5000L;

    public static final class Session {
        public String kind;
        public String pkg;
        public String cls;
        public long start, end;
        public boolean incomplete;
        public String confidence; // high | medium | low
        public String boot;

        public long dur() { return end - start; }
    }

    public static final class Mark {
        public String ty; // LOCK | UNLOCK
        public long t;
    }

    public static final class Day {
        public long dayStart, dayEnd;
        /** 有效使用时间：屏幕交互且未锁屏，且存在可确认会话（含桌面/排除应用的匿名会话）。 */
        public long effectiveMs;
        /** 屏幕交互未锁屏但无法确认前台应用的时间。 */
        public long unknownMs;
        public int unlockCount;
        /** 应用切换次数：有效使用期间前台应用包名 A→B（A≠B）的次数，桌面/系统界面/输入法不计。 */
        public int switchCount;
        /** 使用过的应用数量（不占桌面的应用）。 */
        public int appCount;
        public long[] hourMs = new long[24];
        public List<Session> sessions = new ArrayList<>();
        public List<Mark> marks = new ArrayList<>();
        /** 应用包名 → 使用毫秒。 */
        public Map<String, Long> appMs = new LinkedHashMap<>();
        /** 匿名 token → 使用毫秒（排除名单）。 */
        public Map<String, Long> excludedMs = new LinkedHashMap<>();
    }

    private static final class Emit {
        final Day out;
        final long ds, de;
        long cursor;
        int screen = -1;      // -1 未知, 0 熄屏, 1 亮屏
        boolean locked = false;
        boolean inferred = false;
        String kind, pkg, cls, boot;
        long pendingPause = -1;
        long inferredUnlockAt = -1;   // 真实顺序里 RESUMED 可能排在 UNLOCK 前面（同一秒）
        long resumedAt = -1;          // 当前会话最近一次 RESUMED 的时间

        Emit(Day out, long ds, long de) {
            this.out = out; this.ds = ds; this.de = de;
        }

        int clsKind() {
            if (screen != 1 || locked) return 0;
            return kind != null ? 1 : 2;
        }

        void flush(long t, boolean atEnd) {
            if (t < cursor) t = cursor;
            if (t <= cursor) return;
            long s = cursor, e = t;
            cursor = t;
            int k = clsKind();
            if (k == 0) return;
            if (e <= ds || s >= de) return;
            long a = Math.max(s, ds), b = Math.min(e, de);
            if (b <= a) return;
            Session x = new Session();
            x.kind = k == 2 ? KIND_UNKNOWN : kind;
            x.pkg = k == 2 ? null : pkg;
            x.cls = k == 2 ? null : cls;
            x.start = a;
            x.end = b;
            x.incomplete = (s < ds) || (e > de) || atEnd;
            if (s < ds || e > de || inferred) x.confidence = "medium";
            else if (atEnd) x.confidence = "low";
            else x.confidence = "high";
            x.boot = boot;
            out.sessions.add(x);
        }
    }

    /**
     * @param events    按时间升序的原始事件，可以包含 dayStart 之前最多 24h 的上下文（用于带入状态）。
     * @param dayStart  当天 00:00 的毫秒时间戳（本地时区）。
     * @param dayEnd    当天结束（今天传 now，过去的天传次日 00:00）。
     * @param launchers 桌面包名集合（按本机动态解析）。
     * @param overlays  不打断会话的浮层包名集合（系统界面、输入法）。
     */
    public static Day build(List<TimeEvent> events, long dayStart, long dayEnd,
                            Set<String> launchers, Set<String> overlays) {
        Day out = new Day();
        out.dayStart = dayStart;
        out.dayEnd = dayEnd;
        if (dayEnd <= dayStart || events == null || events.isEmpty()) return out;

        Emit em = new Emit(out, dayStart, dayEnd);
        boolean started = false;
        java.util.HashSet<String> seen = new java.util.HashSet<String>();

        for (TimeEvent ev : events) {
            if (ev == null || ev.ty == null) continue;
            long t = ev.t;
            if (t <= 0) continue;                 // 异常时间戳
            if (t >= dayEnd) break;               // 之后的属于明天（或今天之后）
            String key = t + "|" + ev.ty + "|" + (ev.pkg == null ? "" : ev.pkg) + "|" + (ev.cls == null ? "" : ev.cls);
            if (!seen.add(key)) continue;         // 同一事件重复出现：幂等跳过
            if (!started) { em.cursor = t; started = true; }
            if (t < em.cursor) continue;          // 乱序事件忽略

            if (em.pendingPause >= 0) {
                boolean resumeSame = TimeEvent.APP_RESUMED.equals(ev.ty)
                        && em.pkg != null && em.pkg.equals(ev.pkg);
                if (resumeSame) {
                    em.pendingPause = -1;          // 同应用的新 Activity 接上：取消挂起
                } else {
                    em.flush(em.pendingPause, false);
                    em.kind = null; em.pkg = null; em.cls = null; em.pendingPause = -1;
                    if (t < em.cursor) continue;
                }
            }

            String ty = ev.ty;
            if (TimeEvent.APP_RESUMED.equals(ty)) {
                if (ev.pkg == null) continue;
                if (overlays != null && overlays.contains(ev.pkg)) continue; // 系统界面/输入法浮层：不打断
                if (em.kind != null && ev.pkg.equals(em.pkg)) { em.cls = ev.cls; em.resumedAt = t; continue; } // 应用内 Activity 切换
                em.flush(t, false);
                if (em.screen != 1) { em.screen = 1; em.locked = false; em.inferred = true; em.inferredUnlockAt = t; }
                else if (em.locked) { em.locked = false; em.inferred = true; em.inferredUnlockAt = t; }
                em.kind = ev.excluded ? KIND_EXCLUDED
                        : ((launchers != null && launchers.contains(ev.pkg)) ? KIND_HOME : KIND_APP);
                em.pkg = ev.pkg;
                em.cls = ev.cls;
                em.boot = ev.boot;
                em.resumedAt = t;
            } else if (TimeEvent.APP_PAUSED.equals(ty)) {
                if (em.pkg != null && em.kind != null && em.pkg.equals(ev.pkg)) em.pendingPause = t;
            } else if (TimeEvent.APP_STOPPED.equals(ty)) {
                if (em.pkg != null && em.pkg.equals(ev.pkg)) {
                    // 同一毫秒级内刚 RESUMED 过的包再收到 STOPPED：多半是旧 Activity 实例的迟到回调
                    // （本机 B 站播放时常见 PAUSED→RESUMED→STOPPED 连发），不关会话。
                    boolean stale = em.resumedAt >= 0 && t >= em.resumedAt && t - em.resumedAt <= 1500L;
                    if (!stale) {
                        long at = em.pendingPause >= 0 ? em.pendingPause : t;
                        em.flush(at, false);
                        em.kind = null; em.pkg = null; em.cls = null; em.pendingPause = -1;
                    }
                }
            } else if (TimeEvent.SCREEN_ON.equals(ty)) {
                em.flush(t, false);
                em.screen = 1; em.locked = true; em.inferred = false;  // 亮屏先到锁屏界面
                em.inferredUnlockAt = -1;
            } else if (TimeEvent.SCREEN_OFF.equals(ty)) {
                em.flush(t, false);
                em.screen = 0; em.locked = true; em.inferred = false;
                em.kind = null; em.pkg = null; em.cls = null; em.pendingPause = -1;
            } else if (TimeEvent.LOCK.equals(ty)) {
                em.flush(t, false);
                em.locked = true;
                if (t >= dayStart && t < dayEnd) {
                    Mark m = new Mark(); m.ty = "LOCK"; m.t = t; out.marks.add(m);
                }
            } else if (TimeEvent.UNLOCK.equals(ty)) {
                em.flush(t, false);
                boolean wasLocked = em.locked;
                boolean justInferred = em.inferredUnlockAt >= 0
                        && t >= em.inferredUnlockAt && t - em.inferredUnlockAt <= 1500L;
                em.locked = false;
                em.inferred = false;
                em.inferredUnlockAt = -1;
                if ((wasLocked || justInferred) && t >= dayStart && t < dayEnd) {
                    Mark m = new Mark(); m.ty = "UNLOCK"; m.t = t; out.marks.add(m);
                    out.unlockCount++;
                }
            } else if (TimeEvent.DEVICE_SHUTDOWN.equals(ty) || TimeEvent.USER_STOPPED.equals(ty)
                    || TimeEvent.DEVICE_STARTUP.equals(ty)) {
                em.flush(t, true);                     // 关机/重启/切用户：会话被迫结束
                em.screen = 0; em.locked = true; em.inferred = false;
                em.kind = null; em.pkg = null; em.cls = null; em.pendingPause = -1;
            }
        }

        if (started) {
            if (em.pendingPause >= 0) {                 // 收尾前先按 PAUSED 时间关掉挂起的会话
                em.flush(em.pendingPause, false);
                em.kind = null; em.pkg = null; em.cls = null; em.pendingPause = -1;
            }
            em.flush(dayEnd, true);                     // 收尾：尚未闭合的会话
        }

        finish(out);
        return out;
    }

    private static void finish(Day out) {
        // 1) 合并同一应用被 Activity 切换/极短空隙拆出的相邻会话
        List<Session> merged = new ArrayList<>();
        for (Session s : out.sessions) {
            if (!merged.isEmpty()) {
                Session p = merged.get(merged.size() - 1);
                boolean same = p.kind.equals(s.kind) && eq(p.pkg, s.pkg);
                boolean adjacent = s.start - p.end <= MERGE_GAP_MS && s.start >= p.end - MERGE_GAP_MS;
                if (same && adjacent) {
                    // 间隙若为 unknown 小段已被下面过滤，不在这里处理（间隙为零才合并）
                    if (s.start == p.end) {
                        p.end = s.end;
                        if (s.incomplete) p.incomplete = true;
                        if ("low".equals(s.confidence)) p.confidence = "low";
                        continue;
                    }
                }
            }
            merged.add(s);
        }
        // 2) 丢弃过短的未知噪声
        List<Session> kept = new ArrayList<>();
        for (Session s : merged) {
            if (KIND_UNKNOWN.equals(s.kind) && s.dur() < UNKNOWN_MIN_MS) continue;
            kept.add(s);
        }
        // 3) 合并被丢弃的小未知段隔开的同应用会话
        List<Session> packed = new ArrayList<>();
        for (Session s : kept) {
            if (!packed.isEmpty()) {
                Session p = packed.get(packed.size() - 1);
                if (p.kind.equals(s.kind) && eq(p.pkg, s.pkg) && s.start - p.end < UNKNOWN_MIN_MS && s.start >= p.end) {
                    p.end = s.end;
                    if (s.incomplete) p.incomplete = true;
                    continue;
                }
            }
            packed.add(s);
        }
        Collections.sort(packed, new Comparator<Session>() {
            public int compare(Session a, Session b) { return Long.compare(a.start, b.start); }
        });
        out.sessions = packed;

        long effective = 0, unknown = 0;
        for (Session s : out.sessions) {
            long d = s.dur();
            if (d <= 0) continue;
            if (KIND_UNKNOWN.equals(s.kind)) {
                unknown += d;
                continue;
            }
            effective += d;
            // 按小时切分
            long a = s.start, b = s.end;
            for (int h = 0; h < 24; h++) {
                long hs = out.dayStart + h * 3600000L;
                long he = hs + 3600000L;
                long lo = Math.max(a, hs), hi = Math.min(b, he);
                if (hi > lo) out.hourMs[h] += (hi - lo);
            }
            if (KIND_APP.equals(s.kind)) {
                Long old = out.appMs.get(s.pkg);
                out.appMs.put(s.pkg, (old == null ? 0L : old) + d);
            } else if (KIND_EXCLUDED.equals(s.kind)) {
                String key = s.pkg == null ? "?" : s.pkg;
                Long old = out.excludedMs.get(key);
                out.excludedMs.put(key, (old == null ? 0L : old) + d);
            }
        }
        out.effectiveMs = effective;
        out.unknownMs = unknown;

        // 4) 应用切换次数：只看 app 会话，桌面/系统界面已不在其列
        String lastPkg = null;
        int sw = 0;
        for (Session s : out.sessions) {
            if (!KIND_APP.equals(s.kind)) continue;
            if (lastPkg != null && !lastPkg.equals(s.pkg)) sw++;
            lastPkg = s.pkg;
        }
        out.switchCount = sw;
        out.appCount = out.appMs.size();

        Collections.sort(out.marks, new Comparator<Mark>() {
            public int compare(Mark a, Mark b) { return Long.compare(a.t, b.t); }
        });
    }

    private static boolean eq(String a, String b) {
        return a == null ? b == null : a.equals(b);
    }
}
