# DeskPet LV999

Windows 桌宠，0.3.0 起由 LV999 改名而来。0.4.2 保留原来的应用标识、角色包目录、工作区和文件架配对。

左键单击托盘里的紫色猫头像即可显示或隐藏桌宠。右键菜单可以直接打开控制台、文件架、设备电量和设置。展开「桌宠形象」即可切换角色包或找回桌宠。菜单只在打开时绘制，跟随任务栏的深浅色设置。

### 降低常驻占用

内置小猫和纯 PNG 序列默认直接由 Windows 绘制。入睡后暂停动画，仍能收到电量、文件架通知。控制台按需打开，关闭后释放网页窗口。未提交的内容、配置或对话框会让控制台暂时留在后台，以便继续处理。

在控制台的「桌宠」页可以调整三项设置。

- **文件架按需启动**默认关闭。若不需要其他设备随时发现这台电脑，可打开此项并重新启动应用。第一次打开文件架或把文件拖给桌宠时才启动共享，随后持续运行到退出应用。
- **减少动画**保留姿态切换，停止待机眨眼和摆尾。
- **使用兼容渲染**可恢复 WebView2 动画和菜单。含 GIF、WebP、SVG 的角色包自动使用这一模式，资源占用会有所不同。

### 功能

- **桌宠与概览**：单击打开菜单，双击互动，拖动调整位置。控制台的「桌宠」页可以切换本地角色包、调整大小和入睡时间、关闭闲聊或减少动画。找不到桌宠时，右键托盘打开控制台，在「桌宠」页点击「找回桌宠」。按 `Ctrl+K` 可搜索全部 11 个页面。
- **Notion 控制台**：统一管理多个 Notion Workspace，一个 MCP 后端为 Claude Code 和 Codex 提供跨 Workspace 的读写与项目路由；控制台从桌宠或托盘打开，后端只在需要时运行。
- **设备电量**：支持蓝牙、Logitech 接收器和 ASUS ROG 接收器。可搜索设备，筛选待充电或已连接设备。对于只上报等级的设备，显示等级。休眠设备的历史读数不触发低电提醒。
- **文件架（LocalShelf）**：局域网内配对的电脑之间共享文件和文本。选择 5 分钟、15 分钟或 1 天后，拖到桌宠和控制台的文件都会沿用该时长。可搜索和排序文件、查看传输状态及恢复覆盖前的备份。
- **诊断和复核**：日志按工作区和错误筛选。迁移页检查备份、原路由与当前路由的差异，不会执行迁移。Notion 暂时不可用时仍能修改桌宠和启动设置。

设计与进度：[docs/plans/2026-12-06-desk-pet-merge.md](docs/plans/2026-12-06-desk-pet-merge.md)、[电量读取](docs/plans/2026-12-06-battery-reader.md)。

- 规格：[docs/spec.md](docs/spec.md)
- 起步计划：[docs/plans/2026-11-16-bootstrap.md](docs/plans/2026-11-16-bootstrap.md)
- 构建、启动与安全测试授权：[docs/setup-windows.md](docs/setup-windows.md)
- API 支持矩阵：[docs/api-capabilities.md](docs/api-capabilities.md)
- 安全边界：[docs/security.md](docs/security.md)
- 验收记录：[docs/qa/2026-11-16-milestone-0.md](docs/qa/2026-11-16-milestone-0.md)
- Workspace GUI 进度：[docs/qa/2026-11-16-milestone-1-workspaces.md](docs/qa/2026-11-16-milestone-1-workspaces.md)
- 页面浏览与路由进度：[docs/qa/2026-11-16-milestone-1-routing.md](docs/qa/2026-11-16-milestone-1-routing.md)
- 客户端与群聊进度：[docs/qa/2026-11-16-milestone-1-clients-chat.md](docs/qa/2026-11-16-milestone-1-clients-chat.md)
- OAuth 进度及构建阻塞（历史记录，其中的唤醒功能已移除）：[docs/qa/2026-11-16-milestone-1-wake-oauth.md](docs/qa/2026-11-16-milestone-1-wake-oauth.md)
- Windows CI 构建与原生启动：[docs/qa/2026-11-16-windows-ci-oauth.md](docs/qa/2026-11-16-windows-ci-oauth.md)
- 真实 OAuth 与双测试空间只读验收：[docs/qa/2026-11-19-real-oauth.md](docs/qa/2026-11-19-real-oauth.md)

开发：`npm ci` → `npm run desktop`。构建：`npm run package:desktop`。前端单独运行时会明确显示后端不可用；实际功能通过 Tauri 原生 IPC 连接随包 Node。

## 关于旧 LV999

本仓库原为旧 LV999（C#/WPF 多模型 Agent 工作台）的公开发布渠道。旧产品已停止维护，其安装包与发布已移除；新 LV999 与它不共享代码、更新格式或本机数据。装有旧版的电脑请先在 Windows“应用”中卸载旧 LV999。
