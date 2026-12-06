# 桌宠合并计划

日期：2026-12-06 · 分支：`claude/desk-pet`（基于 `codex/updates-autostart`）

## 目标

把 LV999（Notion 工具）、LocalShelf（局域网文件架）和无线设备电量合并成**一个软件**：一个安装包、一个托盘图标、一套更新，以桌宠为主入口。

## 架构

| 部分 | 实现 |
| --- | --- |
| 宿主 | LV999 的 Tauri 应用（Rust 外壳 + React 前端 + 随包 Node 后端） |
| 桌宠 | 透明、无边框、置顶、不进任务栏的 `pet` 窗口（`apps/desktop/pet.html`）。启动时只显示桌宠 |
| Notion | 原 LV999 主窗口，改为从桌宠或托盘打开的「控制台」；关闭只隐藏。Node 后端按需运行：随应用启动一次（准备 MCP 启动器、恢复中断的更新），控制台关闭且 5 分钟没有请求后停止（登录 Notion 进行中或安装更新时不停），下次打开控制台自动再启动。Claude / Codex 用的 MCP 进程是各自启动的，不受影响。开发时可用 `LV999_NOTION_IDLE_SECS` 缩短等待 |
| 电量 | 自研读取器 `packages/battery`（蓝牙走 Windows、Logitech 走 HID++ 2.0），在应用进程内每 60 秒读一次，推送给所有窗口；见 `2026-12-06-battery-reader.md`。打包时若带上未修改的 BatteryHub（GPL-3.0），只用它补自研读不到的设备（目前是 ROG 接收器） |
| LocalShelf | `apps/shelf/`：`LocalShelf.Engine`（去掉 WPF 的引擎）+ `LocalShelf.Host`（`lv999-shelf.exe`，常驻后台进程）；界面是控制台里的 Shelf 页；协议与 0.1.6 兼容 |
| 托盘 / 自启 / 更新 | 只保留 LV999 这一套 |

### 代码结构（方便以后加模块）

- **Rust 宿主** `apps/desktop/src-tauri/src/`：`main.rs` 只负责组装；每个功能一个模块（`notion.rs`、`battery.rs`、`shelf.rs`、`pet.rs`、`desktop.rs`）。`sidecar.rs` 是通用的后台进程管理（stdin/stdout JSON 行：请求 `{id,method,params}`、响应 `{id,result|error}`、事件 `{event,…}` 转发到窗口），`runtime.rs` 负责找随包文件、隐藏控制台窗口。
- **前端** `apps/desktop/src/features/<功能>/`：每个功能一个目录，里面放 `api.ts`（调用宿主）、`use<功能>.ts`（订阅推送）、纯函数（可单测）和页面。桌宠和控制台共用同一套 hook。
- **加一个新模块**：Rust 加一个模块 + 在 `main.rs` 注册 setup 和命令；需要外部程序就用 `Sidecar`；前端加一个 `features/` 目录，在控制台页面表里加一项，需要的话在桌宠菜单里加入口。

### LocalShelf 并入说明

- 和独立版 LocalShelf 共用 `%LOCALAPPDATA%\LocalShelf` 和同一个单实例锁，所以配对和设置直接沿用；**两者不能同时运行**，控制台会提示先退出独立版。
- 开发时设置环境变量 `LV999_SHELF_DATA_DIR=<目录>` 可以用一份独立数据，和独立版并存。
- 去掉的功能：系统剪贴板的图片/文件捕获（目前只共享文本，可以收图片）、LocalShelf 自己的更新器、托盘和开机自启（统一用 LV999 的）。
- 测试：`npm run test:shelf`（引擎冒烟测试 + 两个隔离实例的端到端：发现、配对、发布、拉取并校验 SHA-256、相同文件跳过、剪贴板文本）。
- **隐私**：这个分支包含原本私有的 LocalShelf 源码。仓库公开与否决定之前不要推送。

### 许可证边界

BatteryHub 是 GPL-3.0，部分驱动来自 AGPL-3.0 项目。只以**独立进程**调用它的未修改程序，不复制它的源码进本仓库。随包放上它的许可证和对应源码地址（`runtime/batteryhub-NOTICE.txt`）。任务栏电量条（里程碑 3）按 Windows 文档自研，不参照它的实现代码。

## 里程碑

1. **桌宠外壳 + 电量**（本分支）
   - 桌宠窗口：拖动、单击开菜单、待机动画、位置记忆
   - 托盘：显示/隐藏桌宠、打开控制台、退出
   - 电量：每 60 秒读一次；桌宠菜单显示设备电量；低于 15% 且未充电时桌宠冒泡提醒（每次进入低电量只提醒一次）
   - `npm run prepare:battery` 从固定版本源码编译 `batteryhub-json`（需要 Rust ≥ 1.99），`build:bundle` 包含这一步
   - 占位形象，不含任何 Silver Wolf 美术
2. **LocalShelf 并入**（已完成，见上）
   - 把 `LocalShelf.exe` 的引擎拆成无界面模式，用本机 stdin/stdout JSON 协议与宿主通信（跟现有 Node 后端同一种方式）
   - React 重写 My Shelf / Nearby Shelves / Downloads / 配对
   - 文件拖到桌宠身上即上架
   - 用 0.1.6 旧版和新版互相配对、Pull，验证协议兼容（**未做**：会在你的独立版里留下配对记录）
3. **任务栏电量条**（自研，已完成）
   - `src-tauri/src/taskbar.rs` + `src/taskbar/`：一个不抢焦点的置顶小窗口，贴在主任务栏通知区左边，每台已连接且读得到电量的设备一格（图标、百分比、电量条；低电量红色，充电绿色）
   - 只用 Win32 文档里的接口定位（`Shell_TrayWnd` / `TrayNotifyWnd`），跟随分辨率、DPI 和任务栏颜色（`SystemUsesLightTheme`）
   - 自动隐藏：全屏游戏/视频/演示、任务栏自动隐藏收起时、竖向任务栏、任务栏图标多到会被盖住时
   - 点击打开桌宠的电量面板；托盘菜单「任务栏电量条」开关，记在 `taskbar.json`
   - 已知限制：只放在主显示器的任务栏上；点任务栏时它会被盖住最多半秒再浮上来
4. **桌宠形象与交互**：Silver Wolf 精灵图（私有资源包，打包时注入），交互逻辑待定

## 待决定

- 仓库公开还是私有；合并后的产品名（目前仍叫 LV999）
- 桌宠交互逻辑（里程碑 4 之前定）
- Silver Wolf 美术：私有资源放在哪里，以及本地生图换哪个更轻的模型

## 已知限制（里程碑 1）

- 桌宠窗口透明区域仍会挡住其后面窗口的点击（窗口很小，暂不处理逐像素穿透）
- 用专用接收器的设备能否读到，取决于 BatteryHub 的驱动；未在本机硬件上逐一验证
- 同时运行 BatteryHub 本体时，两边会同时读设备，部分耳机读取时会切换模式，建议只留一个
