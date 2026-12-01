# 启动与配置

[项目介绍](../README.zh-CN.md) · [English quick start](quickstart.en.md) · [文档导航](README.md)

本文针对当前检出代码，示例命令使用 Bash。需要 Docker Engine、Docker Compose v2，以及首次构建时可访问容器镜像仓库和 npm。生产覆盖使用 Compose 的 `!reset` 合并标签，需要 Docker Compose v2.24 或更高版本。源码开发使用 Node.js 24 和 npm。

如尚未克隆仓库：

```bash
git clone https://github.com/iflabx/langset.git
cd langset
```

随后检出与所阅读文档一致的分支或 Tag，再按下面的步骤启动。

## 配置选择

容器配置位于 `infra/docker/`。仓库根目录的 `compose.yaml`、`Dockerfile` 和 `Dockerfile.e2e` 是指向该目录的符号链接。也可从仓库根目录使用 `docker compose --project-directory . -f infra/docker/compose.yaml` 和 `docker build -f infra/docker/Dockerfile .`。

默认 `compose.yaml` 不包含可登录的固定密码，测试身份默认关闭。缺少数据库或对象存储凭据时，Compose 在启动前报错；应用也不会回退到测试密码。它仍只有普通 Worker，模型处理需要下面的模型 Worker 配置。

先复制 `.env.example` 为本实例私有的 `.env`。分别用 `openssl rand -hex 32` 生成数据库密码和 MinIO 密钥，填写 `POSTGRES_PASSWORD`、`MINIO_SECRET_KEY`；将 `DATABASE_URL` 填为 `postgresql://<POSTGRES_USER>:<POSTGRES_PASSWORD>@postgres:5432/<POSTGRES_DB>`，使用同一组数据库配置。示例中的尖括号是占位符。随机十六进制密码可直接用于 URL；使用其他字符时须正确 URL 编码。`MINIO_ACCESS_KEY` 是对象存储账号名。

Linux 上执行 `chmod 600 .env`，本地覆盖文件 `compose.local.yaml` 也不提交 Git。已有实例沿用当前凭据和数据卷。修改环境变量不会自动更改 PostgreSQL 内部已有账号密码。首个管理员在浏览器中设置密码。

下面的命令用于新建的本地实例。基础 Compose 固定了网络与卷名，同一主机上的其他实例需在覆盖文件中使用独立资源。已有部署沿用自己的配置、项目名和数据卷。 [升级与故障排查](runbooks/upgrade-and-troubleshooting.md)

[生产配置模板](../compose.production.example.yaml)与基础文件叠加使用。生产覆盖要求经过验证的不可变 `LANGSET_IMAGE`、独立的 `COMPOSE_PROJECT_NAME`、部署凭据、`APP_ORIGIN` 和 `GIT_SHA`。它会启动普通 Worker 和模型 Worker，默认关闭公开 `/metrics`。运行模型处理或评测时，还需按下文配置加密密钥和相应的出站网络。

## 启动基础实例

只使用账号、原始数据和手动编辑时，可先启动基础服务：

```bash
export GIT_SHA=$(git rev-parse HEAD)
docker compose -f compose.yaml config --quiet
docker compose -f compose.yaml up -d --build
docker compose -f compose.yaml ps
curl -fsS http://127.0.0.1:3000/health/ready
```

