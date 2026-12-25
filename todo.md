# Kero TODO

## 当前状态
- [x] `packages/shared`：通用事件信封与 4 个最简接口（`ModelProvider`、`EventStore`、`Source`、`Channel`）
- [x] `packages/core`：事件总线 `EventBus`（先落盘再广播、订阅隔离）
- [x] `pnpm verify` 类型检查与架构边界检查通过
## 最小 Agent 闭环（已跑通 🎉）
- [x] **真存储（`apps/server`）**：Postgres 实现 `EventStore`，已在本地 PostgreSQL 18 实测通过
- [x] **最小大脑（`packages/core`）**：极简 `Agent` 已完成（`user.said` → 查最近对话 → 调模型 → `agent.replied` → 出口发送）
- [x] **真模型 + 入口（`apps/server`）**：接入讯飞星辰 MaaS DeepSeek + 命令行聊天入口，实测闭环跑通

## 阶段二：收事件接口 + Windows 观察器（代码已完成）
- [x] `apps/server/src/server.ts`：HTTP 接口（`GET /health`、`POST /events`、`GET /events`），实测通过
- [x] `apps/observer`：Rust Windows 观察器（`win32.rs` + `observer.rs` + `main.rs`），变化才记、默认忽略密码管理器、断连短暂缓冲

## 阶段三：地基 —— 工具调用循环 + 5 个原子工具（已实测通过）
- [x] `packages/shared/src/tools.ts` + `contracts.ts`：`Tool` 契约与 `toolCalls` 消息格式
- [x] `packages/core/src/agent.ts` + `apps/server/src/deepseek.ts`：工具调用循环（默认最多 5 轮，调用记 `tool.called`）
- [x] 5 个原子工具：`query`（`packages/core/src/tools/query.ts`）、`read` / `write` / `edit` / `search`（`apps/server/src/tools/`），文件操作锁死在 `data/` 内

## 启动命令
- 聊天：`pnpm --filter @kero/server chat`
- 事件服务：`pnpm --filter @kero/server serve`
- 观察器：`pnpm --filter @kero/observer observe`

## 下一步可选（往闭环上挂什么）
- 后台主动思考循环（定时醒来自己判断要不要说话）
- 长期记忆与上下文拼装（升级“捞 20 条”）
- 桌宠前端（Electron 透明置顶窗口）
