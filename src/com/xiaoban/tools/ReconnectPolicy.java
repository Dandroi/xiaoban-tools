package com.xiaoban.tools;

import com.xiaoban.tools.CommandScheduler.Status;
import java.util.Locale;
import java.util.concurrent.Callable;

/** One attempt per uninterrupted outage across Activity recreation. Called only by the UI probe. */
final class ReconnectPolicy {
    private long lastAttempt = -1;
    private String previous;

    synchronized void reset() { previous = null; }

    synchronized String after(Status status, boolean active, boolean enabled, boolean permission,
                              boolean writing, long now, Callable<String> wake) {
        if (status == Status.READY) reset();
        if (status != Status.TIMEOUT) return status.name().toLowerCase(Locale.ROOT);
        if (!active || !enabled) return "timeout";
        if (!permission) return "permission";
        if (writing) return "writing";
        if (previous != null) {
            if (!"reconnecting".equals(previous)) return previous;
            // A manual tap in the probe cache window must not cancel a scheduled verification.
            return now - lastAttempt < 1100 ? "reconnecting" : "unconfirmed";
        }
        if (lastAttempt >= 0 && now - lastAttempt < 10000) return "cooldown";
        lastAttempt = now;
        try { previous = wake.call(); }
        catch (Exception denied) { previous = "blocked"; }
        if (previous == null) previous = "blocked";
        return previous;
    }
}
