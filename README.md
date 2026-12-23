# 小斑工具

在一台 Android 手机上管理游戏和省电场景、冻结名单、下载、服务体检与 AI 站点。界面使用 WebView 和本地 JavaScript，Android 层负责状态文件、应用列表、使用时间和前台守护。系统设置与应用启停由手机上另行部署的 Termux 命令服务执行。

当前版本为 **1.3.0**，版本号 4。包名为 `com.xiaoban.tools`，minSdk 26，targetSdk 34。场景和设备写入仅支持 Android 主用户 0。

## 从 1.1 升级

- 保留原签名和应用数据。若有活动场景，建议先退出，核对恢复成功再升级。遇到未完成记录请先确认旧操作结束，再点「退出场景」。不要清除应用数据，快照存放在应用私有目录。
- 首次使用且没有配置冻结名单时，13 个推荐应用默认都不参与。已有选择会保留。下发名单和本机选择发生冲突时会请求确认。只有已安装、读得到状态的应用才能参与场景。
- 守护默认开启。小米后台白名单维护独立控制，**升级后默认关闭**。需要时到「应用 → 常驻守护」打开，开启后约每 5 分钟核对一次 Termux 与 Termux:API。只支持能读懂该名单且已获得相应写入权限的小米设备。关掉维护会保留系统现有名单。
- 旧的自定义按钮可以继续用。无法对应内置动作时，执行前会显示命令并要求确认。屏幕使用时间需在系统设置中允许「使用情况访问」。

## 使用时光机（1.3.0）

首页新增「使用时光机」入口（系统 Hub 里也有），记录并展示每天的手机使用情况。数据纯本地，在应用私有目录 `files/time/` 下，不联网、不上传。

- 采集：独立的 `TimeService` 前台服务每 45 秒用 `UsageStatsManager.queryEvents` 增量读一次系统已有的行为事件（应用进入/离开前台、亮屏/熄屏、锁屏/解锁、重启），按天追加到 `raw/yyyy-MM-dd.ndjson`；不靠轮询猜前台，也不用无障碍。
- 数据三层：原始事件（追加、按天分片、带幂等 `id` 去重）→ 会话（查询时由 `TimeSessions` 重建）→ 每日统计（派生，可随时重建）。
- 口径：有效使用 = 屏幕交互且未锁屏且存在可确认会话；同一时刻只归一个类别。桌面记 `home`，系统界面/输入法视为浮层不打断会话；屏幕亮着但确认不了前台应用的时间记 `unknown`，不归给上一个应用。解锁次数按锁屏→解锁的状态迁移计，亮屏不算。
- 页面：日期导航（前一天/后一天/日期选择/回到今天）→ 每日概览（有效使用、解锁、应用切换、用过的应用、数据完整性）→ 24 小时分布（点小时筛选）→ 应用排行（点应用筛选）→ 行为时间线（倒序，含会话起止、锁屏/解锁、未知区间）→ 采集与隐私（总开关、排除名单、采集状态、导出、二次确认清空）。
- 隐私：排除名单里的应用落盘时只留与本机盐绑定的匿名 token，历史记录也会被抹掉包名；不记录屏幕内容、输入内容、聊天内容、通知正文。
- 首次打开会向系统回补约 10 天历史（系统保留约 10 天）；清空后从当前时刻重新记录。

## 构建

需要 Bash 4.4+、zip、JDK 和 Android SDK（platforms/android-34、build-tools/34.0.0）。脚本从自身位置定位源码，支持 `ANDROID_SDK_ROOT` 或 `ANDROID_HOME`，用 `BUILD_TOOLS_VERSION` 可指定工具版本。在原手机的 ARM64 环境保留了 QEMU 路径兼容。

先在本机准备签名文件，通过环境变量提供密码。示例从终端静默读取密码。

```bash
export ANDROID_SDK_ROOT=/path/to/android-sdk
export KS=/path/to/signing.keystore
read -rs -p "Keystore password " KS_PASS
export KS_PASS
bash build.sh
unset KS_PASS KEY_PASS
```

密钥密码和库密码不同时另设 `KEY_PASS`。脚本在临时目录编译，验签和对齐检查通过后才替换根目录的 `xiaoban-tools.apk`。临时签名仅供验证构建，覆盖升级须用已安装版本的签名。请勿提交 APK、签名文件或本机配置。

## 运行依赖和边界

仓库仅包含 App。手机上的命令服务、执行代理、aria2 和代理控制器需另行部署。App 用 `X-Token` 访问 `http://127.0.0.1:9999`。

