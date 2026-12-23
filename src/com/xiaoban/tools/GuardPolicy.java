package com.xiaoban.tools;

import java.util.LinkedHashSet;

final class GuardPolicy {
    static final long RECHECK_MS = 300000L;
    private int misses;
    private boolean checked;
    private long nextFix;

    // An explicit off is a choice too. No writes are enabled by an upgrade.
    static boolean suggestMillet(boolean supported, boolean upgraded, boolean guardian, boolean hasChoice) {
        return supported && upgraded && guardian && !hasChoice;
    }

    // Only notify on transitions. One failed probe is not an outage.
    String probe(boolean ok) {
        boolean first = !checked;
        checked = true;
        if (ok) {
            int previous = misses;
            misses = 0;
            return first || previous > 0 ? "ready" : "";
        }
        if (misses >= 2) return "";
        return ++misses == 1 ? "checking" : "down";
    }

    boolean maintenanceDue(long now, boolean enabled) {
        if (!enabled) { nextFix = 0; return false; }
        if (now < nextFix) return false;
        nextFix = now + RECHECK_MS;
        return true;
    }

    // Reject unfamiliar formats. Never manufacture a vendor setting on another ROM.
    static String normalize(String raw) {
        if (raw == null || raw.trim().isEmpty()) return null;
        LinkedHashSet<String> names = new LinkedHashSet<>();
        for (String item : raw.split(",")) {
            String p = item.trim();
            if (p.isEmpty()) continue;
            if (!p.matches("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+")) return null;
            names.add(p);
        }
        if (names.isEmpty()) return null;
        names.add("com.termux");
        names.add("com.termux.api");
        return String.join(",", names);
    }
}
