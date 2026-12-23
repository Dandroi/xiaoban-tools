package com.xiaoban.tools;

import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.inputmethod.InputMethodManager;
import android.view.inputmethod.InputMethodInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/** 使用时光机：页面用的读写接口（由 MainActivity 的 Native.timeRequest 调进来）。 */
final class TimeApi {
    private static final int MAX_TIMELINE = 600;
    private static final int MAX_ICONS = 400;
    private static final HashMap<String, String> ICON_CACHE = new HashMap<String, String>();

    private TimeApi() {}

    static String handle(Context ctx, String op, String arg) {
        try {
            synchronized (TimeStore.LOCK) {
                if ("state".equals(op)) return state(ctx).toString();
                if ("day".equals(op)) return day(ctx, arg);
                if ("setEnabled".equals(op)) return setEnabled(ctx, "1".equals(arg)).toString();
                if ("setExcluded".equals(op)) return setExcluded(ctx, arg).toString();
                if ("collect".equals(op)) return TimeCollector.collectLocked(ctx, new TimeStore(ctx)).toString();
                if ("clear".equals(op)) return clear(ctx, arg).toString();
                if ("export".equals(op)) return export(ctx).toString();
                if ("icons".equals(op)) return icons(ctx, arg);
                return "{\"e\":\"unknown_op\"}";
            }
        } catch (Exception e) {
            try { return new JSONObject().put("e", String.valueOf(e)).toString(); }
            catch (Exception ignored) { return "{\"e\":\"fail\"}"; }
        }
    }

    /* ---------------- state ---------------- */

    static JSONObject state(Context ctx) throws Exception {
        TimeStore store = new TimeStore(ctx);
        JSONObject st = store.state();
        JSONObject se = store.settings();
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("enabled", se.optBoolean("enabled", true));
        out.put("excluded", se.optJSONArray("excluded") == null ? new JSONArray() : se.optJSONArray("excluded"));
        out.put("permission", TimeCollector.usageAllowed(ctx));
        out.put("running", TimeService.isRunning());
        out.put("lastSuccessAt", st.optLong("lastSuccessAt", 0));
        out.put("lastCollectedAt", st.optLong("lastCollectedAt", 0));
        out.put("lastError", st.optString("lastError", ""));
        out.put("lastAdded", st.optInt("lastAdded", 0));
        out.put("lastScanned", st.optInt("lastScanned", 0));
        out.put("lastCostMs", st.optLong("lastCostMs", 0));
        out.put("avgCostMs", st.optLong("avgCostMs", 0));
        out.put("runs", st.optInt("collectRuns", 0));
        out.put("storageBytes", store.storageBytes());
        out.put("dates", new JSONArray(store.dates()));
        JSONArray cov = st.optJSONArray("coverage");
        if (cov != null && cov.length() > 0) {
            JSONArray first = cov.optJSONArray(0);
            if (first != null && first.length() >= 2) out.put("coverageStart", first.optLong(0));
            if (first != null && first.length() >= 1) out.put("dateCount", store.dates().size());
        }
        out.put("schema", TimeStore.SCHEMA);
        return out;
    }

    /* ---------------- day ---------------- */

