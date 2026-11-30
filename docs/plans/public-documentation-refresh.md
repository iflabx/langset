# LangSet 公开文档更新方案

代码基线为 GitHub `main` 的 `1af459a`。该提交已通过基础检查和关键集成测试。仓库有 `v0.2.0` Tag，后续整改与目录重构记入 `Unreleased`。源码、已发布 Tag 和已部署实例分别按各自提交识别。[合并记录](https://github.com/iflabx/langset/pull/2) · [CI 记录](https://github.com/iflabx/langset/actions/runs/46446956608)

## 需要更新的文档

| 顺序 | 文件 | 核对到的问题和改动 |
| --- | --- | --- |
| 1 | 中英文 README、文档导航 | README 把正式项目助手描述为 AI SDK。当前助手使用 Deep Agents TypeScript、LangGraph 和 LangChain，数据处理使用 AI SDK。补上安装、排查、版本与反馈入口。 |
| 2 | 启动与配置、仓库结构 | 对齐根锁文件、`infra/docker/`、普通与模型 Worker、就绪探针和首次管理员初始化。把存量升级和运行故障定位导向独立手册。 |
| 3 | 中英文贡献指南 | 将旧的“两套依赖”改成一次工作区安装。说明两项 CI 的覆盖范围，并链接可复现的本地验证方法。 |
| 4 | v2 与助手架构、Langfuse SDK 合同、Phase 1A 测试计划 | 区分历史设计与当前实现，更新目录重构后的代码入口和测试入口，保留 PRD、冻结原型、历史台账与既有 ADR 的原义。 |

## 需要补充的文档

| 顺序 | 文档 | 交付范围 |
| --- | --- | --- |
| 1 | `CHANGELOG.md` | 记录 `v0.2.0` Tag 与随后合入 `main` 的用户可见变化，突出安装和运维影响。 |
| 2 | 英文快速开始 | 面向首次试用者，覆盖准备凭据、启动基础实例、确认就绪和创建管理员。中文启动文档继续承载完整配置。 |
| 3 | 测试与 CI 指南 | 区分单测、隔离集成和浏览器测试，列出命令、环境依赖、配置入口和 CI 当前选集。 |
| 4 | 升级与故障排查手册 | 覆盖固定版本、匹配的数据备份、升级核对、故障定位和回滚判断。旧单人身份绑定继续引用已有手册。 |
| 5 | `SUPPORT.md`、Issue 与 PR 模板 | 区分使用帮助、公开缺陷和私下安全报告，收集版本、最小复现和验证证据。已有许可证、贡献、安全与行为准则继续作为权威入口。 |

GitHub 的社区健康文件说明用于确定反馈与贡献入口，Keep a Changelog 用于组织版本变更。当前外部集成沿用已有配置和接口说明，通用 API 参考留待明确对外支持的接口范围后编写。[GitHub 社区健康文件](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/creating-a-default-community-health-file) · [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)

## 验收

- 从 README 能找到安装、运行排查、升级、贡献和版本记录。
- 文档中的目录、命令、环境变量和工作流与当前代码一致。用合成变量仅解析 Compose 配置，避免加载本机部署凭据。
- 核对最终改动的链接与锚点、表格、围栏和示例，再运行 `npm run docs:check` 和 `npm run security:check`。
