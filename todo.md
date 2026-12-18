# Kero TODO

## 当前状态
- [x] `packages/shared`：通用事件信封与 4 个最简接口（`ModelProvider`、`EventStore`、`Source`、`Channel`）
- [x] `packages/core`：事件总线 `EventBus`（先落盘再广播、订阅隔离）
- [x] `pnpm verify` 类型检查与架构边界检查通过

## 下一步：跑通最小 Agent 闭环
1. **真存储（`apps/server`）**：用 Postgres 实现 `EventStore`，把事件真存进库并支持按时间/类型查询。
2. **最小大脑（`packages/core`）**：写一个极简 `Agent`，收到输入（如 `user.said`）后查最近事件、拼上下文调 `ModelProvider`、通过 `Channel.send` 回复并记为 `agent.replied` 事件。
3. **真模型 + 入口（`apps/server`）**：接入 DeepSeek（实现 `ModelProvider`），加一个命令行或 HTTP 入口，真跑通“输入 → 落库 → 思考 → 回复”。

## 跑通后再挂上的东西
- Windows 观察器（`window.focused` / `user.idle`）
- 后台主动思考循环
- 桌宠前端
