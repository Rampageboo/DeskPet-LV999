# 桌宠合并计划

日期：2026-12-06 · 分支：`claude/desk-pet`（基于 `codex/updates-autostart`）

## 目标

把 LV999（Notion 工具）、LocalShelf（局域网文件架）和无线设备电量合并成**一个软件**：一个安装包、一个托盘图标、一套更新，以桌宠为主入口。

## 架构

| 部分 | 实现 |
| --- | --- |
| 宿主 | LV999 的 Tauri 应用（Rust 外壳 + React 前端 + 随包 Node 后端） |
| 桌宠 | 0.4.1 起，内置小猫和纯 PNG 序列默认使用 Windows 分层窗口 `companion`。其他格式或手动指定的兼容模式使用 `pet.html`。两者共用位置、形象与偏好设置 |
| Notion | 首次打开控制台时才创建主 WebView。关闭时释放，未完成的表单和审批会保留。新配置按需启动 Node，已有配置会在启动时准备 MCP 并恢复更新。控制台已释放且无请求 12 秒后可结束 Node，每 5 秒检查一次。含草稿的隐藏窗口保留原来的 5 分钟宽限期。登录、更新和独立的 Claude / Codex MCP 进程不受影响。开发时可用 `LV999_NOTION_IDLE_SECS` 调整等待时间 |
| 电量 | 自研读取器 `packages/battery`（蓝牙走 Windows、Logitech 走 HID++ 2.0、ASUS ROG 接收器按自己抓包得到的协议），在应用进程内每 60 秒读一次，推送给所有窗口；见 `2026-12-06-battery-reader.md`。不再使用 BatteryHub |
| LocalShelf | `apps/shelf/` 下的 `LocalShelf.Engine` 与 `LocalShelf.Host`。默认随桌宠启动，可选首次访问或拖入文件时启动。状态变化后合并推送，空闲期间不轮询传输记录。保留局域网发现与 0.1.6 协议 |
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
- **公开**：LocalShelf 源码随 0.3.0 一起在本仓库公开（Owner 2026-12-07 决定），原 LocalShelf 和 LocalShelf-Releases 仓库删除。

### 许可证边界

应用不再包含或调用 BatteryHub（GPL-3.0）。电量读取和任务栏电量条都是洁净室自研：只依据公开文档和我们自己的抓包，不参考 BatteryHub 或其他 GPL 项目的源码（规则见 `2026-12-06-battery-reader.md`）。

## 里程碑

1. **桌宠外壳 + 电量**（本分支）
   - 桌宠窗口：拖动、单击开菜单、待机动画、位置记忆
   - 托盘：显示/隐藏桌宠、打开控制台、退出
   - 电量：每 60 秒读一次；桌宠菜单显示设备电量；低于 15% 且未充电时桌宠冒泡提醒（每次进入低电量只提醒一次）
   - 电量读取在应用进程内（`packages/battery`），不需要额外的程序或工具链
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
4. **桌宠形象与交互**（进行中）：本地角色包 + 状态表，见 `2026-12-08-pet-character-pack.md`。银狼等第三方角色只放在本机角色包文件夹，不进仓库和安装包

## 待决定

（已定：产品名 DeskPet LV999，仓库改名 `Rampageboo/DeskPet-LV999` 并公开，0.3.0 起发布）

- 桌宠交互逻辑（里程碑 4 之前定）
- 本地生图换哪个更轻的模型

## 已知限制（里程碑 1）

- WebView2 兼容模式下，透明区域仍会挡住后面的点击。原生分层窗口允许点击穿过完全透明的区域。
- 只支持已实现的设备家族（蓝牙、Logitech、ROG 接收器）；其他专用接收器要按同样方式加模块
