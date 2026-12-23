package com.xiaoban.tools;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicInteger;

public final class RuntimeTest {
    static int total;
    static void expect(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
        System.out.println("  ✓ " + label);
        total++;
    }
    public static void main(String[] args) throws Exception {
        DeviceGate g = new DeviceGate();
        Object a = new Object(), b = new Object();
        expect(g.begin(a), "第一页面占用写入权");
        expect(!g.begin(b) && !g.submitted(b), "另一页面不能插入");
        expect(g.submitted(a), "持有者能提交");
        g.end(a);
        expect(!g.begin(b) && !g.submitted(a), "页面关闭，原请求尚未结束");
        g.finished(b);
        expect(!g.begin(b), "别的页面无法提前释放");
        g.finished(a);
        expect(g.begin(b), "原请求结束后新页面取得写入权");
        g.end(a);
        expect(g.owns(b), "旧回调不会误释放新页面");
        g.end(b);
        CountDownLatch start = new CountDownLatch(1);
        AtomicInteger acquired = new AtomicInteger();
        Thread[] ts = new Thread[24];
        for (int i = 0; i < ts.length; i++) {
            ts[i] = new Thread(() -> {
                try { start.await(); } catch (InterruptedException e) { throw new AssertionError(e); }
                if (g.begin(new Object())) acquired.incrementAndGet();
            });
            ts[i].start();
        }
        start.countDown();
        for (Thread t : ts) t.join();
        expect(acquired.get() == 1, "24 个并发请求只有一个持有者");

        GuardPolicy p = new GuardPolicy();
        expect("ready".equals(p.probe(true)) && p.probe(true).isEmpty(), "连续正常不重复发通知");
        expect("checking".equals(p.probe(false)), "一次失败先复核");
        expect("down".equals(p.probe(false)) && p.probe(false).isEmpty(), "连续失败只提醒一次");
        expect("ready".equals(p.probe(true)), "恢复时更新通知");
        expect(!p.maintenanceDue(1,false), "未启用白名单维护时不工作");
        expect(p.maintenanceDue(5,true) && !p.maintenanceDue(300004,true), "五分钟内不重复维护");
        expect(p.maintenanceDue(300005,true), "到期后允许核对");
        expect(GuardPolicy.normalize(null)==null && GuardPolicy.normalize("null")==null &&
               GuardPolicy.normalize("")==null, "缺失或陌生格式不写入");
        String normal = "org.sample,com.termux,com.termux.api";
        expect(normal.equals(GuardPolicy.normalize("org.sample, com.termux,org.sample")), "保留原名单、去重、补齐");
        expect(normal.equals(GuardPolicy.normalize(normal)), "名单维护幂等");
        System.out.println("Java 通过 " + total);
    }
}
