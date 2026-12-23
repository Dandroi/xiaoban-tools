package com.xiaoban.tools;

import static com.xiaoban.tools.CommandScheduler.Kind.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

public final class SchedulerTest {
    private static int total;
    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
        total++;
        System.out.println("  ✓ " + label);
    }

    private static void await(CountDownLatch signal) {
        try {
            if (!signal.await(8,TimeUnit.SECONDS)) throw new AssertionError("等待测试信号超时");
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }

    public static void main(String[] args) throws Exception {
        AtomicLong clock = new AtomicLong();
        CommandScheduler dispatcher = new CommandScheduler(clock::get);
        CountDownLatch stuck = new CountDownLatch(2), release = new CountDownLatch(1);
        CountDownLatch probed = new CountDownLatch(1), read = new CountDownLatch(1), written = new CountDownLatch(1);
        AtomicInteger expiredTooEarly = new AtomicInteger();
        try {
            for (int i = 0; i < 2; i++) {
                dispatcher.execute(SUMMARY, () -> { stuck.countDown(); await(release); }, expiredTooEarly::incrementAndGet);
            }
            check(stuck.await(2,TimeUnit.SECONDS),"两条首页查询同时挂起");
            CountDownLatch expired = new CountDownLatch(8);
            AtomicInteger ran = new AtomicInteger();
            for (int i = 0; i < 8; i++) dispatcher.execute(SUMMARY, ran::incrementAndGet, expired::countDown);
            boolean full = false;
            try { dispatcher.execute(SUMMARY, ran::incrementAndGet, expired::countDown); }
            catch (RejectedExecutionException expected) { full = true; }
            check(full, "摘要队列有上限，满时直接拒绝");
            dispatcher.execute(PROBE, probed::countDown, expiredTooEarly::incrementAndGet);
            dispatcher.execute(COMMAND, read::countDown, expiredTooEarly::incrementAndGet);
            dispatcher.execute(WRITE, written::countDown, expiredTooEarly::incrementAndGet);
            check(probed.await(2,TimeUnit.SECONDS), "首页查询阻塞时连接检查仍能完成");
            check(read.await(2,TimeUnit.SECONDS), "首页查询阻塞时设备核对仍能执行");
            check(written.await(2,TimeUnit.SECONDS), "首页查询阻塞时场景写入独立执行");
            clock.set(TimeUnit.MILLISECONDS.toNanos(SUMMARY.queueMs));
            release.countDown();
            check(expired.await(2,TimeUnit.SECONDS) && ran.get() == 0 && expiredTooEarly.get() == 0,
                    "过期查询都被丢弃，无补发");
            CountDownLatch fresh = new CountDownLatch(1);
            dispatcher.execute(SUMMARY, fresh::countDown, expiredTooEarly::incrementAndGet);
            check(fresh.await(2,TimeUnit.SECONDS), "线程释放后新查询可用");
        } finally { release.countDown(); dispatcher.close(); }
        boolean rejected = false;
        try { dispatcher.execute(PROBE, () -> {}, () -> {}); }
        catch (RejectedExecutionException expected) { rejected = true; }
        check(rejected, "关闭后不再接收探测");

        CountDownLatch start = new CountDownLatch(1);
        AtomicInteger calls = new AtomicInteger(), received = new AtomicInteger();
        CommandScheduler.Probe probe = new CommandScheduler.Probe(() -> {
            calls.incrementAndGet();
            return true;
        });
        Runnable task = () -> { await(start); if (probe.check()) received.incrementAndGet(); };
        Thread foreground = new Thread(task), service = new Thread(task);
        foreground.start(); service.start(); start.countDown();
        foreground.join(); service.join();
        check(calls.get()==1 && received.get()==2, "守护和页面同时探测只发一条命令");
        CommandScheduler.Probe broken = new CommandScheduler.Probe(() -> { throw new java.io.IOException(); });
        check(!broken.check(), "异常不报在线");
        check(PROBE.readMs==4500 && PROBE.seconds==3, "连接检查短超时");
        check(SUMMARY.readMs==20000 && SUMMARY.seconds==17, "首页查询缩短超时");
        check(WRITE.readMs==150000 && WRITE.seconds==120 && COMMAND.readMs==WRITE.readMs, "设备写入和回读保留原超时");
        check(GuardPolicy.suggestMillet(true,true,true,false), "升级且尚未选择时允许提示");
        check(!GuardPolicy.suggestMillet(true,true,true,true), "已经设置开或关都不再提示");
        check(!GuardPolicy.suggestMillet(true,false,true,false) &&
              !GuardPolicy.suggestMillet(false,true,true,false) &&
              !GuardPolicy.suggestMillet(true,true,false,false), "新装、系统不支持或守护关闭时不提示");
        System.out.println("调度与升级检查通过 " + total);
    }
}
