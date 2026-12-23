package com.xiaoban.tools;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public final class SceneFileTest {
    private static int total;
    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
        System.out.println("  ✓ " + label);
        total++;
    }
    public static void main(String[] args) throws Exception {
        File dir = new File(args[0]);
        SceneFile a = new SceneFile(dir), b = new SceneFile(dir);
        String first = "{\"version\":1,\"transactionId\":\"tx-a\",\"phase\":\"prepared\"}";
        String second = first.replace("prepared", "applying");
        String wrong = first.replace("tx-a", "tx-b");
        check("none".equals(new JSONObject(a.load()).getString("state")), "初始无快照");
        check(!a.change("", second).equals("ok"), "不能跳过准备阶段");
        check(a.change("", first).equals("ok"), "写入准备记录");
        check(new JSONObject(b.load()).getString("text").equals(first), "另一页面能读到准备记录");
        check(!b.change("", wrong).equals("ok"), "新事务不能覆盖旧事务");
        check(!a.change(first, wrong).equals("ok"), "不得篡改事务编号");
        check(b.change(first, second).equals("ok"), "同一事务可以推进");
        check(!a.change(first, "").equals("ok"), "过期页面不能删除");
        check(new JSONObject(a.load()).getString("text").equals(second), "新阶段仍在");
        check(!b.change(second, "bad").equals("ok"), "坏数据不能覆盖");
        check(b.change(second, "").equals("ok"), "持有当前原文时可删除");
        check("none".equals(new JSONObject(a.load()).getString("state")), "删除后回读");
        File snapshot = new File(dir,"scene_txn.json");
        Files.write(snapshot.toPath(), new byte[0]);
        check("corrupt".equals(new JSONObject(a.load()).getString("state")), "空文件提示损坏");
        check(!a.change("", first).equals("ok"), "保留损坏文件");
        Files.write(snapshot.toPath(), new byte[512 * 1024 + 1]);
        check("corrupt".equals(new JSONObject(a.load()).getString("state")), "拒读超长文件");
        Files.write(new File(dir,"scene_txn.json.bak").toPath(), first.getBytes(StandardCharsets.UTF_8));
        check(new JSONObject(a.load()).getString("text").equals(first), "Android 旧版备份可恢复");

        byte[] raw = "小斑".getBytes(StandardCharsets.UTF_8);
        check("小斑".equals(LocalHttp.read(new ByteArrayInputStream(raw), raw.length)), "响应长度按字节计算");
        boolean rejected = false;
        try { LocalHttp.read(new ByteArrayInputStream(raw), raw.length - 1); }
        catch (IOException e) { rejected = true; }
        check(rejected, "超限响应不截断为可用数据");
        System.out.println("Android 文件和读取检查通过 " + total);
    }
}
