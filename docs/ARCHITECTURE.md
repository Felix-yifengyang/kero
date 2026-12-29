# Kero 架构

```mermaid
flowchart TB
    SRC["Sources"] -.-> EVT

    subgraph KERO["Kero"]
        direction TB
        EVT["Events / Memory<br/>perception · governance · retrieval"]
        DATA[("Data<br/>Postgres / data/*.md")]
        THINK["Think / Tasks / Pulse"]
        EVT <--> DATA
        DATA <--> THINK
        EVT --> THINK
    end

    JUDGE["Judge"] -.control.-> EVT
    THINK -.reason.-> LLM["LLM"]
    THINK -.call.-> TOOLS["Tools"]
    THINK -.output.-> OUT["Outputs"]
    BIZ["Business Modules"] -.strategy / route.-> THINK
    BIZ -.events / read.-> EVT
    BIZ -.reason.-> LLM
    BIZ -.control.-> JUDGE

    classDef ext stroke-dasharray: 5 5
    class SRC,OUT,JUDGE,LLM,TOOLS,BIZ ext
```

框里的是 Kero 本身，数据只在这里写：结构化经 `EventBus` 存 Postgres（含任务与业务配置），非结构化经框里 `DocStore` 存本地 `data/*.md`（`MEMORY.md`、`SOUL.md`、`RULES.md` 及业务登记文档如 `INFO.md`）。

- **Sources（信息来源）**：用户发言、桌面窗口/空闲观察、`INFO.md` 订阅网站（RSS/Atom）及后续外部事件。
- **Outputs（交互出口）**：网页端（`apps/web`，含对话与情报视图）、桌宠端（`apps/pet`）、手机等前端交互端。
- **Events · Memory（`EVT`）**：对应 `EventBus` + `MemorySystem`，统一落事件并过三门——过滤门（Perception）筛选分类（支持对话消息与外部观察摘要静默沉淀），治理门（Governance）合并/冲突标注后写 `data/MEMORY.md`（变更记 `memory.updated`），检索门（Retrieval）按需注入上下文。
- **Think · Tasks · Pulse**：对应 `Agent` / `TaskScheduler` / 底座通用 `Pulse`（定时唤醒、前置钩子、游标与冷却控制、统一发主动消息与推送）；具体业务的策略与路由通过 `Business Modules` 在框外按接口接入。

虚线节点均通过接口接入、随时可换（坏一个其余照常）。当前 `Judge` 接 Jev，`LLM` 接 DeepSeek，`Business Modules` 均以统一 `ServerModule` 接口平级接入 `pet`（桌宠活动策略与主动来信）与 `info`（基于 `INFO.md` 配置文件的订阅制情报速报），`Tools` 含核心工具（`core`：`read` / `write` / `edit` / `bash`）与扩展工具（`extension`：`query` / `schedule` / `search`）。
