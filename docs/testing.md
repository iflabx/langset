# 测试与 CI

[文档导航](README.md) · [贡献指南](../CONTRIBUTING.zh-CN.md) · [English contributing guide](../CONTRIBUTING.md)

在仓库根目录用 Node.js 24 执行一次 `npm ci`。按改动选择相关检查。修改文档时，核对差异、链接和示例，再执行 `npm run docs:check`。该命令通过 Git 文件清单发现文档，并读取工作区内容，新文件需进入清单才会被检查。公开提交前同时运行 `npm run security:check`。

## 单元与集成测试

| 范围              | 命令                                | 环境                                                                     |
| ----------------- | ----------------------------------- | ------------------------------------------------------------------------ |
| 服务端单测        | `npm test`                          | 无需运行 PostgreSQL 或 MinIO。                                           |
| 前端单测          | `npm --workspace @langset/web test` | 使用前端 workspace 的 Vitest 配置。                                      |
| 服务端集成测试    | `npm run test:integration`          | 使用独立、可重置的 PostgreSQL 和 MinIO。                                 |
| Langfuse SDK 合同 | `npm run test:evaluation-sdk`       | 证据要求及专用夹具见 [SDK 合同](architecture/langfuse-sdk-contract.md)。 |

集成测试进程需要可达的 `DATABASE_URL`、`MINIO_ENDPOINT`、`MINIO_PORT`、`MINIO_ACCESS_KEY`、`MINIO_SECRET_KEY` 和测试专用 `MINIO_BUCKET`。从宿主机运行时，使用宿主机可达的地址。集成测试会创建和修改数据，使用专用数据库和存储桶。单测默认值只用于让测试加载配置。 [测试配置](../tests/setup.ts) · [CI 服务启动配置](../.github/workflows/ci.yml)

将变量传给当前进程后，可先执行 `npm run db:migrate:dev`，再运行单组集成回归，例如：

```bash
npx --no-install vitest run tests/integration/v2-accounts.test.ts
```

## 浏览器测试

用 `npx playwright install chromium` 安装浏览器。从仓库根目录运行：

```bash
BASE_URL=http://127.0.0.1:3000 npm run test:e2e -- tests/e2e/login-form-state.spec.ts
npm --workspace @langset/web run test:e2e -- e2e/version-graph.spec.ts
```

- 根目录脚本连接已启动的实例。默认使用 `http://127.0.0.1:3000`，由 `BASE_URL` 覆盖。运行会读写业务数据的用例时，使用隔离实例和用例要求的测试身份。 [根 Playwright 配置](../playwright.config.ts)
- 前端 workspace 默认构建并启动 `http://127.0.0.1:4191` 上的 Vite 预览。可设 `PLAYWRIGHT_BASE_URL` 使用已有服务。示例中的版本图测试拦截 API 请求，服务端联调应选择使用真实 API 的用例。 [前端 Playwright 配置](../apps/web/playwright.config.ts)

## GitHub Actions

CI 在面向 `main` 的 Pull Request、推送到 `main` 或手动触发时运行。两个作业的实际命令和选集以工作流为准。 [CI 工作流](../.github/workflows/ci.yml)

| 作业                       | 覆盖                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Basic checks               | 锁文件安装、公开仓库和文档检查、前端及包边界、前后端类型和单元测试、应用构建与 Docker 镜像构建。                        |
| Critical integration tests | 在隔离的 PostgreSQL 和 MinIO 上运行账号、协作草稿、确认上传、回归集，以及选定的 Worker 恢复、评测 Webhook 和 CSV 测试。 |

浏览器套件、完整集成套件和实际外部模型或评分连接需按改动单独验证。提交验证记录时写明提交 SHA、实际执行的命令或用例和观察结果。

推送形如 `v0.3.1` 的稳定 Tag 后，`Container release` 工作流会从该 Tag 构建运行时镜像并发布到 GHCR，同时生成 provenance 和 SBOM。生产 Compose 使用该镜像的 digest，不使用 `latest` 作为部署输入。 [容器发布工作流](../.github/workflows/container-release.yml)
