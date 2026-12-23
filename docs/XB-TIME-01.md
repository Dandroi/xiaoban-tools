# XB-TIME-01 · 手机使用时光机 V1 — 方案与测试报告

- 分支：`feat/time-machine`
- 基线：`a169524`（fix/v1.2.0-stability-9c113a8，即 1.2.0 装机版；github `main` 仍停在 9c113a8，未合并 v1.2.0，所以基线取了最新已发版）
- 版本：1.3.0 / versionCode 4
- 范围：只加「使用时光机」模块，不引入 AI、不做行为干预、不改场景引擎和 GuardianService

## 一、现有架构审查（改动前）

| 层 | 现状 | 结论 |
| --- | --- | --- |
| 壳 | `MainActivity` 一个 WebView 加载 `assets/index.html`，`Bridge` 用 `addJavascriptInterface(Native)` 暴露 `requestInfo(kind,id)`（info 池 2 线程 → `window.__info`）和 `run/runWrite`（命令服务桥） | 时光机沿用「op + 回调」模式，新增 `Native.timeRequest(op,arg,id)` + 独立 `timePool`（1 线程，队列 4），不占用 info/pool；回调 `window.__tr` |
| 页面 | `XB.page`/`XB.nav` 4 个顶部入口（首页/场景/工具/系统）+ Hub 子页；`index.html` 一行 script 注册一个新页面 | 新增 `assets/js/time.js` 一个文件；`nav.js` 的「系统」Hub 加一项；首页 `home.js` 加一张入口卡 |
| 数据 | 场景快照 `SceneFile` 写 filesDir；其余状态在 localStorage；已有 `PACKAGE_USAGE_STATS` 声明、设置页用 `STATUS` 的 `openUsageSettings` | 时光机数据全部走 Java 侧 `files/time/`，不占 WebView storage |
| 后台 | `GuardianService` 前台服务 40s 轮询；`BootReceiver` 只拉守护 | 新增独立 `TimeService` 前台服务（通知 id 1002），`BootReceiver` 追加一句按开关拉起，GuardianService 一行不改 |
| 构建 / 测试 | `build.sh`（aapt2→javac→d8→apksigner）+ `test/run.sh`（node 模块测试、integration.cjs、JVM RuntimeTest） | 新增 `test/time-test.js`、`test/java/TimeTest.java`，`run.sh` 多跑一个 Java 测试 |

## 二、采集可行性验证（HyperOS 3.0 / Android 16，小米 14）

用一个一次性探针 APK（同签名、独立包名，测完卸载）在真机 app 进程里实测：

| 项目 | 实测 |
| --- | --- |
| 权限 | `appops get com.xiaoban.tools android:get_usage_stats` → allow；`AppOpsManager.checkOpNoThrow` → MODE_ALLOWED |
| `UsageStatsManager.queryEvents` | 可用。30 天窗口一次读回 60050 条事件，耗时 232 ms（冷） |
| 历史跨度 | 最早事件停在约 10 天前（回调 14 天/30 天/90 天窗口条数不再增长）→ 系统保留约 10 天 |
| 事件类型 | `ACTIVITY_RESUMED/PAUSED/STOPPED`、`SCREEN_INTERACTIVE/NON_INTERACTIVE`、`KEYGUARD_SHOWN/HIDDEN`、`DEVICE_SHUTDOWN/STARTUP`、`USER_STOPPED` 都拿得到；另有 `STANDBY_BUCKET_CHANGED`、`NOTIFICATION_*`、`FOREGROUND_SERVICE_*` 等噪声类型（不采集） |
| 后台限制 | 服务端不依赖实时：系统自己存历史，App 每 45 s 拉一次增量即可；进程被杀/重启后从 state.json 的水位线断点续采 |
| 坑① 顺序 | 真实事件流里同一毫秒的 `APP_RESUMED` 可能排在 `KEYGUARD_HIDDEN` 前面（同秒 3 条事件）；按顺序硬判会漏解锁，已做「1.5 s 内补记」 |
| 坑② STOPPED | B 站类播放器会出现 `PAUSED→RESUMED→STOPPED` 同秒连发（旧 Activity 实例的迟到回调），直接当结束会把播放中的 10 分钟记成未知区间；已按「1.5 s 内刚 RESUMED 过的 STOPPED 忽略」处理 |
| `queryUsageStats` 对照 | 它的 `INTERVAL_DAILY` 桶不对齐自然日（本机实测桶界在 13:55/13:56），按日历日直接对比会串天 |