    static String day(Context ctx, String date) throws Exception {
        if (date == null || !date.matches("\\d{4}-\\d{2}-\\d{2}")) return "{\"e\":\"bad_date\"}";
        SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        fmt.setLenient(false);
        Calendar cal = Calendar.getInstance();
        Date parsed;
        try { parsed = fmt.parse(date); } catch (Exception ex) { return "{\"e\":\"bad_date\"}"; }
        cal.setTime(parsed);
        cal.set(Calendar.HOUR_OF_DAY, 0);
        cal.set(Calendar.MINUTE, 0);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        long dayStart = cal.getTimeInMillis();
        if (!fmt.format(new Date(dayStart)).equals(date)) return "{\"e\":\"bad_date\"}";

        Calendar tc = Calendar.getInstance();
        tc.set(Calendar.HOUR_OF_DAY, 0); tc.set(Calendar.MINUTE, 0);
        tc.set(Calendar.SECOND, 0); tc.set(Calendar.MILLISECOND, 0);
        long todayStart = tc.getTimeInMillis();
        long now = System.currentTimeMillis();

        Calendar nc = (Calendar) cal.clone();
        nc.add(Calendar.DAY_OF_YEAR, 1);
        long nextStart = nc.getTimeInMillis();

        long dayEnd;
        boolean future = dayStart > todayStart;
        if (future) dayEnd = dayStart;
        else if (dayStart == todayStart) dayEnd = Math.max(now, dayStart);
        else dayEnd = nextStart;

        TimeStore store = new TimeStore(ctx);
        JSONObject out = new JSONObject();
        out.put("date", date);
        out.put("dayStart", dayStart);
        out.put("dayEnd", dayEnd);
        out.put("future", future);

        JSONArray hours = new JSONArray();
        for (int i = 0; i < 24; i++) hours.put(0);
        JSONArray ranking = new JSONArray();
        JSONArray timeline = new JSONArray();

        TimeSessions.Day built = null;
        if (!future) {
            List<TimeEvent> events = new ArrayList<TimeEvent>();
            // 前一天的事件带进来还原跨日状态
            long prevProbe = dayStart - 12L * 3600000L;
            events.addAll(store.loadDay(TimeStore.dateKey(prevProbe)));
            events.addAll(store.loadDay(date));
            Collections.sort(events, new Comparator<TimeEvent>() {
                public int compare(TimeEvent a, TimeEvent b) { return Long.compare(a.t, b.t); }
            });
            built = TimeSessions.build(events, dayStart, dayEnd, launchers(ctx), overlays(ctx));
        }

        JSONObject ov = new JSONObject();
        if (built != null) {
            ov.put("effectiveMs", built.effectiveMs);
            ov.put("unknownMs", built.unknownMs);
            ov.put("unlockCount", built.unlockCount);
            ov.put("switchCount", built.switchCount);
            ov.put("appCount", built.appCount);

            for (int i = 0; i < 24; i++) hours.put(i, built.hourMs[i]);

            PackageManager pm = ctx.getPackageManager();
            long denom = Math.max(1, built.effectiveMs);

            List<Map.Entry<String, Long>> apps = new ArrayList<Map.Entry<String, Long>>(built.appMs.entrySet());
            Collections.sort(apps, new Comparator<Map.Entry<String, Long>>() {
                public int compare(Map.Entry<String, Long> a, Map.Entry<String, Long> b) {
                    return Long.compare(b.getValue(), a.getValue());
                }
            });
            for (Map.Entry<String, Long> en : apps) {
                JSONObject o = new JSONObject();
                o.put("pkg", en.getKey());
                o.put("label", label(pm, en.getKey()));
                o.put("ms", en.getValue());
                o.put("pct", Math.round(en.getValue() * 1000.0 / denom) / 10.0);
                ranking.put(o);
            }
            long exTotal = 0;
            for (Long v : built.excludedMs.values()) exTotal += v;
            if (exTotal > 0) {
                JSONObject o = new JSONObject();
                o.put("pkg", "@excluded");
                o.put("label", "已排除应用");
                o.put("ms", exTotal);
                o.put("pct", Math.round(exTotal * 1000.0 / denom) / 10.0);
                ranking.put(o);
            }

            // 时间线：会话 + 锁屏/解锁标记，倒序
            List<Object[]> items = new ArrayList<Object[]>();
            for (TimeSessions.Session s : built.sessions) {
                JSONObject o = new JSONObject();
                o.put("k", "s");
                o.put("kind", s.kind);
                o.put("pkg", s.pkg == null ? JSONObject.NULL : s.pkg);
                o.put("label", sessionLabel(pm, s));
                o.put("s", s.start);
                o.put("e", s.end);
                o.put("d", s.dur());
                o.put("inc", s.incomplete);
                o.put("conf", s.confidence);
                items.add(new Object[]{s.start, o});
            }
            for (TimeSessions.Mark m : built.marks) {
                JSONObject o = new JSONObject();
                o.put("k", "m");
                o.put("ty", "UNLOCK".equals(m.ty) ? "unlock" : "lock");
                o.put("t", m.t);
                items.add(new Object[]{m.t, o});
            }
            Collections.sort(items, new Comparator<Object[]>() {
                public int compare(Object[] a, Object[] b) { return Long.compare((Long) b[0], (Long) a[0]); }
            });
            int limit = Math.min(items.size(), MAX_TIMELINE);
            for (int i = 0; i < limit; i++) timeline.put(items.get(i)[1]);
            out.put("more", items.size() > limit);
        }
        out.put("overview", ov);
        out.put("hours", hours);
        out.put("ranking", ranking);
        out.put("timeline", timeline);

        // 数据完整性：采集覆盖区间与当天重叠的比例
        JSONObject comp = new JSONObject();
        if (!future) {
            JSONObject st = store.state();
            JSONArray cov = st.optJSONArray("coverage");
            long span = Math.max(1, dayEnd - dayStart);
            long covered = 0;
            if (cov != null) {
                for (int i = 0; i < cov.length(); i++) {
                    JSONArray p = cov.optJSONArray(i);
                    if (p == null || p.length() < 2) continue;
                    long lo = Math.max(dayStart, p.optLong(0));
                    long hi = Math.min(dayEnd, p.optLong(1));
                    if (hi > lo) covered += hi - lo;
                }
            }
            double ratio = covered * 1.0 / span;
            comp.put("ratio", Math.round(ratio * 1000.0) / 1000.0);
            comp.put("coveredMs", covered);
            comp.put("spanMs", span);
            comp.put("level", ratio >= 0.99 ? "full" : (ratio <= 0.01 ? "none" : "partial"));
        } else {
            comp.put("ratio", 0); comp.put("level", "none"); comp.put("coveredMs", 0); comp.put("spanMs", 0);
        }
        out.put("completeness", comp);
        return out.toString();
    }

