# 小斑工具（xiaoban-tools）

安卓小工具 App：把平时要靠 Termux 命令做的事（冻结应用、清后台、切设置、快捷按钮、下载面板、代理体检、AI 站余额）做成一个界面。

包名 `com.xiaoban.tools`，minSdk 26 / targetSdk 34。

> 这个 App 本身没有系统权限。真正的动作都发给手机上 Termux 里跑的本地服务（`http://127.0.0.1:9999/run`，带 `X-Token`），由它用 Android shell 权限执行。服务没跑 = 按钮失效。

## 目录结构

```
AndroidManifest.xml
build.sh                     无 Gradle 的打包脚本（aapt2 → javac → d8 → apksigner）
res/                         图标、strings、styles
src/com/xiaoban/tools/
  MainActivity.java          WebView 壳 + JS bridge（Native.*）
  GuardianService.java       前台守护服务：定时探本地服务是否存活
  BootReceiver.java          开机/升级后拉起守护
assets/
  index.html                 页面骨架
  css/app.css
  js/core.js                 XB.* 核心：Native 桥、XB.sh、toast、sheet、分页注册、配置加载
  js/nav.js                  四入口导航（首页/场景/工具/系统）+ Hub + 返回栈
  js/store.js                XB.store / XB.provider：带 TTL、并发去重、失败保留旧值
  js/home.js                 动态首页
  js/actions.js              快捷操作统一入口
  js/scene.js                场景页（游戏/省电/恢复）
  js/scene-engine.js         场景事务引擎：激活/恢复/对账/reconcile
  js/device.js               设备状态读取与写入：readState/applyPatch/verifyPatch
  js/apps.js                 冻结名单、单应用操作、守护开关
  js/ai.js                   AI 站余额与一键充值
  js/ch.js                   渠道聚合
  js/dl.js                   下载面板（aria2 JSON-RPC）
  js/net.js                  代理/梯子信息与体检（Clash 9090）
  js/stat.js                 状态页
  js/boot.js                 启动入口
test/                         Node 测试（极简 DOM stub，直接跑：node test/xxx.js）
tools-config.json            本机真实配置（已 .gitignore，不进仓库）
tools-config.example.json    脱敏示例配置
```

## 构建

需要 Android SDK build-tools 34、platforms android-34、javac，以及签名 keystore（路径和密码由环境变量指定）：

```bash
KS=/path/pet.keystore KS_PASS=xxx bash build.sh
# 输出 ./xiaoban-tools.apk
```

## 运行依赖（手机上）

- Termux 里跑 cmdserver：`http://127.0.0.1:9999`
  - `POST /run`：body 是 shell 命令，返回输出
  - `GET /file/tools-config.json`：远程配置
  - `GET /ping`
- 其它可选本地服务：aria2 RPC 6800、Clash controller 9090、xbsrv 8894、表情服务 8420
- `WRITE_SECURE_SETTINGS` 权限需要手动授予一次

## 远程配置（tools-config.json）

```json
{
  "version": 3,
  "updated": "12-14 23:55",
  "buttons": [{ "icon": "⏸", "title": "播放 / 暂停", "cmd": "cmd media_session dispatch play-pause", "ok": "音乐切了一下" }],
  "frozen":  [{ "pkg": "com.taobao.taobao", "label": "淘宝", "on": true }],
  "sites":   [{ "sid": "deepseek", "name": "DeepSeek", "kind": "deepseek", "key": "", "site": "...", "pay": "..." }]
}
```

App 打开时拉配置，失败用 localStorage 缓存；`buttons[].cmd` 是 shell 字符串，**这是本项目目前最大的安全边界问题**（配置来源只靠本地 9999 的 X-Token 保护）。

## 安全要点

- `Native.run(cmd, cbId)` 把任意 shell 交给本地 9999 服务执行；WebView 只加载本地 asset，外链走系统浏览器。
- 本地令牌 `X-Token` 写在 `MainActivity.java`（常量）。
- 仓库里不放任何真实 API key / keystore；`tools-config.example.json` 的 key 是空的。

## 测试

```bash
for t in test/*.js; do node "$t"; done
```

## 现状

- V1（2026-12-16）：四入口导航 + store/provider + 动态首页
- V1.1a：`device.js` 设备状态读取/写入/回读
- V1.1：`scene-engine.js` 场景快照 + 事务引擎（prepared→applying→active→restoring，失败补偿/recovery_required）
- 下一步方向（待定）：03 智能场景编排引擎（WHEN/IF/THEN 自动规则）
