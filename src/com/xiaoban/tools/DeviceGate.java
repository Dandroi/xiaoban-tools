package com.xiaoban.tools;

/** One process-wide writer. Closing a page never releases its in-flight request early. */
final class DeviceGate {
    private Object owner;
    private int pending;
    private boolean closing;

    synchronized boolean begin(Object page) {
        if (owner != null || page == null) return false;
        owner = page;
        closing = false;
        return true;
    }

    synchronized boolean busy() { return owner != null; }

    synchronized boolean owns(Object page) {
        return owner != null && owner == page && !closing;
    }

    synchronized boolean submitted(Object page) {
        if (!owns(page)) return false;
        pending++;
        return true;
    }

    synchronized void finished(Object page) {
        if (owner != page || pending == 0) return;
        if (--pending == 0 && closing) owner = null;
    }

    synchronized void end(Object page) {
        if (owner != page) return;
        closing = true;
        if (pending == 0) owner = null;
    }
}
