package com.xiaoban.tools;

/** 使用时光机：一条原始行为事件（纯数据，不依赖 Android）。 */
public final class TimeEvent {
    public static final String APP_RESUMED = "APP_RESUMED";
    public static final String APP_PAUSED = "APP_PAUSED";
    public static final String APP_STOPPED = "APP_STOPPED";
    public static final String SCREEN_ON = "SCREEN_ON";
    public static final String SCREEN_OFF = "SCREEN_OFF";
    public static final String LOCK = "LOCK";
    public static final String UNLOCK = "UNLOCK";
    public static final String DEVICE_SHUTDOWN = "DEVICE_SHUTDOWN";
    public static final String DEVICE_STARTUP = "DEVICE_STARTUP";
    public static final String USER_STOPPED = "USER_STOPPED";

    /** 事件时间（epoch 毫秒，系统时钟）。 */
    public long t;
    /** 规范化后的事件类型，见上面的常量。 */
    public String ty;
    /** 幂等去重用的稳定 id（同一事件重读时不变）。 */
    public String id = "";
    /** 包名；已排除应用存匿名 token；系统事件为 null。 */
    public String pkg;
    /** Activity 类名（已排除应用为 null）。 */
    public String cls;
    /** 系统给出的 activity instanceId，只参与去重与调试。 */
    public String inst;
    /** 采集时的 boot 会话标识（仅当前开机周期内的事件可获得，否则为 null）。 */
    public String boot;
    /** 来源：us = UsageStatsManager。 */
    public String src = "us";
    /** 是否来自排除名单（包名已匿名）。 */
    public boolean excluded;

    public TimeEvent() {}

    public TimeEvent(long t, String ty, String pkg) {
        this.t = t;
        this.ty = ty;
        this.pkg = pkg;
    }
}
