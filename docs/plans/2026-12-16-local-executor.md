# 本机执行器（Local Executor）实施计划

日期：2026-12-16 · 分支：`claude/desk-pet`

## 结果

Claude 桌面应用通过一个本机 stdio MCP 服务器（`deskpet-executor`）操作这台 Windows 电脑：执行命令、管理脱离会话的后台任务、搬大文件、下载、调本机 HTTP 服务、看系统状态。范围以 Claude 列出的 8 条实际困境为准；之前那份 82 个工具的长文档作废。

**完成的标准**（在 5070 Ti 笔记本和 4090 上各验一次）：

1. Claude 查到 GPU 型号、显存、温度。
2. `download` 把约 2GB 的模型下到 `MODELS:/…`，中断后能续传，sha256 一致。
3. `job_start` 启动一个 10 分钟脚本，调用立即返回；中途能查状态、按偏移读日志、停止。
4. 关掉 Claude 桌面应用再打开，新会话 `job_list` 还能查到上一条任务，任务本身没被杀掉。
5. `http_local` 调 ComfyUI 出一张图。
6. 删除一个测试文件夹，本机弹出确认框；不点则 120 秒后拒绝，调用没有卡住。

## 已定的决定

| 决定 | 原因 | 放弃的方案 |
| --- | --- | --- |
| 执行器写在随包 Node 后端里（`apps/server/src/executor/`），新增入口模式 `executor-mcp`、`executor-job`、`executor` | 复用现有的 SQLite、托管 MCP 启动器、凭据库和 vitest；本机能直接测 | 长文档建议的 C# / .NET 另起一套 |
| 每个后台任务由一个独立的 runner 进程看管，状态写进 `executor/executor.db` | MCP 进程随 Claude 会话结束而退出，任务不能挂在它身上；也不依赖桌宠开着 | 常驻执行器守护进程（多一个要管的进程和 IPC） |
| runner 经一个立即退出的中间进程启动 | 父进程链断开，客户端按进程树清理 MCP 服务器时不会连带杀掉任务 | 直接 `detached` 启动 |
| 停止任务用 `taskkill /T /F` | 不需要原生模块 | Windows Job Object：更可靠，但要在 Rust 里另写 runner，留作后续 |
| 确认框是执行器自己弹的 Windows 置顶对话框（自带超时），同时让桌宠冒泡 | 桌宠没开时也能确认；不用在 Rust 里做带超时的自绘窗口 | 桌宠自绘确认面板（后续可换，接口不变） |
| 权限三档：只读放行；写入/执行/下载放行并记审计；永久删除、删文件夹、白名单外的程序要确认 | Claude 原话的分级 | L0–L4 五级、七种授权选项 |
| 受保护位置只承诺**防误操作** | 允许跑 PowerShell / python 后，路径检查拦不住有意绕过；照实写，不当安全保证 | 沙箱 / 独立低权限账户（单独立项） |
| 所有工具带可选 `machine_id`，现在只接受本机 | 多机转发时不用改工具签名 | 首版就做多机 |
| 不做：`artifacts`、`checkpoints`、`locks`、`events`、GPU 温度自动暂停、请求幂等、客户端管理界面 | 没有对应的实际困境 | — |

`run` 默认放行（只记审计）是 Claude 原话的设定，Owner 尚未单独确认。配置里留了 `confirm_run` 开关：Claude 在同一会话里读了不可信内容时可能被诱导执行命令，介意就打开。

## 工具（14 个）

`run`、`job_start`、`job_status`、`job_tail`、`job_stop`、`job_list`、`fs_copy`（含移动）、`fs_delete`、`fs_hash`、`fs_find`、`roots_list`、`http_local`、`download`、`sysinfo`，另加 `approval_status` 查确认结果。

约定：

- 路径可以写 `NAME:/子路径`，按本机 `executor/config.json` 的 `roots` 解析；也接受绝对路径。受保护位置（`.ssh`、凭据目录、浏览器配置、Claude / Codex 数据目录、执行器自己的目录）一律拒绝，判断前先解析符号链接和目录联接。
- `run` 就是"启动任务并等到超时"，输出落在任务日志里，超长部分用 `job_tail` 按字节偏移续读。
- 复制、移动、下载都是任务。移动跨盘时先校验目标再删源；下载写 `.part`，校验通过才改名，服务器文件变了不续传。
- 网络盘没有回收站，删除按永久删除处理（要确认）。
- 需要确认的调用立即返回 `waiting_approval` 和 `approval_id`；批准的是那一次请求本身，批准后自动执行一次。
- 拿不到的指标返回 `null` 和原因，进度不估算。
- 返回内容和审计日志里的 token / 密钥自动打码。Hugging Face token 存 Windows 凭据管理器，只发给 `huggingface.co`。

## 桌宠这一侧

- Rust 新模块 `executor.rs`：一个只听本机的通知口（任务完成、等待确认时桌宠冒泡）和一个调用 Node 命令行的命令。
- 控制台新页面「执行器」：任务列表与停止、逻辑路径状态、「停止所有任务」（停止后拒绝新请求，直到手动解除）、Claude 桌面应用的注册。

## 风险与未知

- **Claude 桌面应用退出时是否把 MCP 服务器放在 Job Object 里一起杀。** 如果是，断开父进程链也不够，任务会被带走。完成标准第 4 条就是验这个；不过就改用 WMI `Win32_Process.Create` 启动 runner。
- **`taskkill /T` 漏掉父进程已退出的孙进程。** 发现后改 Job Object runner。
- **Windows 上每个进程的显存** 在 WDDM 下常拿不到，返回 `null`。
- **多机阶段确认框的位置。** 现在弹在被操作的机器上；做转发后应改为弹在发起的机器或按机器预授权，届时由 Owner 定。
- ChatGPT 不能启动本机 stdio 服务，不在本计划范围。

## 验证

- `npm test`：执行器单测（路径解析与保护、打码、任务生命周期、日志偏移、复制校验、下载续传、本机 HTTP 限制、确认流程用注入的假确认器）。
- `npm run typecheck`、`cargo check`。
- 实机：上面 6 条完成标准。没在实机跑过的项在 QA 记录里标"未验证"。
