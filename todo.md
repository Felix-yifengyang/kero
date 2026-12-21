# Kero TODO

## 当前状态
- [x] `packages/shared`：通用事件信封与 4 个最简接口（`ModelProvider`、`EventStore`、`Source`、`Channel`）
- [x] `packages/core`：事件总线 `EventBus`（先落盘再广播、订阅隔离）
- [x] `pnpm verify` 类型检查与架构边界检查通过
## 最小 Agent 闭环（已跑通 🎉）
- [x] **真存储（`apps/server`）**：Postgres 实现 `EventStore`，已在本地 PostgreSQL 18 实测通过
- [x] **最小大脑（`packages/core`）**：极简 `Agent` 已完成（`user.said` → 查最近对话 → 调模型 → `agent.replied` → 出口发送）
- [x] **真模型 + 入口（`apps/server`）**：接入讯飞星辰 MaaS DeepSeek + 命令行聊天入口，实测闭环跑通

## 启动命令
`pnpm --filter @kero/server chat`

## 下一步可选（往闭环上挂什么）
- Windows 观察器（`window.focused` / `user.idle`）
- 后台主动思考循环
- 桌宠前端
