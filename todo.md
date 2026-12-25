# Kero TODO

## 已完成
- [x] **底座**（`packages/shared` + `packages/core`）：`EventBus`、`Agent`、三门记忆（Jev `JudgeProvider`）、`ContextManager`、`TaskScheduler`、`Pulse`（含 Jev 哨兵门、内部事件过滤、长载荷截断）
- [x] **共享客户端**（`packages/client`）：`KeroApi`（HTTP/SSE）
- [x] **服务端**（`apps/server`）：HTTP/SSE 接口、DeepSeek/Jev/Tavily 适配、Postgres 存储、审批队列、4 核心工具 + 3 扩展工具
- [x] **观察器**（`apps/observer`）：纯 Rust Win32 窗口/空闲采集器（`1.64 MB`）
- [x] **测试台**（`apps/web`）：极简对话 + 状态/任务/文件抽屉
- [x] **桌宠雏形**（`apps/pet`）：Tauri v2 像素青蛙、任务栏底边散步、抓起扑腾/重力下落、悬停弧形像素球（对话 / 历史 / 散步）

## 下一步（写信交互 · 按重要度分轮，每轮 1–2 个点）
- [ ] **第 1 轮 · 写信闭环**：点对话像素球展开像素信纸写信寄出 → Kero 写完回信后头顶冒像素信封 ✉ 等待拆信 → 点信封拆开读信（支持顺手回信）
- [ ] **第 2 轮 · 信箱（Mailbox）**：将旧 `ChatView` 改造为按日期整理的往来信箱（我寄出的 / Kero 回的 / Kero 主动寄来的 + 时间邮戳）
- [ ] **第 3 轮 · 实时姿态联动**：`server` SSE 透传 `observer` 状态 → 桌宠 0 token 实时切 `work / peek / sleep`
- [ ] **第 4 轮 · 状态拐点来信**：`Pulse` 改为久坐 / 离开回来 / 切去摸鱼拐点主动写信 + `POST /pulse/trigger` 手动测试
- [ ] **第 5 轮 · 干活闭环与部署**：信件内联审批、外置像素图集替换、`apps/server` 上云部署

## 启动命令
- 服务端：`pnpm --filter @kero/server serve`
- 观察器：`pnpm --filter @kero/observer observe`
- 桌宠：`pnpm --filter @kero/pet tauri dev`
- Web 测试台：`pnpm --filter @kero/web dev`