Web 在提供服务前先执行数据库迁移。就绪后访问 [本地页面](http://127.0.0.1:3000)，按提示创建首个管理员，再使用邮箱和密码登录。默认只有回环地址可访问。

## 生产部署

生产环境从已发布并验证的镜像启动，不在部署主机现场构建。镜像应使用具体 tag 对应的 digest，例如 `ghcr.io/iflabx/langset@sha256:<digest>`；不要用 `latest`。将 `LANGSET_IMAGE` 和 `GIT_SHA` 写入部署专用 `.env`，保留 PostgreSQL、MinIO 数据卷和 `MODEL_ENCRYPTION_KEY`。

```bash
export COMPOSE_PROJECT_NAME=langset-production
export LANGSET_IMAGE=ghcr.io/iflabx/langset@sha256:<verified-digest>
export GIT_SHA=$(git rev-parse v0.3.0)
docker compose -f compose.yaml -f compose.production.example.yaml config --quiet
docker compose -f compose.yaml -f compose.production.example.yaml pull
docker compose -f compose.yaml -f compose.production.example.yaml up -d --wait
docker compose -f compose.yaml -f compose.production.example.yaml ps
curl -fsS http://127.0.0.1:3000/health/ready
```

生产模板默认把 Web 绑定到回环地址，公网访问应通过反向代理或负载均衡器终止 TLS，再转发到 `127.0.0.1:3000`。将 `APP_ORIGIN` 设置为实际 HTTPS 地址，并在代理层配置上传大小、长请求、SSE/WebSocket 转发和访问日志脱敏。不要直接把 PostgreSQL、MinIO、Worker 健康端口或 `/metrics` 暴露到公网。需要监控时，将 `METRICS_ENABLED=true` 和 `RUNTIME_METRICS_ENABLED=true` 仅用于受信任的内部采集路径，并在代理或网络层限制来源。

升级前先在隔离环境验证同一镜像和现有数据的恢复，正式切换和回滚步骤见[升级与故障排查](runbooks/upgrade-and-troubleshooting.md)。

## 启动本地账号与模型功能

先检出准备运行的 Tag 或分支，在仓库根目录操作。

1. 生成一次模型凭据加密密钥：

   ```bash
   openssl rand -base64 32
   ```

   将结果加入本实例自己的 `.env`，保留文件中已有配置：

   ```dotenv
   MODEL_ENCRYPTION_KEY=<上一步生成的完整 Base64 字符串>
   ```

   这是加密模型 API key 的部署密钥，不是模型服务的 API key。Web 与模型 Worker 必须使用同一密钥；重启时保留它，备份时连同部署配置妥善保管。

2. 在仓库根目录创建本地配置 `compose.local.yaml`。已有覆盖文件时，将需要的设置合入其中并保留原有实例配置：

   ```yaml
   services:
     web:
       environment: &account-environment
         SOLO_OWNER_MODE: "false"
         ALLOW_TEST_IDENTITY: "false"
         MODEL_ENCRYPTION_KEY: ${MODEL_ENCRYPTION_KEY:?set MODEL_ENCRYPTION_KEY}
     worker:
       environment:
         <<: *account-environment
         WORKER_TASK_GROUP: ordinary
     model-worker:
       extends:
         file: compose.yaml
         service: worker
       environment:
         <<: *account-environment
         WORKER_TASK_GROUP: model
       networks: [edge, internal]
   ```

   普通 Worker 保持内部网络；模型 Worker 增加可访问模型服务的网络。两者复用同一程序，分别领取普通任务和模型处理任务。缺少模型 Worker 时，处理任务可能一直等待，即使 Web 页面和数据库健康检查正常。

3. 启动并检查：

   ```bash
   export GIT_SHA=$(git rev-parse HEAD)
   docker compose -f compose.yaml -f compose.local.yaml config --quiet
   docker compose -f compose.yaml -f compose.local.yaml up -d --build
   docker compose -f compose.yaml -f compose.local.yaml ps
   curl -fsS http://127.0.0.1:3000/health/ready
   ```

   Web 启动时先执行数据库迁移。就绪探针默认提供 90 秒启动宽限，之后按原间隔和重试次数检查。两个 Worker 在 Web 就绪后自动启动。若存量数据的迁移需要更长时间，可在该实例的 `.env` 中按演练耗时设置 `WEB_HEALTH_START_PERIOD`，例如 `180s`。迁移命令退出失败时，检查 Web 容器日志定位错误。

   `/health/ready` 核对 Web、PostgreSQL 与 MinIO，返回的 `git_sha` 应对应启动时记录的代码提交。模型连通性和任务消费还需在设置及小规模处理流程中单独核对。

4. 管理员在设置中的模型连接页填写 OpenAI 兼容端点、API key、可选模型和当前模型，测试连接后保存。模型服务需能从 Web 和模型 Worker 所在网络访问；项目助手需要兼容的工具调用能力。API key 不写入前端配置或 README。

   `ASSISTANT_CONTEXT_WINDOW_TOKENS` 是服务端的上下文容量策略；如需配置，应给 Web 和模型 Worker 使用一致值，且不超过所选模型实际支持的窗口。不要以增大该值代替修复模型接口或任务错误。

停止容器并保留数据：

```bash
docker compose -f compose.yaml -f compose.local.yaml down
```

PostgreSQL 和 MinIO 数据保存在各自卷中。升级与备份应保留二者及加密密钥的对应关系。

## 第一次使用

- **已有记录**：上传 CSV、JSON 或 JSONL → 映射问题、期望输出和 Metadata → 选取记录到草稿 → 按需处理并审核 → 发布版本。
- **只有背景文档**：打开项目助手新会话，上传 PDF、Markdown 或 TXT，描述目标和数量，先核对方案，再执行生成。
- **普通提示示例**：“根据这份文档准备10条客服意图测试数据，先给方案。”需求变化时直接补充；不需要用户编写工具名或工具参数。
- **处理现有草稿**：从草稿进入数据处理，核对结果后保存回来源草稿；另存是明确选择的另一目标。
- **确认与恢复**：只规划不会自动生成。候选产生后先核对，再确认保存；停止、失败或额度不足时查看当前状态，并通过现有继续、重试或额度入口处理。普通“继续”不增加预算。

模型审核仅作为辅助。题目是否完整、期望输出是否正确，以及分类是否符合业务，仍需人工检查。

## 配置评测

1. 为 Web 和普通 Worker 配置同一 `MODEL_ENCRYPTION_KEY`。在 `EVALUATION_ALLOWED_ENDPOINTS` 中用逗号分隔批准的被测应用和需要部署批准的内网 Langfuse 基础地址。运行评测时，按部署的网络策略为普通 Worker 提供相应出站连接。
2. 管理员可在「设置 → 项目成员」为指定成员勾选「管理 Langfuse」。获授权成员在该项目的「Langfuse 连接」中填写地址和密钥，检查后保存。公开 HTTPS 地址可直接配置。管理员在「被测应用」中配置 Dify Chat / Chatflow。
3. 在项目「评测」或已发布版本页发起评测，也可在 Langfuse 连接设置中预览并绑定现有数据集。小批运行及结果核对见[评测使用说明](runbooks/evaluation-langfuse-scores.md)。

## 源码开发

在仓库根目录一次性安装所有工作区依赖：

```bash
npm ci
```

为本地进程配置可访问的 `DATABASE_URL`、`MINIO_ENDPOINT`、`MINIO_PORT`、`MINIO_ACCESS_KEY`、`MINIO_SECRET_KEY` 和 `MINIO_BUCKET`。Compose 内部服务名不能直接当作宿主机地址使用。Node/npm 的这些开发命令不会自动读取 Compose 的 `.env`，需显式传入环境变量。

```bash
npm run db:migrate:dev
npm run build
npm run dev
```

`npm run dev` 启动源码 Web 和普通 Worker；模型处理还需要另一终端在同一环境配置下运行：

```bash
WORKER_TASK_GROUP=model npm run dev:worker
```

Web 默认提供已构建的 `dist/web`。前端热更新与 API 代理见[正式前端说明](../apps/web/README.md)。开发验证见[测试与 CI](testing.md)。
