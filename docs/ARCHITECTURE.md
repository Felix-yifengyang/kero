# Kero 架构

```mermaid
flowchart TB
    SRC["Sources"] -.-> EVT

    subgraph KERO["Kero"]
        direction TB
        EVT["Events / Memory<br/>perception · governance · retrieval"]
        DATA[("Data<br/>Postgres / memory / soul / rule")]
        THINK["Think / Tasks"]
        EVT <--> DATA
        DATA --> THINK
        EVT --> THINK
    end

    JUDGE["Jev"] -.control.-> EVT
    THINK -.reason.-> LLM["LLM"]
    THINK -.call.-> TOOLS["Tools"]
    THINK -.output.-> OUT["Outputs"]

    classDef ext stroke-dasharray: 5 5
    class SRC,OUT,JUDGE,LLM,TOOLS ext
```

框里的是 Kero 本身，数据只在这里写：结构化存 Postgres，非结构化存本地 Markdown 文件（`data/MEMORY.md`、`data/SOUL.md`、`data/RULES.md`）。

- **Sources（信息来源）**：用户发言、桌面窗口/空闲观察、浏览器及后续外部事件。
- **Outputs（交互出口）**：网页、桌宠、手机等前端交互端。
- **Events · Memory（`EVT`）**：对应 `EventBus` + `MemorySystem`，统一落事件并过三门——过滤门（Perception）筛选分类，治理门（Governance）合并/冲突标注后写 `data/MEMORY.md`（变更记 `memory.updated`），检索门（Retrieval）按需注入上下文。
- **Think · Tasks**：对应 `Agent` / `Pulse`，负责对话循环、主动心跳与工具调度。

虚线节点均通过接口接入、随时可换（坏一个其余照常）。当前 `JUDGE`接 Jev，`LLM` 接 DeepSeek，`Tools` 含核心工具（`core`：`read` / `write` / `edit` / `bash`）与扩展工具（`extension`：`query` / `schedule` / `search`）。
