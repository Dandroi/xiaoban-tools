package com.xiaoban.tools;

import android.util.AtomicFile;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Objects;

/** The exact snapshot read by the caller is the precondition for every mutation. */
final class SceneFile {
    private static final Object LOCK = new Object();
    private static final int LIMIT = 512 * 1024;
    private final File base;
    private final AtomicFile file;

    SceneFile(File dir) {
        base = new File(dir, "scene_txn.json");
        file = new AtomicFile(base);
    }

    private String read() throws IOException {
        try (FileInputStream in = file.openRead()) {
            ByteArrayOutputStream dst = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) {
                if (dst.size() + n > LIMIT) throw new IOException("size");
                dst.write(buf, 0, n);
            }
            if (dst.size() == 0) throw new IOException("empty");
            return new String(dst.toByteArray(), StandardCharsets.UTF_8);
        } catch (FileNotFoundException e) {
            if (base.exists() || new File(base + ".bak").exists() || new File(base + ".new").exists()) throw e;
            return null;
        }
    }

    String load() {
        synchronized (LOCK) {
            try {
                String value = read();
                if (value == null) return "{\"state\":\"none\"}";
                return new JSONObject().put("state", "ok").put("text", value).toString();
            } catch (Exception e) {
                return "{\"state\":\"corrupt\"}";
            }
        }
    }

    // An empty expected string means no file. An empty replacement means delete.
    String change(String expected, String replacement) {
        if (expected == null || replacement == null) return "err:arguments";
        synchronized (LOCK) {
            try {
                String old = read();
                if (!Objects.equals(old, expected.isEmpty() ? null : expected)) return "err:changed";
                if (replacement.isEmpty()) {
                    if (old == null) return "err:missing";
                    file.delete();
                    return read() == null ? "ok" : "err:delete";
                }
                byte[] data = replacement.getBytes(StandardCharsets.UTF_8);
                if (data.length > LIMIT) return "err:size";
                JSONObject next = new JSONObject(replacement);
                if (next.getInt("version") != 1 || next.getString("transactionId").isEmpty()) return "err:format";
                if (old == null && !"prepared".equals(next.getString("phase"))) return "err:phase";
                if (old != null && !next.getString("transactionId").equals(new JSONObject(old).getString("transactionId")))
                    return "err:changed";
                FileOutputStream out = file.startWrite();
                try {
                    out.write(data);
                    file.finishWrite(out);
                } catch (Exception e) {
                    file.failWrite(out);
                    return "err:write";
                }
                return replacement.equals(read()) ? "ok" : "err:verify";
            } catch (Exception e) {
                return "err:storage";
            }
        }
    }
}
