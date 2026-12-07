# DeskPet LV999

Windows 桌宠，自带几样实用功能（0.3.0 起由 LV999 改名而来，原有安装会原地升级并保留数据）：

- **Notion 控制台**：统一管理多个 Notion Workspace，一个 MCP 后端为 Claude Code 和 Codex 提供跨 Workspace 的读写与项目路由；控制台从桌宠或托盘打开，后端只在需要时运行。
- **设备电量**：蓝牙、Logitech 接收器和 ASUS ROG 接收器设备的电量，显示在桌宠面板和任务栏电量条上，低电量时桌宠提醒。
- **文件架（LocalShelf）**：局域网内配对的电脑之间共享文件和文本；把文件拖到桌宠身上就上架。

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