结论：**以 `UsageStatsManager.queryEvents` 为唯一采集源**；不做无障碍实时感知（V1 不需要，`windowStateChanged` 噪音大、还得常驻服务）；`dumpsys` 只用于测试对照，不进采集路径。

## 三、数据层

```
files/time/
  settings.json          {"enabled":true,"excluded":[...],"salt":"..."}
  state.json             {"watermark":ms,"coverage":[[s,e],...],"lastCollectedAt","lastSuccessAt",
                          "lastError","collectRuns","avgCostMs","lastCostMs","lastScanned","lastAdded",
                          "bootSession","noBackfillBefore"}
  raw/yyyy-MM-dd.ndjson  原始事件，按本地日分片，只追加
  ids/yyyy-MM-dd.txt     当天已落盘的事件 id（一行一个，幂等去重）
```

原始事件字段：`v`(schemaVersion=1)、`id`、`t`(epoch ms)、`ty`、`p`(包名/匿名 token/null)、`c`(Activity 类名)、`i`(instanceId)、`b`(bootSessionId，仅当前开机周期内的事件有)、`s`(来源 `us`)、`x`(1=已排除应用的匿名事件)。

- **幂等去重**：`id = sha1(salt|ty|t|pkg|cls|inst)[:16]`；落盘前和当天 `ids/*.txt` 比对，重读/重叠补采都跳过。窗口每次回退 2 分钟（`OVERLAP`）盖住系统延迟入库。
- **断点恢复**：`state.json.watermark` 是扫描水位；进程被杀、设备重启后照它续读。`coverage` 记录实际扫过的时间段（合并、留 21 天），用来算「数据完整性」。
- **跨午夜**：会话层在日界切分，两半都标 `incomplete`、置信度 `medium`。
- **系统时间/时区**：水位只进不退（时钟回拨时以 now 为新起点并把 begin 夹到 now）；日界按采集时的本地时区算。
- **异常时间戳**：`ts<=0` 或 `> now+5min` 直接丢；乱序事件在重建时被跳过。
- **重启**：`DEVICE_SHUTDOWN/DEVICE_STARTUP` 处强制收口语义。
- **排除应用**：采集时就把包名换成 `x+sha1(salt|"anon"|pkg)[:10]`，`c=null`、`x=1`；把新应用加入排除名单时，历史 raw 里该包名的行当场改写为匿名（id 不变，避免下次重采重复）。

派生层不落盘：`TimeSessions.build(events, dayStart, dayEnd, launchers, overlays)` 纯函数重建会话和统计，页面查询时现算（11 天 3.4 万条原始事件，单日查询含读文件约 100–200 ms）。

## 四、会话重建与统计口径

状态机规则（`TimeSessions.java`，纯 Java 可 JVM 单测）：

- 会话起点 = `ACTIVITY_RESUMED`；终点 = 同包 `PAUSED`（`PAUSED→RESUMED` 同包 = 应用内 Activity 切换，不切会话）/ `STOPPED` / 切到别的应用 / 熄屏 / 锁屏 / 关机-重启 / 数据边界。
- 桌面（按 `Intent.CATEGORY_HOME` 动态解析 + `com.miui.home`）记 `home`；`com.android.systemui` 和输入法（`InputMethodManager.getEnabledInputMethodList()`）记为浮层，不打断当前会话、不算应用切换。
- 屏幕交互且未锁屏、但确认不了前台应用 → `unknown`（短于 5 s 的噪声丢弃）；**不把缺失时间归给上一个应用**。
- 置信度：`high` 起止都是显式事件；`medium` 跨日切分/推断出屏幕状态；`low` 无结束事件（数据到边界或未闭合）。`incomplete=true` 标跨日、未闭合、被关机打断。

统计口径（写进代码常量，可单测）：

