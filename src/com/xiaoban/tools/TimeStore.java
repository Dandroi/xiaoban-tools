package com.xiaoban.tools;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;

/**
 * 使用时光机的本地存储（文件都在应用私有目录 files/time/ 下）。
 *  - settings.json   记录开关、排除名单、匿名盐
 *  - state.json      采集断点、覆盖区间、最近状态
 *  - raw/yyyy-MM-dd.ndjson  原始事件，按天分片，只追加
 *  - ids/yyyy-MM-dd.txt     当天已落盘的事件 id（幂等去重）
 *
 * 所有读写都在 TimeStore.LOCK 里做，采集服务与页面查询共用一把锁。
 */
final class TimeStore {
    static final Object LOCK = new Object();
    static final int SCHEMA = 1;

    final File root;
    final File rawDir;
    final File idsDir;

    TimeStore(Context ctx) {
        this(ctx.getFilesDir());
    }

    TimeStore(File filesDir) {
        root = new File(filesDir, "time");
        rawDir = new File(root, "raw");
        idsDir = new File(root, "ids");
    }

    static String dateKey(long ts) {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(ts));
    }

    /* ---------------- 设置与状态 ---------------- */

    JSONObject settings() {
        JSONObject j = readJson(new File(root, "settings.json"));
        if (j == null) {
            j = new JSONObject();
            try {
                j.put("enabled", true);
                j.put("excluded", new JSONArray());
                j.put("salt", "");
            } catch (Exception ignored) { }
        }
        return j;
    }

    void saveSettings(JSONObject j) {
        writeJson(new File(root, "settings.json"), j);
    }

    JSONObject state() {
        JSONObject j = readJson(new File(root, "state.json"));
        if (j == null) j = new JSONObject();
        return j;
    }

    void saveState(JSONObject j) {
        writeJson(new File(root, "state.json"), j);
    }

    /* ---------------- 原始事件 ---------------- */

    static String encode(TimeEvent e) {
        StringBuilder sb = new StringBuilder(160);
        sb.append("{\"v\":").append(SCHEMA)
          .append(",\"id\":").append(JSONObject.quote(e.id == null ? "" : e.id))
          .append(",\"t\":").append(e.t)
          .append(",\"ty\":").append(JSONObject.quote(e.ty))
          .append(",\"p\":").append(e.pkg == null ? "null" : JSONObject.quote(e.pkg))
          .append(",\"c\":").append(e.cls == null ? "null" : JSONObject.quote(e.cls))
          .append(",\"i\":").append(JSONObject.quote(e.inst == null ? "" : e.inst))
          .append(",\"b\":").append(e.boot == null ? "null" : JSONObject.quote(e.boot))
          .append(",\"s\":").append(JSONObject.quote(e.src == null ? "us" : e.src));
        if (e.excluded) sb.append(",\"x\":1");
        sb.append('}');
        return sb.toString();
    }

    static TimeEvent parse(String line) {
        try {
            JSONObject o = new JSONObject(line);
            TimeEvent e = new TimeEvent();
            e.id = o.optString("id", "");
            e.t = o.optLong("t", 0);
            e.ty = o.optString("ty", "");
            e.pkg = o.isNull("p") ? null : o.optString("p", null);
            e.cls = o.isNull("c") ? null : o.optString("c", null);
            e.inst = o.optString("i", "");
            e.boot = o.isNull("b") ? null : o.optString("b", null);
            e.src = o.optString("s", "us");
            e.excluded = o.optInt("x", 0) == 1;
            if (e.ty.isEmpty() || e.t <= 0) return null;
            return e;
        } catch (Exception ex) {
            return null;
        }
    }

    /** 读取某天的全部原始事件（坏行跳过）。 */
    List<TimeEvent> loadDay(String date) {
        List<TimeEvent> out = new ArrayList<TimeEvent>();
        File f = new File(rawDir, date + ".ndjson");
        if (!f.isFile() || f.length() == 0) return out;
        BufferedReader br = null;
        try {
            br = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8));
            String line;
            while ((line = br.readLine()) != null) {
                if (line.isEmpty()) continue;
                TimeEvent e = parse(line);
                if (e != null) out.add(e);
            }
        } catch (Exception ignored) {
        } finally {
            close(br);
        }
        return out;
    }

    HashSet<String> loadIds(String date) {
        HashSet<String> ids = new HashSet<String>();
        File f = new File(idsDir, date + ".txt");
        if (!f.isFile()) return ids;
        BufferedReader br = null;
        try {
            br = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8));
            String line;
            while ((line = br.readLine()) != null) if (!line.isEmpty()) ids.add(line.trim());
        } catch (Exception ignored) {
        } finally {
            close(br);
        }
        return ids;
    }

    /**
     * 追加一批事件到某天的分片文件；已存在的事件 id 直接跳过（幂等）。
     * @return 实际新增条数
     */
    int appendEvents(String date, List<TimeEvent> events) {
        if (events == null || events.isEmpty()) return 0;
        HashSet<String> ids = loadIds(date);
        StringBuilder raw = new StringBuilder();
        StringBuilder idLines = new StringBuilder();
        int added = 0;
        for (TimeEvent e : events) {
            if (e == null || e.id == null || e.id.isEmpty()) continue;
            if (!ids.add(e.id)) continue;
            raw.append(encode(e)).append('\n');
            idLines.append(e.id).append('\n');
            added++;
        }
        if (added == 0) return 0;
        ensureDir(rawDir);
        ensureDir(idsDir);
        appendText(new File(rawDir, date + ".ndjson"), raw.toString());
        appendText(new File(idsDir, date + ".txt"), idLines.toString());
        return added;
    }

    /** 有数据的日期（升序）。 */
    List<String> dates() {
        List<String> out = new ArrayList<String>();
        File[] fs = rawDir.listFiles();
        if (fs != null) for (File f : fs) {
            String n = f.getName();
            if (n.endsWith(".ndjson") && n.length() == 17) out.add(n.substring(0, 10));
        }
        java.util.Collections.sort(out);
        return out;
    }

    long storageBytes() {
        return sizeOf(root);
    }

    private static long sizeOf(File f) {
        if (f == null || !f.exists()) return 0;
        if (f.isFile()) return f.length();
        long s = 0;
        File[] fs = f.listFiles();
        if (fs != null) for (File c : fs) s += sizeOf(c);
        return s;
    }

    /** 清空原始事件与去重 id（设置保留）。 */
    void clearRaw() {
        deleteChildren(rawDir);
        deleteChildren(idsDir);
    }

    /* ---------------- 文件小工具 ---------------- */

    static void ensureDir(File d) {
        if (d != null && !d.isDirectory()) d.mkdirs();
    }

    private static void deleteChildren(File d) {
        File[] fs = d.listFiles();
        if (fs != null) for (File f : fs) f.delete();
    }

    private static void appendText(File f, String s) {
        OutputStreamWriter w = null;
        try {
            w = new OutputStreamWriter(new FileOutputStream(f, true), StandardCharsets.UTF_8);
            w.write(s);
        } catch (Exception ignored) {
        } finally {
            close(w);
        }
    }

    private JSONObject readJson(File f) {
        if (!f.isFile()) return null;
        BufferedReader br = null;
        try {
            br = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            return new JSONObject(sb.toString());
        } catch (Exception e) {
            return null;
        } finally {
            close(br);
        }
    }

    private void writeJson(File f, JSONObject j) {
        ensureDir(root);
        OutputStreamWriter w = null;
        try {
            w = new OutputStreamWriter(new FileOutputStream(f, false), StandardCharsets.UTF_8);
            w.write(j.toString());
        } catch (Exception ignored) {
        } finally {
            close(w);
        }
    }

    static void close(java.io.Closeable c) {
        if (c != null) try { c.close(); } catch (IOException ignored) { }
    }
}
