# 自研电量读取（替换 BatteryHub）

日期：2026-12-06 · 分支：`claude/desk-pet`

## 目标

用自己写的代码读无线设备电量，直接跑在 LV999 进程里，去掉对 BatteryHub（GPL-3.0）的依赖、单独的 exe 和 Rust 1.99 工具链。

## 洁净室规则

- 只依据公开文档和 Windows API：Logitech 公开的 HID++ 2.0 功能说明、Microsoft 的设备属性 / Windows.Devices.Bluetooth 文档、Bluetooth SIG 公开规范。
- 不打开、不参考 BatteryHub 或其他 GPL 项目（Solaar、OpenRGB、asusctl 等）的源码。BatteryHub 的 JSON 输出只用作结果对照。
- 没有公开资料的协议（ASUS ROG 接收器）只能用我们自己抓到的通信记录来实现。

## 设计

`packages/battery`（crate `lv999-battery`）：`read_all() -> Vec<Device>`，字段与前端 `BatteryDevice` 一致。

| 来源 | 文件 | 方法 |
| --- | --- | --- |
| 蓝牙（BLE + 经典） | `bluetooth.rs` | 设备节点属性 `{104EA319-6EE2-4701-BD47-8DDBF425BBE5},2`（Windows 自己读到的电量）；是否已连接按蓝牙地址查 `BluetoothLEDevice` / `BluetoothDevice` 的 `ConnectionStatus` |
| Logitech 接收器 / 直连 | `logitech.rs` | HID++ 2.0：ping 判断设备在线，按功能表依次尝试 0x1004 统一电量、0x1000 电量状态、0x1001 电压（自带锂电曲线换算），0x0005 名称和类型，0x0003 设备编号作为稳定 key |

宿主 `battery.rs` 每 60 秒在后台线程调用一次 `read_all()`，推送方式不变。

`examples/probe.rs`：命令行打印 JSON，用来在真机上对照。

## 结果（已完成）

- 本机实测与 BatteryHub 一致：G613 80%（同一个 key `logi:unit:DE75E441`）；另外读到了 BatteryHub 没列出的 Xbox 手柄和 Wacom（当前未连接，正确标为未连接）。
- 耗时：首次约 1.5 秒，之后约 0.4 秒（设备名称等只问一次）。按地址逐个查连接状态；枚举全部蓝牙端点要等约 30 秒，所以不用。
- Logitech 设备睡眠后保留最后读数 30 分钟，标为 asleep。
- `npm run probe:battery` 打印当前读数；`npm run test:battery` 跑单元测试（CI 也跑）。
- 未验证：蓝牙设备在“已连接”状态下的读数（本机手柄和 Wacom 当时都没开）；Logitech 直连 USB 和 0x1004 / 0x1001 两种电量功能（G613 用的是 0x1000）。

## 范围

- 先覆盖本机实际有的设备：G613（LIGHTSPEED）、Xbox 手柄和 Wacom（蓝牙）。
- ROG Harpe Ace：等抓包。在那之前，打包时如果带了 BatteryHub，就只用它补本地读不到的设备（按 key 前缀和名称去重）；不带也能正常工作。
- 以后加品牌：在 `packages/battery/src/` 加一个文件，在 `read_all` 里注册。
