package com.xiaoban.tools;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/** 使用时光机：事件幂等 id 与排除应用的匿名 token（都带本机随机盐）。 */
final class TimeIds {

    private TimeIds() {}

    static String sha1(String s) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] d = md.digest(s.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(d.length * 2);
            for (byte b : d) sb.append(Character.forDigit((b >> 4) & 0xf, 16)).append(Character.forDigit(b & 0xf, 16));
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(s.hashCode());
        }
    }

    /** 同一事件重读时 id 不变，用于幂等去重。 */
    static String eventId(TimeEvent e, String salt) {
        String s = (salt == null ? "" : salt) + "|" + e.ty + "|" + e.t + "|"
                + (e.pkg == null ? "" : e.pkg) + "|"
                + (e.cls == null ? "" : e.cls) + "|"
                + (e.inst == null ? "" : e.inst);
        return sha1(s).substring(0, 16);
    }

    /** 排除名单里的应用：落盘时只留这个与本机盐绑定的匿名 token。 */
    static String anonToken(String salt, String pkg) {
        return "x" + sha1((salt == null ? "" : salt) + "|anon|" + pkg).substring(0, 10);
    }
}
