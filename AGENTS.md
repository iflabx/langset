# LangSet 开发指南

在开发检出目录中改代码。动手前用 `git rev-parse --show-toplevel` 和 `git status --short --branch` 核对目录、分支及已有改动，用 `git rev-parse --short HEAD` 记录基线。保留他人的改动。正式部署目录只用于部署已指定的版本。

## 去哪里找依据

- **产品行为**以当前获批需求、适用 PRD 和 Owner 已确认的修订为准。账号、项目权限和共享草稿见 [v2 PRD](docs/PRD-langset-v2.md)，选取、数据处理和项目助手见[处理与助手 PRD](docs/PRD-data-selection-and-assistant.md)，继承的单人流程见 [Phase 1A PRD](docs/PRD-langset-v1.md)。后续修订只覆盖明确变更的行为。
- **技术设计**按[文档导航](docs/README.md)选择对应架构、测试计划和 [ADR](docs/adr/)。评测执行与评分可从[评测说明](docs/runbooks/evaluation-langfuse-scores.md)进入，改 Langfuse 集成时核对 [SDK 合同](docs/architecture/langfuse-sdk-contract.md)，涉及该合同时运行 `npm run test:evaluation-sdk`。术语以 [CONTEXT.md](CONTEXT.md) 为准，新增架构决策按[领域文档约定](docs/agents/domain.md)记录。
- **任务范围**以已批准的 Issue、请求或 Ticket 为准。有 Ticket 时通读该票，核对授权、依赖、暂停条件和验收标准，再读所涉合同章节。公开检出可直接使用获批请求和公开合同。私有 Spec 随任务提供时才引用。冻结原型只在 Owner 明确要求时修改。更新调研结论须核对一手来源，报告整改进展须有对应代码和验证证据。
- **实现入口**在 `apps/api/` 查找 Fastify 启动、HTTP 插件和路由，在 `apps/worker/` 查找任务领取、执行和结算，在 `packages/` 查找业务用例、领域规则和基础设施，正式前端在 `apps/web/`。启动服务见[启动与配置](docs/getting-started.md)，前端开发另读[前端说明](apps/web/README.md)和[前端目录规则](apps/web/AGENTS.md)。修改页面时复用已有组件、样式令牌和交互方式。

## Proportional changes

按改动影响选择验证。命令见[贡献指南](CONTRIBUTING.zh-CN.md)，后续修改只重跑受影响的检查。扩大验证范围要有具体风险或明确验收要求。

- **仅文档** 检查最终差异、Markdown 链接（含章节锚点）、表格和围栏，解析改过的 JSON 示例，渲染改过的 Mermaid 图。最后运行一次 `npm run docs:check`。纯文档修改到此即可交付。
- **仅展示** 文案、无障碍标签或样式调整，核对受影响位置。TS/TSX 运行 `npm --workspace @langset/web run typecheck`，有浏览器时定向检查该页面。操作、导航、权限、存储状态、API 或领域含义发生变化时，按行为变更处理。
- **行为变更** 先确定可观察的验收条件与受影响入口。新逻辑或回归先复现，再验证修复。已授权的局部缺陷沿用原任务。原因不明、间歇失败或反复回归时再扩大诊断范围。核对正常流程、关键失败路径和权限边界，按影响选择静态检查及构建。
- **前端行为变更** 对照[对应原型](docs/prototypes/)和 Owner 已确认的修订，在当前任务里记录受影响的字段、顺序、文案、状态和排除项。检查实际操作及相关空态、错误态和窄屏表现。只展示本次已实现的操作，并在服务端校验权限。涉及早期设计时查[前端迁移记录](docs/architecture/phase1a-frontend-reuse.md)。

## Complete root-cause scope

从失败的业务约定追到实际调用方。共用校验、规划、持久化或恢复路径出现分歧时，在负责该决定的模块修复，并通过受影响的公开入口验证。需要时合并重复逻辑、调整内部接口或移除被取代的分支。保留权限、固定确认、不可变数据、预算和无障碍约束。

助手规划、纠错或恢复改动参照[机制整理方案](docs/assistant-mechanism-consolidation-2026-10-22.md)的相关章节。回归要走到纠正后的继续执行或完成，记录首次失败，并区分自动恢复、正常用户澄清与技术人员介入。

## 分支、审阅与交付

1. 在已授权的功能或批次分支实现行为变更。同批 Ticket 共用分支，`main` 用于集成。[开发流程](docs/agents/development-workflow.md)规定建分支、合并、推送和发布。分别核对合并、推送、Tag、Release 和正式部署所获授权，已覆盖的动作沿用原授权。
2. 执行行为 Ticket 时使用 `implement` 和 `ponytail full`，审阅使用 `code-review`。环境缺少技能时说明缺项，并按本文件的实现与验证步骤提供实际证据。项目验收条件、数据与预算边界及 Owner 明确的暂停点持续有效。
3. 按[审阅规则](docs/agents/ticket-review-protocol.md)对最终实现差异做一次 Standards 与 Spec 审阅，纳入待提交的改动。迁移、鉴权、删除、发布、共享解析器及部署切换等风险在同次审阅中覆盖。修复 P0/P1 后定向复检。
4. 在授权分支只提交本任务文件。在[任务记录](docs/agents/issue-tracker.md)中保存一次代码 SHA、检查结果和未验证项。分开记录[分诊状态](docs/agents/triage-labels.md)、实现进度与 Owner 验收。Phase 1A 历史进度见[实施台账](docs/agents/phase1a-progress.md)。按已授权批次继续至约定验收点，单票授权止于该票。

## Owner browser checkpoint environment

- 按当前 Spec 的批次复用指定验收环境。增量存储切换见[测试计划 H.3](docs/test-plan-phase1a.md#h3-切换与验收规则)。操作前核对 Compose 项目、目录、端口、网络、数据库和存储桶，确保与正式部署及其他项目隔离。Web 默认绑定回环地址，其他访问方式按已有授权配置。
- 用固定提交设置 `GIT_SHA`，只重建改过的服务。核对实际运行版本、`/health`、`/health/ready`，并确认一次前端请求到达预期后端。未改服务沿用已记录版本。纯文档变更无需运行时验收，纯后端变更按验收约定验证运行路径。
- 默认用一个合成项目和管理员、编辑者两个测试账号，保留既有账号与数据。交付时给出访问方式、最短验收步骤及实际观察结果，区分自动检查与浏览器实测。Owner 明确验收后记录对应 SHA。仅清理已确认专属且可丢弃的资源，保留共享环境及用户数据。

## 文档与公开仓库

使用 UTF-8 和当前中文产品术语。每项要求保留一个权威出处。修改[系统主流程](docs/system-flow-v2.md)时，将首个 Mermaid 块与[源图](docs/system-flow-v2.mmd)对齐，并用以下命令更新 PNG。

```sh
npx -y @mermaid-js/mermaid-cli@11.12.0 -i docs/system-flow-v2.mmd -o docs/system-flow-v2.png -b white -w 5600 -H 1800 -s 1
```

公开仓库使用合成测试数据和脱敏示例。凭据通过运行环境注入，避免写入文档、日志或 Git。私有 Ticket、验收截图、预算及部署记录保存在忽略的 `.scratch/` 或私有存储。对外报告隐去内部主机、用户目录和真实项目或会话标识。发布前运行 `npm run security:check` 和 `npm run docs:check`。涉及项目命名时另跑 `npm run rename:check`。
