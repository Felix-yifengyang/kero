# Kero 架构

```mermaid
flowchart TB
    SRC["Sources"] -.-> EVT

    subgraph KERO["Kero"]
        direction TB
        EVT["Events / Memory<br/>perception · governance · retrieval"]
        DATA[("Data<br/>Postgres / memory / soul / rule")]
        THINK["Think / Tasks / Pulse"]
        EVT <--> DATA
        DATA --> THINK
        EVT --> THINK
    end

    JUDGE["Jev"] -.control.-> EVT
    THINK -.reason.-> LLM["LLM"]
    THINK -.call.-> TOOLS["Tools"]
    THINK -.output.-> OUT["Outputs"]
    BIZ["Business Pulse"] -.strategy.-> THINK

    classDef ext stroke-dasharray: 5 5
    class SRC,OUT,JUDGE,LLM,TOOLS,BIZ ext
```

框里的是 Kero 本身，数据只在这里写：结构化存 Postgres，非结构化存本地 Markdown 文件（`data/MEMORY.md`、`data/SOUL.md`、`data/RULES.md`）；业务专属配置由框外按需维护（如 `info` 的 `data/INFO.md` 关注标签与屏蔽词）。

- **Sources（信息来源）**：用户发言、桌面窗口/空闲观察、公开情报源（RSS / HN / GitHub / JSON）及后续外部事件。
- **Outputs（交互出口）**：网页、桌宠、情报速报页（`apps/info`）、手机等前端交互端。
- **Events · Memory（`EVT`）**：对应 `EventBus` + `MemorySystem`，统一落事件并过三门——过滤门（Perception）筛选分类（支持对话消息与外部观察摘要静默沉淀），治理门（Governance）合并/冲突标注后写 `data/MEMORY.md`（变更记 `memory.updated`），检索门（Retrieval）按需注入上下文。
- **Think · Tasks · Pulse**：对应 `Agent` / `TaskScheduler` / 底座通用 `Pulse`（定时增量拉取事件、游标与冷却控制）；具体业务的摘要口径与主动发言策略通过 `Business Pulse` 在框外按接口注入。

虚线节点均通过接口接入、随时可换（坏一个其余照常）。当前 `JUDGE` 接 Jev，`LLM` 接 DeepSeek，`Business Pulse` 接桌宠活动策略（`pet-pulse`）与情报突发监测（`info`，配合「我关心的」+「破茧热点」双轨速报），`Tools` 含核心工具（`core`：`read` / `write` / `edit` / `bash`）与扩展工具（`extension`：`query` / `schedule` / `search`）。
