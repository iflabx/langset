# LangSet 目录结构优化方案

- 日期：2026-11-30
- 状态：实施记录见[当前仓库结构](repository-layout.md)
- 适用基线：`main` 的 `f2ee749`，源码树与整改分支的 `2a15939` 一致
- 目标：在不改变产品合同、数据格式、权限模型和部署拓扑的前提下，逐步形成清晰、可测试、可回滚的应用目录结构

## 1. 结论

在迁移基线，运行时只有一套正式前端。`frontend-v3/` 是正式 React 前端，构建产物由 Fastify 从 `dist/web` 提供。`src/web/` 是历史前端遗留，根目录 `vite.config.ts`、少量单元测试和旧代码仍引用它，所以目录看起来像有两套前端。

优化采用分阶段迁移，不直接一次性把所有 TypeScript 文件搬到新目录。最终结构使用 `apps/` 表示可部署进程，使用 `packages/` 表示可复用业务和基础设施，使用 `tests/` 表示验证代码。每一阶段都保持原有 HTTP、数据库、对象存储、Worker 和前端行为不变。

推荐最终入口如下：

```text
apps/
  web/                         # React、TanStack Router、Vite
  api/                         # Fastify 组装、插件、HTTP 路由适配
  worker/                      # 作业领取、租约、重试和任务执行
packages/
  domain/                      # 领域规则和用例，不依赖 Fastify
    assistant/
    evaluation/
    materials/
    processing/
    projects/
    versions/
  infrastructure/              # PostgreSQL、MinIO、模型、可观测性
    database/
    object-storage/
    observability/
    config/
  contracts/                   # HTTP DTO、事件和跨进程稳定类型
  shared/                      # 无业务副作用的通用工具
tests/
  unit/
  integration/
  e2e/
  support/                     # 测试夹具、容器和合成数据
infra/
  docker/                      # Dockerfile、Compose 片段和部署辅助文件
docs/
scripts/
```

`packages/domain` 的子目录按业务边界组织，而不是按数据库表或单个 HTTP 路由组织。`apps/api` 和 `apps/worker` 只负责进程组装、传输适配、调度和生命周期，不重新实现领域规则。

## 2. 当前问题与边界

| 现状 | 影响 | 处理方式 |
| --- | --- | --- |
| 正式前端名为 `frontend-v3/` | `v3` 是迁移历史名称，不能表达当前唯一生产入口 | 先保持路径稳定，清理旧入口后再改为 `apps/web/` |
| `src/web/` 仍保留 13 个文件 | 与正式前端形成假双轨，旧 Vite 根配置仍可误启动 | 迁移仍有价值的测试工具后删除目录 |
| 根目录 `vite.config.ts` 指向 `src/web` | 根目录前端命令可能误用历史实现 | 删除旧配置，前端命令统一指向正式应用 |
| `src/server/app.ts` 约 11,000 行 | HTTP 组装、授权、静态文件和业务逻辑耦合，修改风险高 | 先抽出插件和路由注册，再将用例下沉到领域包 |
| `src/worker/main.ts` 约 4,000 行 | 领取、租约、重试、结算和各任务处理互相牵连 | 保留一个入口，逐步拆为调度、租约和任务处理器 |
| 根依赖与 `frontend-v3` 各有一份 lockfile | 依赖版本可能漂移，安装和 CI 规则重复 | 清理历史前不迁移，前端稳定后再评估 npm workspace |
| 测试夹具散落在业务测试和根目录脚本 | 测试支持代码难以复用，生产代码边界不清 | 只迁移实际复用的夹具到 `tests/support/` |

下列内容不属于本方案的第一阶段：产品 API 改名、数据库表重命名、数据格式迁移、权限规则变化、前端视觉重做、引入新的消息中间件或更换 Fastify/React。

## 3. 目标目录与职责

### 3.1 `apps/web`

