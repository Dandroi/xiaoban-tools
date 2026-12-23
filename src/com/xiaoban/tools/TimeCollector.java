package com.xiaoban.tools;

import android.app.AppOpsManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.os.Process;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONObject;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 使用时光机：从系统 UsageStatsManager.queryEvents 增量读取行为事件并落盘。
 * 只做「读系统已有的历史 + 追加」：不用轮询去猜前台应用，也不依赖无障碍。
 */
final class TimeCollector {
    /** 每次往回多读 2 分钟，盖住系统延迟入库的事件；重复部分靠事件 id 去重。 */
    static final long OVERLAP = 120000L;
    /** 第一次收集（或清空后）最多向系统要 10 天，系统本身只保留约 10 天。 */
    static final long MAX_BACKFILL = 10L * 86400000L;

    private TimeCollector() {}

    static boolean usageAllowed(Context ctx) {
        try {
            AppOpsManager aom = (AppOpsManager) ctx.getSystemService(Context.APP_OPS_SERVICE);
            if (aom == null) return false;
            int mode = aom.checkOpNoThrow("android:get_usage_stats", Process.myUid(), ctx.getPackageName());
            return mode == AppOpsManager.MODE_ALLOWED;
        } catch (Exception e) {
            return false;
        }
    }

    static String mapType(int tp) {
        switch (tp) {
            case UsageEvents.Event.ACTIVITY_RESUMED: return TimeEvent.APP_RESUMED;
            case UsageEvents.Event.ACTIVITY_PAUSED: return TimeEvent.APP_PAUSED;
            case UsageEvents.Event.ACTIVITY_STOPPED: return TimeEvent.APP_STOPPED;
            case UsageEvents.Event.SCREEN_INTERACTIVE: return TimeEvent.SCREEN_ON;
            case UsageEvents.Event.SCREEN_NON_INTERACTIVE: return TimeEvent.SCREEN_OFF;
            case UsageEvents.Event.KEYGUARD_SHOWN: return TimeEvent.LOCK;
            case UsageEvents.Event.KEYGUARD_HIDDEN: return TimeEvent.UNLOCK;
            case UsageEvents.Event.DEVICE_SHUTDOWN: return TimeEvent.DEVICE_SHUTDOWN;
            case UsageEvents.Event.DEVICE_STARTUP: return TimeEvent.DEVICE_STARTUP;
            default: return null;
        }
    }

    private static String instanceId(UsageEvents.Event e) {
        try {
            Method m = e.getClass().getMethod("getInstanceId");
            Object v = m.invoke(e);
            return v == null ? "" : String.valueOf(v);
        } catch (Throwable t) {
            return "";
        }
    }

