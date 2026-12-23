package com.xiaoban.tools;

import static com.xiaoban.tools.CommandScheduler.Kind.*;
import com.xiaoban.tools.CommandScheduler.Status;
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
            return Status.READY;
        });
        Runnable task = () -> { await(start); if (probe.check() == Status.READY) received.incrementAndGet(); };
        Thread foreground = new Thread(task), service = new Thread(task);
        foreground.start(); service.start(); start.countDown();
        foreground.join(); service.join();
        check(calls.get()==1 && received.get()==2, "守护和页面同时探测只发一条命令");
        probe.invalidate();
        check(probe.check()==Status.READY && calls.get()==2, "来回切换应用后跳过上一轮的一秒缓存");
        CommandScheduler.Probe broken = new CommandScheduler.Probe(() -> { throw new java.io.IOException(); });
        check(broken.check() == Status.UNAVAILABLE, "异常不报在线");
        check(PROBE.readMs==4500 && PROBE.seconds==3, "连接检查短超时");
        check(SUMMARY.readMs==20000 && SUMMARY.seconds==17, "首页查询缩短超时");
        check(WRITE.readMs==150000 && WRITE.seconds==120 && COMMAND.readMs==WRITE.readMs, "设备写入和回读保留原超时");
        check(GuardPolicy.suggestMillet(true,true,true,false), "升级且尚未选择时允许提示");
        check(!GuardPolicy.suggestMillet(true,true,true,true), "已经设置开或关都不再提示");
        check(!GuardPolicy.suggestMillet(true,false,true,false) &&
              !GuardPolicy.suggestMillet(false,true,true,false) &&
              !GuardPolicy.suggestMillet(true,true,false,false), "新装、系统不支持或守护关闭时不提示");
        recovery();
        System.out.println("调度与升级检查通过 " + total);
    }

    private static void recovery() {
        ReconnectPolicy policy = new ReconnectPolicy();
        AtomicInteger calls = new AtomicInteger();
        java.util.concurrent.Callable<String> wake = () -> { calls.incrementAndGet(); return "reconnecting"; };
        for (Status status : Status.values()) {
            if (status != Status.TIMEOUT) policy.after(status, true, true, true, false, 0, wake);
        }
        check(calls.get()==0, "认证、命令、端口或普通异常都不触发唤醒");
        Status timeout = Status.TIMEOUT;
        check("timeout".equals(policy.after(timeout, false, true, true, false, 0, wake)) &&
              "timeout".equals(policy.after(timeout, true, false, true, false, 0, wake)) &&
              "permission".equals(policy.after(timeout, true, true, false, false, 0, wake)) &&
              calls.get()==0, "不可见、未启用或权限被撤销均不唤醒");
        DeviceGate gate = new DeviceGate();
        Object owner = new Object();
        gate.begin(owner);
        gate.submitted(owner);
        gate.end(owner);
        check("writing".equals(policy.after(timeout, true, true, true, gate.busy(), 0, wake)) &&
              calls.get()==0, "旧页面已退出但设备写入尚未结束时禁止唤醒");
        gate.finished(owner);
        check("reconnecting".equals(policy.after(timeout, true, true, true, gate.busy(), 100, wake))
              && calls.get()==1, "两项检查都超时且符合条件时只请求唤醒，不算作在线");
        check("reconnecting".equals(policy.after(timeout, true, true, true, false, 900, wake)) &&
              calls.get()==1, "缓存窗口内再次点击不会多发请求");
        check("unconfirmed".equals(policy.after(timeout, true, true, true, false, 6200, wake)) &&
              "unconfirmed".equals(policy.after(timeout, true, true, true, false, 60100, wake)) &&
              calls.get()==1, "尚未恢复的同一轮断联不会反复请求");
        check("ready".equals(policy.after(Status.READY, true, true, true, false, 60200, wake)) &&
              "reconnecting".equals(policy.after(timeout, true, true, true, false, 60201, wake)) &&
              calls.get()==2, "真正恢复后下一次断联可以再次唤醒");
        policy.after(Status.READY, true, true, true, false, 62000, wake);
        check("cooldown".equals(policy.after(timeout, true, true, true, false, 63100, wake)) &&
              calls.get()==2, "短时抖动受冷却时间保护");
        check("blocked".equals(policy.after(timeout, true, true, true, false, 81000,
                  () -> { throw new SecurityException(); })) &&
              "blocked".equals(policy.after(timeout, true, true, true, false, 99000, wake)) &&
              calls.get()==2, "系统阻止启动时安全退出并停止重复尝试");
        policy.reset();
        check("stopped".equals(policy.after(timeout, true, true, true, false, 99000, () -> "stopped"))
              && "stopped".equals(policy.after(timeout, true, true, true, false, 129000, wake))
              && calls.get()==2, "尊重强行停止并保留对应提示");
    }
}