    private static String label(PackageManager pm, String pkg) {
        try {
            ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
            return pm.getApplicationLabel(ai).toString();
        } catch (Exception e) {
            return pkg == null ? "未知" : pkg;
        }
    }

    private static String sessionLabel(PackageManager pm, TimeSessions.Session s) {
        if (TimeSessions.KIND_UNKNOWN.equals(s.kind)) return "未知区间";
        if (TimeSessions.KIND_HOME.equals(s.kind)) return "桌面";
        if (TimeSessions.KIND_EXCLUDED.equals(s.kind)) return "已排除应用";
        return label(pm, s.pkg);
    }

    private static Set<String> launchers(Context ctx) {
        HashSet<String> out = new HashSet<String>();
        try {
            Intent i = new Intent(Intent.ACTION_MAIN);
            i.addCategory(Intent.CATEGORY_HOME);
            List<ResolveInfo> rs = ctx.getPackageManager().queryIntentActivities(i, 0);
            if (rs != null) for (ResolveInfo r : rs) {
                if (r.activityInfo != null && r.activityInfo.packageName != null) out.add(r.activityInfo.packageName);
            }
        } catch (Exception ignored) { }
        out.add("com.miui.home");
        return out;
    }

    private static Set<String> overlays(Context ctx) {
        HashSet<String> out = new HashSet<String>();
        out.add("com.android.systemui");
        try {
            InputMethodManager imm = (InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                List<InputMethodInfo> list = imm.getEnabledInputMethodList();
                if (list != null) for (InputMethodInfo imi : list) {
                    if (imi.getPackageName() != null) out.add(imi.getPackageName());
                }
            }
        } catch (Exception ignored) { }
        return out;
    }

    /* ---------------- 开关 / 排除名单 ---------------- */

    static JSONObject setEnabled(Context ctx, boolean on) throws Exception {
        TimeStore store = new TimeStore(ctx);
        JSONObject se = store.settings();
        se.put("enabled", on);
        store.saveSettings(se);
        if (on) {
            TimeService.start(ctx);
            TimeCollector.collectLocked(ctx, store);
        } else {
            TimeService.stop(ctx);
        }
        return state(ctx);
    }

