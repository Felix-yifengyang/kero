# AGENTS.md

先看 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

- 框里不依赖具体厂商，数据只由框里写入 。
- 框外通过接口接入，可随时替换。
- 改架构先改图。
- 少写废话：日志、CLI、前端界面和文档只留必要信息，不堆提示文案。
- 改代码前先执行 [letmecheck](.agents/skills/letmecheck/SKILL.md)。
