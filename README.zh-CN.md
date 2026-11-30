# LangSet

[English](README.md) · [启动与配置](docs/getting-started.md) · [文档导航](docs/README.md) · [变更日志](CHANGELOG.md)

LangSet 是团队制作测试集、评测智能体和验证回归的工作区。可以从原始资料整理出测试题，发布可复用的版本，用同一套题比较两次运行，再把待改进或需要保持的题纳入下一版验收。从评测报告和回归结果可以查到当时使用的测试集版本及原题来源。

## 主要功能

| 功能                  | 可以做什么                                                                                                                                                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 项目与权限            | 使用个人账号，通过项目邀请协作，按权限查看资料、编辑草稿和管理连接。                                                                                                                                                                                  |
| 原始数据与选题        | 上传 CSV、JSON、JSONL，映射字段并保留原文件。按条件筛选，预览全部匹配结果或随机样本，再选入草稿。                                                                                                                                                     |
| 测试集                | 手动添加问题或从原始资料选题，在同一个编辑器里添加追问、期望输出和嵌套 Metadata。共享草稿支持多人编辑，离开字段后自动保存。发布后的版本固定，可查看版本历史和来源，导出数据及溯源。新版问答测试集支持将单轮和多轮题导出为同一份 CSV，再导入 LangSet。 |
| 数据处理与项目助手    | 清洗、改写、扩充题目，或依据背景文档生成候选。人工核对后保存到草稿。试用中的项目助手也可查资料、准备草稿和查看结果。管理员可以配置多个 OpenAI 兼容服务和密钥，使用者可在助手或数据处理时选择已启用的模型。                                            |
| 评测与执行过程        | 接入 Dify Chat / Chatflow 或通过 Agent Server 接入 LangChain / LangGraph。用已发布版本跑全部或部分题目，查看逐轮回答及应用提供的模型、工具等节点记录。                                                                                                |
| Langfuse 评分与数据集 | 同步本地版本、绑定外部数据集，或从 Langfuse 触发已配置的评测。评测报告记录收到的分数和理由，可设置通过条件。配置好按需规则后，从本地版本发起评测时可指定一个或多个评分器。                                                                            |
| Agent 对比            | 在同一已发布测试集版本下比较两份已结束的普通评测。对齐题目，筛选一个或多个评分器，查看均分、退步题和缺分，导出 HTML 报告或 CSV 明细。                                                                                                                 |
| 回归测试              | 从单次报告收录未达标的题，也可从 Agent 对比收录退步题，或加入需要保持通过的题。发布带验收要求的回归集，复跑后检查哪些问题已修复、哪些仍不达标，并追溯原题和作答。                                                                                     |

## 跑一次评测

1. 登录 LangSet 并进入项目。在 **数据管理 → 测试集** 打开已有版本。手头只有文件时，先上传到「原始数据」，选几道题放入草稿，核对后发布版本。
2. 管理员在 **设置 → 被测应用** 配置并检查应用连接。需要评分时，在该项目的 **Langfuse 连接** 核对目标项目。只运行指定评分器时，先配置对应的触发规则。 [评测使用说明](docs/runbooks/evaluation-langfuse-scores.md) · [配置按需评分规则](apps/web/src/help/articles/scoring-setup.md)
3. 在版本页点 **发起评测**，选被测应用，先跑一道题。到 **评测** 打开报告，核对实际回答和可用的执行过程。评分返回后，可以查看分数和评分理由。
4. 要比较升级前后的效果，用同一版本和题目再跑一次，在 **评测 → Agent 对比** 选基准和对照。需要持续跟踪的问题可加入 **回归测试**，留到下一版按验收要求复测。

应用左栏「设置」上方的 **帮助文档** 对应 `/help`。可以按任务查找导入、评测和回归教程，也可以搜索「没出分」「退步题」等现象，直接打开对应步骤。 [Dify 接入](apps/web/src/help/articles/dify.md) · [LangChain 接入](apps/web/src/help/articles/langchain-tools.md) · [Agent 对比](apps/web/src/help/articles/agent-compare.md) · [回归测试](apps/web/src/help/articles/regression-guide.md)

## 启动与配置

[启动说明](docs/getting-started.md)包含 Docker Compose 安装、首个管理员初始化、模型 Worker 配置和源码开发命令。源码开发使用 Node.js 24。默认 Compose 配置要求显式凭据，测试身份默认关闭。

已有实例的版本升级、数据备份与运行故障定位见[升级与排查手册](docs/runbooks/upgrade-and-troubleshooting.md)。

## 架构

| 组件             | 职责                                                                                |
| ---------------- | ----------------------------------------------------------------------------------- |
| React Web        | 正式前端位于 `apps/web/`，使用 TanStack Router、TanStack Query 和 Tailwind CSS。 |
| Fastify Web 服务 | 账号、权限、业务 API、助手请求及正式前端静态文件。                                  |
| 普通 Worker      | 数据集、评测及清理任务。                                                            |
| 模型 Worker      | 模型处理任务；复用同一 Worker 入口，设置 `WORKER_TASK_GROUP=model`。                |
| PostgreSQL       | 账号、项目状态、草稿、版本、作业、助手进度和评测结果。                              |
| MinIO            | 原始文件、处理产物和导出文件。                                                      |

项目助手使用 Deep Agents TypeScript、LangGraph 和 LangChain 接入 OpenAI 兼容模型。数据处理和模型连接检查使用 AI SDK。LangSet 持久化执行进度、预算和业务回执，并为业务操作校验当前用户权限。 [助手运行时](docs/architecture/assistant-rebuild.md) · [运行时决策](docs/adr/0015-assistant-rebuild-boundaries.md)

## 仓库结构

| 路径        | 用途                                                         |
| ----------- | ------------------------------------------------------------ |
| `apps/web/` | 正式前端，开发命令见[前端说明](apps/web/README.md)。         |
| `apps/api/` | Fastify 启动、HTTP 插件和路由。                              |
| `apps/worker/` | 任务领取、执行与结算。 |
| `packages/` | [业务用例、领域规则、基础设施适配和共享代码](docs/architecture/repository-layout.md)。 |
| `tests/`    | 单元、集成与浏览器测试。                                     |
| `infra/docker/` | Dockerfile 和 Compose 配置。 |
| `docs/`     | [文档导航](docs/README.md)、产品合同、架构、运行说明和调研。 |
| `.scratch/` | 功能规格、tickets 与开发证据，仅本地保存，不随公开源码分发。 |

## 当前状态

本页以当前检出的代码为准。[变更日志](CHANGELOG.md)记录已打 Tag 的版本和最新 Tag 之后合入 `main` 的变化。项目助手仍标为试用。

## 贡献与安全

开发和验证见[贡献指南](CONTRIBUTING.zh-CN.md)、[测试与 CI](docs/testing.md)和[行为准则](CODE_OF_CONDUCT.zh-CN.md)。使用问题和缺陷走[支持入口](SUPPORT.md)，漏洞按[安全政策](SECURITY.zh-CN.md)私下报告。

本项目采用 [Apache-2.0](LICENSE) 许可证。

源码来源与保留的版权信息见[来源说明](ORIGIN.md)。