    static JSONObject setExcluded(Context ctx, String arg) throws Exception {
        TimeStore store = new TimeStore(ctx);
        JSONObject se = store.settings();
        JSONArray arr = new JSONArray(arg == null ? "[]" : arg);
        JSONArray clean = new JSONArray();
        for (int i = 0; i < arr.length(); i++) {
            String p = arr.optString(i, "");
            if (p.matches("[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+){1,}")) clean.put(p);
        }
        HashSet<String> old = new HashSet<String>();
        JSONArray oldArr = se.optJSONArray("excluded");
        if (oldArr != null) for (int i = 0; i < oldArr.length(); i++) old.add(oldArr.optString(i));
        String salt = se.optString("salt", "");
        if (salt.isEmpty()) {
            salt = Long.toHexString(new java.util.Random().nextLong()) + Long.toHexString(System.currentTimeMillis());
            se.put("salt", salt);
        }
        List<String> newly = new ArrayList<String>();
        for (int i = 0; i < clean.length(); i++) {
            String p = clean.optString(i);
            if (!old.contains(p)) newly.add(p);
        }
        se.put("excluded", clean);
        store.saveSettings(se);
        if (!newly.isEmpty()) scrubHistory(store, salt, newly);
        return state(ctx);
    }

    /** 把新加入排除名单的应用从历史原始事件里抹掉包名（只留匿名 token）。 */
    private static void scrubHistory(TimeStore store, String salt, List<String> pkgs) {
        Map<String, String> tokens = new HashMap<String, String>();
        for (String p : pkgs) tokens.put(p, TimeIds.anonToken(salt, p));
        for (String date : store.dates()) {
            File f = new File(store.rawDir, date + ".ndjson");
            if (!f.isFile() || f.length() == 0) continue;
            List<String> lines = new ArrayList<String>();
            boolean changed = false;
            java.io.BufferedReader br = null;
            try {
                br = new java.io.BufferedReader(new java.io.InputStreamReader(new FileInputStream(f), "UTF-8"));
                String line;
                while ((line = br.readLine()) != null) {
                    if (line.isEmpty()) continue;
                    String tok = null;
                    for (Map.Entry<String, String> en : tokens.entrySet()) {
                        if (line.contains("\"p\":\"" + en.getKey() + "\"")) { tok = en.getValue(); break; }
                    }
                    if (tok == null) { lines.add(line); continue; }
                    TimeEvent ev = TimeStore.parse(line);
                    if (ev == null) { lines.add(line); continue; }
                    ev.excluded = true;
                    ev.pkg = tok;
                    ev.cls = null;
                    ev.inst = "";
                    lines.add(TimeStore.encode(ev));
                    changed = true;
                }
            } catch (Exception ignored) {
            } finally {
                TimeStore.close(br);
            }
            if (changed) writeLines(f, lines);
        }
    }

    private static void writeLines(File f, List<String> lines) {
        File tmp = new File(f.getParentFile(), f.getName() + ".tmp");
        java.io.OutputStreamWriter w = null;
        try {
            w = new java.io.OutputStreamWriter(new FileOutputStream(tmp, false), "UTF-8");
            for (String l : lines) { w.write(l); w.write('\n'); }
            w.close();
            w = null;
            if (f.exists()) f.delete();
            tmp.renameTo(f);
        } catch (Exception e) {
            try { if (w != null) w.close(); } catch (Exception ignored) { }
            if (f.exists()) { /* 保留原文件，不丢数据 */ }
        }
    }

    /* ---------------- 清空 ---------------- */

    static JSONObject clear(Context ctx, String arg) throws Exception {
        if (!"confirm".equals(arg)) return new JSONObject().put("e", "need_confirm");
        TimeStore store = new TimeStore(ctx);
        store.clearRaw();
        JSONObject st = store.state();
        st.put("watermark", 0);
        st.put("coverage", new JSONArray());
        st.put("collectRuns", 0);
        st.put("lastScanned", 0);
        st.put("lastAdded", 0);
        st.put("lastError", "");
        st.put("noBackfillBefore", System.currentTimeMillis());
        st.remove("firstDataAt");
        store.saveState(st);
        return state(ctx);
    }

    /* ---------------- 导出 ---------------- */