将当前 `frontend-v3/` 作为正式前端应用迁入。保留 `src/routes/`、`src/components/`、`src/services/`、`src/hooks/` 和 `src/types/` 的业务分工。页面组件负责展示和交互，服务层负责 HTTP 调用，权限仍由服务端校验。

```text
apps/web/
  src/
    routes/
    components/
      ui/
    services/
    hooks/
    lib/
    types/
    help/
  public/
  package.json
  tsconfig.json
  vite.config.ts
```

当前大型页面和助手组件先只做边界记录，不在目录迁移中重写。后续按实际调用方拆分，避免把纯目录重排和交互变更混在同一提交。

### 3.2 `apps/api`

API 应用只保留启动和组合职责。

```text
apps/api/
  src/
    main.ts              # 读取配置并监听端口
    app.ts               # 创建 Fastify、注册插件和路由
    plugins/              # cookie、静态文件、错误处理、请求上下文
    routes/               # HTTP 适配和 DTO 校验
      accounts.ts
      drafts.ts
      evaluation.ts
      materials.ts
      processing.ts
      projects.ts
      versions.ts
      assistant.ts
    health/               # health、ready、metrics
```

现有 `src/server/modules/*` 先按文件迁入 `routes/`，保持 `register...` 接口和 URL 不变。路由中的事务协调和业务规则再下沉到 `packages/domain`，不为了目录名进行一次性重构。

### 3.3 `apps/worker`

Worker 入口只负责启动、关闭和循环调度。任务处理器按任务类型分开，所有处理器使用统一的任务上下文、幂等和结算接口。

```text
apps/worker/
  src/
    main.ts
    runtime/
      claim.ts
      lease.ts
      retry.ts
      settlement.ts
      health.ts
    handlers/
      parse-asset.ts
      process-data.ts
      evaluation-run.ts
      publish-version.ts
      controlled-deletion.ts
```

旧任务类型的状态、租约、重试、取消和迟到写入保护必须保持现有契约。拆分完成前不改变队列表结构或任务状态名称。

### 3.4 `packages/domain`

领域包不导入 Fastify、React 或具体 HTTP 请求对象。每个领域暴露明确的命令、查询和结果类型，依赖通过参数或端口传入。

| 领域包 | 首批来源 | 主要责任 |
| --- | --- | --- |
| `assistant` | `src/assistant/`、`src/assistant-rebuild/` | 会话、预算、恢复、工具边界和助手状态 |
| `evaluation` | `src/evaluation/` | 评测运行、快照、评分、报告和导出 |
| `materials` | `src/materials/`、`src/parser/`、`src/mapping/` | 上传、解析、字段映射和来源记录 |
| `processing` | `src/processing/`、`src/recipe/` | 处理配方、执行、审查、采用和恢复 |
| `projects` | `src/management/`、`src/security/project-access.ts` | 项目、成员、权限和生命周期 |
| `versions` | `src/version/`、`src/deletion/`、`src/regression/` | 版本发布、稀疏存储、来源、回收和删除 |
| `shared` | `src/shared/`、无业务副作用的公共类型 | 稳定 ID、错误、结果和跨进程基础类型 |

`src/db/`、`src/storage/`、`src/observability/` 和 `src/config.ts` 不直接复制到每个领域，而是进入 `packages/infrastructure`，由领域端口隔离具体实现。

### 3.5 测试、脚本和基础设施

```text
tests/
  unit/                      # 纯函数、协议和小范围模块测试
  integration/               # API、PostgreSQL、MinIO、Worker 协作
  e2e/                       # 浏览器和真实前端入口
  support/                   # 夹具、账号、合成数据和测试容器
scripts/
  checks/                    # 安全、文档、命名和仓库检查
  migrations/                # 仅用于开发或受控迁移的脚本
  maintenance/               # 基准、诊断和一次性维护
infra/
  docker/
    Dockerfile
    Dockerfile.e2e
    compose.yaml
```

