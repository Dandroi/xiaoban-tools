package com.xiaoban.tools;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

/** Per-Activity workers. An optional dashboard query cannot consume a probe or device slot. */
final class CommandScheduler {
    enum Kind {
        // Server timeout (s), HTTP inactivity timeout (ms), maximum time queued (ms).
        PROBE(3, 4500, 1000),
        SUMMARY(17, 20000, 5000),
        COMMAND(120, 150000, 5000),
        WRITE(120, 150000, 5000);

        final int seconds, readMs, queueMs;
        Kind(int seconds, int readMs, int queueMs) {
            this.seconds = seconds;
            this.readMs = readMs;
            this.queueMs = queueMs;
        }
    }

    private final LongSupplier clock;

    CommandScheduler() { this(System::nanoTime); }
    CommandScheduler(LongSupplier clock) { this.clock = clock; }

    private final ExecutorService probes = workers(1, 1);
    private final ExecutorService summaries = workers(2, 8);
    private final ExecutorService commands = workers(2, 8);
    private final ExecutorService writes = workers(1, 2);

    static ExecutorService workers(int count, int limit) {
        ThreadPoolExecutor e = new ThreadPoolExecutor(count, count, 30, TimeUnit.SECONDS,
                new ArrayBlockingQueue<Runnable>(limit));
        e.allowCoreThreadTimeOut(true);
        return e;
    }

    void execute(Kind kind, Runnable run, Runnable expired) {
        final long queuedAt = clock.getAsLong();
        ExecutorService lane;
        switch (kind) {
            case PROBE: lane = probes; break;
            case SUMMARY: lane = summaries; break;
            case WRITE: lane = writes; break;
            default: lane = commands;
        }
        lane.execute(() -> {
            long elapsed = TimeUnit.NANOSECONDS.toMillis(clock.getAsLong() - queuedAt);
            if (elapsed >= kind.queueMs) expired.run();
            else run.run();
        });
    }

    void close() {
        probes.shutdownNow();
        summaries.shutdownNow();
        commands.shutdownNow();
        // Queued writes must reach their completion hook even when the page has closed.
        writes.shutdown();
    }

    /** Only called from background threads. A foreground check and the service share one probe. */
    static final class Probe {
        private final Callable<Boolean> fetch;
        private long finishedAt;
        private boolean checked, ready;

        Probe(Callable<Boolean> fetch) { this.fetch = fetch; }

        synchronized boolean check() {
            if (checked && System.nanoTime() - finishedAt < TimeUnit.SECONDS.toNanos(1)) return ready;
            try {
                ready = Boolean.TRUE.equals(fetch.call());
            } catch (Exception unavailable) {
                ready = false;
            }
            checked = true;
            finishedAt = System.nanoTime();
            return ready;
        }
    }
}
