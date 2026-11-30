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
| `scripts/`、`tests/` | 开发、维护和诊断入口，以及跨模块测试。 |
| `Dockerfile`、`compose.yaml` | 镜像构建和 Compose 的默认入口，可从仓库根目录直接运行。 |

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

领域模块在包内表达规则。事务协调和鉴权调用留在 `application` 或入口层。基础设施适配复用 `domain` 的容量和规范编码。CI 检查包的依赖方向以及前端从共享包导入的边界。

从仓库根目录执行 `npm ci`。`npm run build` 生成 `dist/web` 以及 `dist/server`，后者保存编译后的 API、Worker 和服务端包。`npm run start:web`、`npm run start:worker`、`npm run db:migrate` 继续作为容器入口。详细启动方式见[启动与配置](../getting-started.md)。目录迁移顺序见[原方案](langset-directory-structure-plan.md)。