| 接口 | 约定 |
| --- | --- |
| `POST /run` | 请求为包含 `cmd`、`timeout` 的 JSON，响应至少包含整数 `code` 和字符串 `out`，失败可带 `err` |
| `GET /file/tools-config.json` | UTF-8 JSON，最大 512 KiB。配置加载失败会继续用上次有效数据 |
| 命令可用性 | 通过 `/run` 核对 `echo xb` 的结果。守护约每 40 秒检查一次，连续两次失败才标记不可用 |
| 可选服务 | 下载 6800、代理控制器 9090、表情 8420 等单独显示。HTTP 4xx 只说明服务可达 |

WebView 只加载打包的本地页面，外部网页交由系统浏览器打开。应用仍信任本机命令服务、原生桥和配置来源。设备写入入口用于协调并发，普通命令接口仍能执行 shell。仓库沿用的服务令牌及签名默认值应视为公开信息。真实配置中的站点密钥会进入本机 WebView 存储，余额查询会把相应凭据交给本机服务。请勿将这些数据上传或写进日志。

## 配置

完整字段示例见 [tools-config.example.json](tools-config.example.json)。启动时先读取缓存，再异步拉取配置。回到前台时距上次尝试超过 60 秒会再次同步，也可在首页手动刷新。同步期间可以退出场景，启用场景、执行配置按钮和重置预设需等同步完成。

```json
{
  "buttons": [
    {"title": "播放 / 暂停", "action": "playPause"},
    {"title": "屏幕常亮 10 分钟", "action": "screen10m", "confirm": true}
  ],
  "frozen": [{"pkg": "org.example.app", "label": "示例", "on": false}],
  "sites": [{"sid": "deepseek", "name": "DeepSeek", "kind": "deepseek", "key": ""}]
}
```

- 内置动作有 `playPause`、`next`、`screen10m`、`screen30s`、`screenshot`、`volume80`。音量按设备范围计算，读不到范围时停止。
- 省略 `frozen` 会保留原名单，传空数组表示清空。名单内省略 `on` 表示参与。受保护包、重复包名、错误字段类型会导致该次配置被拒绝。
- 站点按 `sid` 匹配，缺少 `sid` 时按名称匹配。下发数据用于添加站点、补齐空字段，已有的本机密钥优先。

## 场景和恢复

引擎将每次场景的原值、目标、用户和参与应用写入 `scene_txn.json`。阶段从 `prepared` 进入 `applying`，回读通过后成为 `active`。切换场景先恢复。重复点击当前场景只核对和修正偏离项所对应的场景设置，保留首次快照，不重复清后台。清后台造成的进程退出无法撤销。

退出时按快照恢复系统设置，并区分应用原有的默认和显式启用状态。回读不完整、用户不匹配或文件已变化时保留快照。写入结果不确定时进入待恢复状态，App 无法判断外部服务是否已经停止旧命令。「重置为预设」会重新指定系统设置并解冻当前名单里的所有应用，请仅在确实需要时使用。

## 源码入口

| 目录 | 主要文件 |
| --- | --- |
| [Android 层](src/com/xiaoban/tools/) | MainActivity 提供桥，LocalHttp 处理请求，DeviceGate 协调写入，SceneFile 管理快照，GuardianService 和 GuardPolicy 负责守护，BootReceiver 处理重启；TimeCollector / TimeStore / TimeSessions / TimeService / TimeApi 负责使用时光机的采集、存储与页面接口 |
| [页面](assets/js/) | boot、core、nav、store 管理启动、桥和页面状态。home、scene、apps、actions 对应主要入口 |
| [设备与工具](assets/js/) | device 与 scene-engine 处理读写和恢复。dl、net、stat、ai、ch 处理下载、网络、统计、站点和渠道；time 是使用时光机页面 |
| [测试](test/) | 原有单模块测试、整页联动、Java 并发和可选 Android 文件检查 |

## 验证

用 Node.js 18+ 和 JDK 运行常规离线测试，无需安装 npm 包或连接手机。

```bash
bash test/run.sh
```

可选文件测试需本机已有 Robolectric 的 Android 14 实现包。它使用包内的 AtomicFile 和 JSON 实现，以桌面 Java 替代系统文件同步调用。测试替身只在临时目录编译，不参与 APK 构建。

```bash
ANDROID_ALL_JAR=/path/to/android-all-14-robolectric-10818077.jar bash test/check-android.sh
```

真机验收建议按以下顺序进行。

1. 核对签名和本机名单。冷启动直接看首页与场景页，检查参与数、按钮和站点。仅刷新时间戳，确认本地选择未改变。
2. 先用空名单测试场景进出，再选一个可临时停用的普通应用。核对进出前后的动画、亮度模式、免打扰和应用启用状态。避开正在运行的重要任务。
3. 切到后台再回来，检查下载进度、状态页和返回键。停用某项可选服务时，核对守护没有把命令服务报成离线。
4. 检查通知权限、系统使用情况授权和小米后台限制。若要验收中断恢复，在测试设备或模拟环境进行。
