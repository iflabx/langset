# LangSet 当前仓库结构

`apps/` 按运行入口划分，`packages/` 按依赖方向划分。根 `package-lock.json` 锁定全部工作区。开发、CI 和镜像构建使用同一份锁文件。

| 路径 | 职责 |
| --- | --- |
| `apps/web/` | React 页面、路由、静态资源和前端测试。 |
| `apps/api/` | Fastify 启动、HTTP 插件、请求权限边界和路由。 |
| `apps/worker/` | 任务领取、租约、重试、结算和处理器。 |
| `packages/application/` | 账号、助手、处理、评测、草稿、发布等用例，包含事务和数据库迁移。 |
| `packages/domain/` | 解析、字段映射、配方、容量、数据格式和产物规则。 |
| `packages/infrastructure/` | 运行配置、PostgreSQL 连接与批写、MinIO 适配、健康检查和指标。 |
| `packages/contracts/`、`packages/shared/` | 跨端协议及浏览器可用的工具。 |
| `scripts/checks/`、`scripts/maintenance/`、`scripts/migrations/` | 仓库检查、诊断维护和受控迁移辅助脚本。 |
| `tests/fixtures/`、`tests/support/` | 合成数据与 Golden 文件、可复用的测试辅助代码。 |
| `infra/docker/` | Dockerfile、浏览器测试镜像和 Compose 配置。根目录的同名符号链接保留现有命令。 |

```text
web  --HTTP--> api
web  --------> contracts, shared
api / worker -> application, infrastructure, domain, contracts, shared
application --> infrastructure, domain, contracts, shared
infrastructure -> domain, contracts, shared
infrastructure -> PostgreSQL, MinIO
domain -------> contracts, shared
contracts ----> shared
```

正式 API 保留退役路径的 404 响应以及旧助手入口经认证的 410 响应。旧路由的实现可从迁移前提交查阅。

领域模块在包内表达规则。事务协调和鉴权调用留在 `application` 或入口层。基础设施适配复用 `domain` 的容量和规范编码。CI 检查包的依赖方向以及前端从共享包导入的边界。

从仓库根目录执行 `npm ci`。`npm run build` 生成 `dist/web` 以及 `dist/server`，后者保存编译后的 API、Worker 和服务端包。`npm run start:web`、`npm run start:worker`、`npm run db:migrate` 继续作为容器入口。需要显式指定 Compose 文件时，通过 `docker compose --project-directory . -f infra/docker/compose.yaml` 固定仓库根目录。 [启动与配置](../getting-started.md) · [测试与 CI](../testing.md) · [目录迁移方案](langset-directory-structure-plan.md)