| 指标 | 定义 |
| --- | --- |
| 有效使用时间 | 屏幕交互 && 未锁屏 && 存在可确认会话（app/home/excluded）的时长；同一时刻只归一个类别，互斥 |
| 未知区间 | 屏幕交互 && 未锁屏 && 无前台应用；不计入有效使用 |
| 解锁次数 | 锁屏→解锁的状态迁移次数（`wasLocked || 1.5s 内刚由 RESUMED 推断解锁`），不等于亮屏次数 |
| 应用切换次数 | 有效使用期间，`app` 类会话相邻两条包名不同（A→B, A≠B）的次数；Activity 切换、桌面/系统界面/输入法都不计 |
| 使用过的应用数量 | 有 `app` 会话的不同包名数（不含桌面、系统界面、输入法、匿名） |
| 应用使用时长 | 该包名所有 `app` 会话时长之和；排行占比 = 该应用时长 / 有效使用时间 |
| 数据完整性 | `coverage` 与当天有效时段（今天截到 now）的重叠比例：≥99% 完整 / 1%–99% 部分 / <1% 无数据 |

## 五、页面

首页新入口卡「使用时光机」→ `XB.page id=time`（同时挂在 系统 Hub 下）。页面自上而下：日期导航（‹ 日期选择器 › 回到今天）→ 每日概览（有效使用 / 解锁 / 应用切换 / 用过的应用 + 完整性行）→ 24 小时柱状分布（点柱子筛选该小时）→ 应用排行（图标+名称+时长+占比+进度条，点应用筛选）→ 行为时间线（倒序；会话显示起止与时长、`未闭合`/`中置信`/`低置信` 标签；锁屏/解锁/未知区间）→ 采集与隐私（总开关、排除名单管理、最近成功采集时间与耗时、本地占用、立即采集、导出 zip 到 Download、清空二次确认）。
延续现有深色卡片设计语言，没有做成监控后台；图标用 `Native.timeRequest("icons", csv)` → base64 data URI。

## 六、测试

离线（`bash test/run.sh`，全过）：

- 原有：模块单测 72/72、integration 72/72、RuntimeTest 18/18。
- 新增 `test/time-test.js` 38 项：格式化、跨月日期、概览/24h/排行/时间线渲染、筛选（小时/应用/清筛选）、设置区、空数据/未来日。
- 新增 `test/java/TimeTest.java` 38 项：A→B→A、应用内多 Activity、锁屏停留后解锁、亮屏≠解锁、RESUMED 早于 UNLOCK、STOPPED 迟到回调、跨午夜切分、进程被杀（未闭合）、重启、重复事件幂等、异常时间戳与乱序、桌面/系统界面/输入法/排除应用、未知区间、十万级事件性能（10 万事件重建 ~0.1–0.2 s）。

真机（小米 14，HyperOS 3.0 / Android 16，见 `/workspace/XB-TIME-01-真机测试.md`）：

- 首次回补 10 天 34475 条行为事件（原始 60050 条过滤后）；`ids` 去重 0 重复；增量一轮扫 6–35 条、落盘 2–7 ms（均值 5 ms）。
- 存储增长：11 天 raw+ids 共 6.4 MB，约 0.55–0.6 MB/天。
- 计时对照：设备端 stopwatch 12.084 s → 记录会话 `RESUMED 21.133 → PAUSED 33.225` = 12.092 s（+8 ms，事件时延）。
- 与系统 `queryUsageStats` 对比：桶界不对齐自然日；对齐窗口后部分应用数值一致，B 站类高频重入应用系统值显著偏高（系统按原生 Activity 事件累计，我们在会话层合并），偏差来源见真机报告。
- 导出 zip（raw + state + settings + summary）落在 `Download/`；排除名单保存后 settings 生效、UI 显示「已排除 1 个应用」。
- 未在真机执行：清空历史（会抹掉已回补的数据，留待验收时点一次）。

## 七、已知限制 / 遗留

1. 系统只保留约 10 天事件，更早的补不回来；App 长期不开（>10 天）中间会断，`coverage` 显示为「部分」。
2. 会话重建不认识「分屏/悬浮窗」的多前台，只认最后一次 `RESUMED` 的包；`instanceId` 走反射拿不到时为 `""`。
3. 时区/手工改时间只做了「水位不倒退 + 按当前时区归日」，没有把历史事件按原时区重算。
4. 每 45 s 一次前台服务唤醒：CPU 开销用单次采集耗时（2–7 ms）和 BatteryStats 粗略观察，没做长周期耗电对比。
5. 导出为全部历史 zip（无按日期选择）；清空的「二次确认」是页面两层弹层，没有系统级确认。