    /** 读并追加一批事件。调用方负责持 TimeStore.LOCK（本方法自身不加锁，便于被 TimeApi 控制）。 */
    static JSONObject collectLocked(Context ctx, TimeStore store) {
        JSONObject res = new JSONObject();
        long now = System.currentTimeMillis();
        try {
            JSONObject st = store.state();
            JSONObject se = store.settings();
            if (!usageAllowed(ctx)) {
                st.put("lastCollectedAt", now);
                st.put("lastError", "no_permission");
                store.saveState(st);
                res.put("ok", false);
                res.put("error", "no_permission");
                return res;
            }
            UsageStatsManager usm = (UsageStatsManager) ctx.getSystemService(Context.USAGE_STATS_SERVICE);
            if (usm == null) {
                st.put("lastCollectedAt", now);
                st.put("lastError", "no_service");
                store.saveState(st);
                res.put("ok", false);
                res.put("error", "no_service");
                return res;
            }

            String salt = se.optString("salt", "");
            if (salt.isEmpty()) {
                salt = Long.toHexString(new java.util.Random().nextLong()) + Long.toHexString(now);
                se.put("salt", salt);
                store.saveSettings(se);
            }
            HashSet<String> excluded = new HashSet<String>();
            JSONArray exArr = se.optJSONArray("excluded");
            if (exArr != null) for (int i = 0; i < exArr.length(); i++) excluded.add(exArr.optString(i));

            long wm = st.optLong("watermark", 0);
            long noBackfill = st.optLong("noBackfillBefore", 0);
            long begin;
            if (wm > 0) begin = wm - OVERLAP;
            else begin = now - MAX_BACKFILL;
            if (begin < noBackfill) begin = noBackfill;
            if (begin > now) begin = now;               // 系统时间被往回调：从现在重新开始
            if (begin < 0) begin = 0;

            long bootEpoch = System.currentTimeMillis() - SystemClock.elapsedRealtime();
            String bootId = "b" + (bootEpoch / 60000L);

            long t0 = SystemClock.elapsedRealtime();
            UsageEvents ue = usm.queryEvents(begin, now);
            int scanned = 0;
            long maxTs = wm;
            Map<String, List<TimeEvent>> byDay = new LinkedHashMap<String, List<TimeEvent>>();
            UsageEvents.Event e = new UsageEvents.Event();
            while (ue != null && ue.hasNextEvent()) {
                ue.getNextEvent(e);
                String ty = mapType(e.getEventType());
                if (ty == null) continue;
                long ts = e.getTimeStamp();
                if (ts <= 0 || ts > now + 300000L) continue;      // 异常/未来时间戳
                scanned++;
                TimeEvent ev = new TimeEvent();
                ev.t = ts;
                ev.ty = ty;
                ev.pkg = e.getPackageName();
                ev.cls = e.getClassName();
                ev.inst = instanceId(e);
                ev.boot = ts >= bootEpoch - 60000L ? bootId : null;
                if (ev.pkg != null && excluded.contains(ev.pkg)) {
                    ev.excluded = true;
                    ev.pkg = TimeIds.anonToken(salt, ev.pkg);
                    ev.cls = null;
                }
                ev.id = TimeIds.eventId(ev, salt);
                String day = TimeStore.dateKey(ts);
                List<TimeEvent> list = byDay.get(day);
                if (list == null) { list = new ArrayList<TimeEvent>(); byDay.put(day, list); }
                list.add(ev);
                if (ts > maxTs) maxTs = ts;
            }

            int added = 0;
            for (Map.Entry<String, List<TimeEvent>> en : byDay.entrySet()) {
                added += store.appendEvents(en.getKey(), en.getValue());
            }
            long costMs = SystemClock.elapsedRealtime() - t0;

            // 水位线：不倒退；时钟回拨时以当前时间为新起点
            long newWm = Math.max(wm, now);
            st.put("watermark", newWm);
            addCoverage(st, begin, now);
            st.put("lastCollectedAt", now);
            st.put("lastSuccessAt", now);
            st.put("lastError", "");
            st.put("lastScanned", scanned);
            st.put("lastAdded", added);
            st.put("lastCostMs", costMs);
            int runs = st.optInt("collectRuns", 0) + 1;
            st.put("collectRuns", runs);
            long prevAvg = st.optLong("avgCostMs", costMs);
            st.put("avgCostMs", runs <= 1 ? costMs : (prevAvg * 3 + costMs) / 4);
            st.put("bootSession", bootId);
            if (!st.has("firstDataAt")) st.put("firstDataAt", begin);
            store.saveState(st);

            res.put("ok", true);
            res.put("scanned", scanned);
            res.put("added", added);
            res.put("ms", costMs);
            return res;
        } catch (Exception ex) {
            try {
                JSONObject st = store.state();
                st.put("lastCollectedAt", now);
                st.put("lastError", "exception: " + ex);
                store.saveState(st);
            } catch (Exception ignored) { }
            try {
                res.put("ok", false);
                res.put("error", "exception");
            } catch (Exception ignored) { }
            return res;
        }
    }

    /** 覆盖区间合并、只留最近 21 天。 */
    static void addCoverage(JSONObject st, long from, long to) throws Exception {
        JSONArray old = st.optJSONArray("coverage");
        List<long[]> list = new ArrayList<long[]>();
        if (old != null) {
            for (int i = 0; i < old.length(); i++) {
                JSONArray p = old.optJSONArray(i);
                if (p == null || p.length() < 2) continue;
                list.add(new long[]{p.optLong(0), p.optLong(1)});
            }
        }
        list.add(new long[]{from, to});
        java.util.Collections.sort(list, new java.util.Comparator<long[]>() {
            public int compare(long[] a, long[] b) { return Long.compare(a[0], b[0]); }
        });
        List<long[]> merged = new ArrayList<long[]>();
        for (long[] r : list) {
            if (merged.isEmpty() || r[0] > merged.get(merged.size() - 1)[1]) {
                merged.add(new long[]{r[0], r[1]});
            } else {
                long[] last = merged.get(merged.size() - 1);
                if (r[1] > last[1]) last[1] = r[1];
            }
        }
        long cutoff = to - 21L * 86400000L;
        JSONArray out = new JSONArray();
        for (long[] r : merged) {
            if (r[1] < cutoff) continue;
            JSONArray p = new JSONArray();
            p.put(Math.max(r[0], cutoff));
            p.put(r[1]);
            out.put(p);
        }
        st.put("coverage", out);
    }
}