根目录可以保留一份薄的 `compose.yaml` 作为开发入口，但规范实现放在 `infra/docker/`，并通过文档明确其相对路径。数据库迁移仍属于应用发布的一部分，不放入一次性脚本目录。

## 4. 迁移顺序

### 阶段 0：建立边界清单

创建独立架构清理 Ticket，记录基线 SHA、运行命令、所有 `src/web` 引用、所有前端构建入口、Docker/Compose 路径和测试依赖。为 CI 增加两条守护规则：生产构建不得从 `src/web` 解析模块，公开运行时不得引用历史 Vite 配置。

验收要求：清单可由 `rg` 和构建脚本复现，未修改业务行为，现有 CI 保持通过。

### 阶段 1：退出历史前端

1. 检查 `tests/unit/navigation.test.ts`、`tests/unit/web-api.test.ts` 以及其他仍引用 `src/web` 的用例。
2. 将仍有价值的 API 类型、导航辅助或测试工具迁移到 `tests/support/`、`src/shared/` 或正式前端服务层。
3. 删除只服务 `src/web` 的测试和配置引用。
4. 删除 `src/web/` 和根目录 `vite.config.ts`。
5. 将 TypeScript、ESLint、Prettier、Docker 和 CI 的入口收敛到正式前端。

验收要求：`rg "src/web|root: \"src/web\""` 在生产代码、配置和测试中无结果，前端类型检查、正式构建、后端类型检查和相关单元测试通过。历史文档可以保留迁移记录，但不能作为构建入口。

### 阶段 2：`frontend-v3` 改为 `apps/web`

在阶段 1 稳定后，使用单独 PR 将 `frontend-v3/` 改名为 `apps/web/`。同步更新前端 package、Vite 输出路径、Dockerfile、Compose、CI、README、贡献指南、架构文档、测试计划和源码引用。历史 PRD、冻结原型和迁移记录保留 `frontend-v3` 作为历史名称。

验收要求：从根目录执行的安装、类型检查、正式构建、前端单测、浏览器测试和 Docker 构建均使用 `apps/web`。运行中的 Web 仍从 `dist/web` 提供静态文件，避免把路径改名误当成运行时行为变更。

### 阶段 3：拆分 API 组装层

先将 `src/server/main.ts` 和 `src/server/app.ts` 移入 `apps/api/src/`，再按以下顺序抽取：

1. 健康检查、指标、静态文件和错误处理插件。
2. 统一请求上下文、身份解析、Origin/CSRF 和项目授权钩子。
3. 现有 `src/server/modules/*` 的路由注册文件。
4. 仍内联在 `app.ts` 的业务逻辑，按领域逐个下沉到 `packages/domain`。

每次只迁移一个路由族，保留 URL、请求校验、响应字段、错误码、权限检查、幂等和事务边界。`app.ts` 最终只完成依赖组装和 `register...` 调用。

验收要求：API 集成测试的行为快照不变，health/ready、静态文件、下载、CSRF、跨项目拒绝和关键失败路径均通过。不得以“路由已移动”替代领域逻辑验证。

### 阶段 4：拆分 Worker

从 `src/worker/main.ts` 先抽出 `claim`、`lease`、`retry` 和 `settlement`，再按任务类型迁移处理器。每次迁移保留相同的 job kind、状态转换、租约版本、取消语义、幂等键和迟到 Worker 防护。

验收要求：至少覆盖正常领取、领取后中断再接管、取消与接管竞态、重试上限、任务产物唯一性和迟到写入拒绝。Web 与 Worker 仍使用同一应用配置和数据库/对象存储边界。

### 阶段 5：引入 packages 与 workspace

只有阶段 1–4 稳定后才引入 npm workspace。建议工作区声明为 `apps/web`、`apps/api`、`apps/worker` 和 `packages/*`。先迁移无副作用的 `shared`、配置类型和基础设施端口，再逐个迁移领域包。