    static JSONObject export(Context ctx) throws Exception {
        TimeStore store = new TimeStore(ctx);
        String stamp = new SimpleDateFormat("yyyyMMdd-HHmm", Locale.US).format(new Date());
        String name = "xiaoban-time-" + stamp + ".zip";
        File tmp = new File(ctx.getCacheDir(), "time-export.zip");
        ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(tmp));
        try {
            for (String date : store.dates()) {
                File f = new File(store.rawDir, date + ".ndjson");
                if (!f.isFile()) continue;
                zos.putNextEntry(new ZipEntry("raw/" + date + ".ndjson"));
                copy(new FileInputStream(f), zos);
                zos.closeEntry();
            }
            JSONObject st = new JSONObject(store.state().toString());
            zos.putNextEntry(new ZipEntry("state.json"));
            zos.write(st.toString(1).getBytes("UTF-8"));
            zos.closeEntry();
            JSONObject se = new JSONObject(store.settings().toString());
            se.remove("salt");
            zos.putNextEntry(new ZipEntry("settings.json"));
            zos.write(se.toString(1).getBytes("UTF-8"));
            zos.closeEntry();
            // 派生摘要（方便离线看；不是唯一数据源，随时可由原始事件重建）
            JSONArray sums = new JSONArray();
            List<String> ds = store.dates();
            for (int i = Math.max(0, ds.size() - 14); i < ds.size(); i++) {
                try {
                    JSONObject dd = new JSONObject(day(ctx, ds.get(i)));
                    JSONObject sm = new JSONObject();
                    sm.put("date", ds.get(i));
                    sm.put("overview", dd.opt("overview"));
                    sm.put("hours", dd.opt("hours"));
                    sm.put("ranking", dd.opt("ranking"));
                    sm.put("completeness", dd.opt("completeness"));
                    sums.put(sm);
                } catch (Exception ignored) { }
            }
            zos.putNextEntry(new ZipEntry("summary.json"));
            zos.write(sums.toString(1).getBytes("UTF-8"));
            zos.closeEntry();
            zos.putNextEntry(new ZipEntry("README.txt"));
            zos.write(("小斑工具 · 使用时光机导出\n格式：raw/yyyy-MM-dd.ndjson 每行一个事件\n字段：id 事件id t 毫秒时间戳 ty 类型 p 包名(已排除为匿名token) c Activity类名 i 实例 b 开机会话 s 来源 x=1 已排除\n")
                    .getBytes("UTF-8"));
            zos.closeEntry();
        } finally {
            try { zos.close(); } catch (Exception ignored) { }
        }
        long size = tmp.length();
        String where;
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, "application/zip");
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (uri == null) throw new Exception("无法写入下载目录");
            OutputStream os = ctx.getContentResolver().openOutputStream(uri);
            try { copy(new FileInputStream(tmp), os); } finally { try { if (os != null) os.close(); } catch (Exception ignored) { } }
            where = "下载/" + name;
        } else {
            File dir = ctx.getExternalFilesDir(null);
            File dst = new File(dir, name);
            copy(new FileInputStream(tmp), new FileOutputStream(dst));
            where = dst.getAbsolutePath();
        }
        tmp.delete();
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("name", name);
        out.put("size", size);
        out.put("where", where);
        return out;
    }

    private static void copy(InputStream in, OutputStream out) throws Exception {
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        try { in.close(); } catch (Exception ignored) { }
        out.flush();
    }

    /* ---------------- 应用图标（base64 data URI） ---------------- */

    static String icons(Context ctx, String csv) throws Exception {
        JSONObject out = new JSONObject();
        if (csv == null) return out.toString();
        PackageManager pm = ctx.getPackageManager();
        String[] parts = csv.split(",");
        int n = 0;
        for (String pkg : parts) {
            if (pkg.isEmpty() || n >= 60) continue;
            n++;
            String data = ICON_CACHE.get(pkg);
            if (data == null) {
                data = iconData(pm, pkg);
                if (data != null && ICON_CACHE.size() < MAX_ICONS) ICON_CACHE.put(pkg, data);
            }
            if (data != null) out.put(pkg, data);
        }
        return out.toString();
    }

    private static String iconData(PackageManager pm, String pkg) {
        try {
            Drawable d = pm.getApplicationIcon(pkg);
            int sz = 64;
            Bitmap bmp = Bitmap.createBitmap(sz, sz, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(bmp);
            d.setBounds(0, 0, sz, sz);
            d.draw(c);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.PNG, 100, bos);
            bmp.recycle();
            String b64 = android.util.Base64.encodeToString(bos.toByteArray(), android.util.Base64.NO_WRAP);
            return "data:image/png;base64," + b64;
        } catch (Throwable t) {
            return null;
        }
    }
}
