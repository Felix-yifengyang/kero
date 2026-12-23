# Kero 架构

```mermaid
flowchart LR
    SRC["信息来源<br/>窗口 · 浏览器 · 外部事件"] -.-> KERO
    KERO -.-> OUT["交互出口<br/>桌宠 · 命令行 · 手机"]

    subgraph KERO["Kero（云端常驻）"]
        direction TB
        EVT["事件 · 记忆<br/>过滤门 · 治理门 · 检索门"]
        ME["偏好 · 人格 · 规则"]
        THINK["思考 · 任务"]
        DATA[("数据<br/>Postgres / 文件")]
    end

    KERO -.- EXT["外接能力<br/>大模型 · 判断模型（Jev） · 浏览器 · 工具 · 语音"]

    classDef ext stroke-dasharray: 5 5
    class SRC,OUT,EXT ext
```

框里的是 Kero 本身，数据只在这里写，结构化存 Postgres，非结构化存本地文件。

记忆分三门：过滤门筛选分类，治理门合并/冲突标注后写入 `data/MEMORY.md`（变更记 `memory.updated`），检索门按需注入；三门仅依赖判断模型接口（当前接 Jev）。

框外的随时能换：换一个不影响其他，坏一个其余照常运行，出了更好的就接进来。