依赖方向固定为：

```text
apps/web      -> packages/contracts, packages/shared
apps/api      -> packages/domain, packages/contracts, packages/infrastructure, packages/shared
apps/worker   -> packages/domain, packages/infrastructure, packages/shared
packages/domain -> packages/contracts, packages/shared
packages/infrastructure -> packages/contracts, packages/shared
```

领域包不得反向导入 `apps/*`。基础设施可以实现领域定义的端口，但领域不能直接依赖 PostgreSQL、MinIO、Fastify 或浏览器 API。

验收要求：根目录只保留一个依赖安装和锁文件策略，CI 在干净环境执行 workspace 安装、类型检查、测试和 Docker 构建。若 workspace 迁移造成依赖版本漂移，先恢复稳定的安装策略，再单独处理版本收敛。

首批迁移以 `apps/web` 当前的跨端调用为范围。浏览器通过 `@langset/contracts` 和 `@langset/shared` 导入，服务端使用同一份源码并编译到 `dist/server`。涉及数据库事务、对象存储和后台作业的领域模块按各自调用方迁移。

### 阶段 6：清理与文档收口

删除空目录、重复配置和仅供迁移使用的脚本，补充 `docs/architecture/` 下的运行时目录图和依赖方向说明。更新 README、贡献指南、Docker 文档、测试计划、架构 ADR 索引和 CI 检查。历史文档中的旧路径只在确属历史证据时保留，并标注其只读性质。

## 5. 分支、提交与回滚

- 以可单独验证和回滚的提交交付各阶段。需要分 PR 审阅时，以前一阶段的提交为依赖。业务变更另行安排。
- 目录改名使用 Git 可识别的 rename，保持历史可追溯；不要通过复制后删除制造两套长期代码。
- 每个 PR 至少包含入口变更、引用清单、验证命令和回滚方式。
- 阶段 1–2 的回滚是恢复旧路径和构建入口；阶段 3–5 的回滚以 PR 为边界，不能直接恢复已运行的新数据库迁移。
- 迁移前核对受影响文件是否有用户修改，并保留工作区中已有的审查文档。

## 6. 统一验收清单

每个迁移 PR 按实际影响选择检查，最终收口至少完成以下项目：

| 类别 | 检查 |
| --- | --- |
| 引用 | `rg` 检查旧路径、旧 Vite root、失效脚本和错误相对路径 |
| 文档 | `npm run docs:check`，检查 Markdown 链接、表格、代码围栏和路径 |
| 静态 | 根目录类型检查、前端类型检查、ESLint、格式检查 |
| 构建 | 正式前端构建、后端编译、Docker build |
| API | health/ready、认证、项目授权、CSRF、下载和关键失败路径 |
| Worker | 领取、租约、重试、取消、恢复、幂等和迟到写入 |
| 浏览器 | 登录、项目工作区、数据集、测试集、处理、评测和设置的受影响路径 |
| 发布 | 固定 `GIT_SHA`，核对 Web 与 Worker 运行的代码身份和静态前端来源 |

目录优化完成的判定是：每个可部署进程只有一个正式入口，历史前端不再被构建或测试依赖，API 与 Worker 的组合层不承载领域规则，测试夹具具有明确归属，依赖方向可由 CI 检查，且所有产品和数据行为保持既有合同。

## 7. 后续优化边界

目录迁移完成后，再针对大文件进行领域级拆分。优先级建议如下：

1. `src/server/app.ts` 对应的 API 组装和路由边界。
2. `src/worker/main.ts` 的调度与任务处理边界。
3. `frontend-v3` 中助手和处理工作区的大组件。
4. 评测运行与报告模块的生命周期、导出和评分边界。

这些拆分必须以实际重复、责任冲突或测试困难为依据。不能仅为达到某个文件行数而引入空壳目录、无调用方的抽象或重复适配层。
