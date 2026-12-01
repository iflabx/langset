# 自托管升级与故障排查

[启动与配置](../getting-started.md) · [English quick start](../quickstart.en.md) · [版本变更](../../CHANGELOG.md)

## 升级已有实例

1. 记录当前运行的代码 SHA 或镜像 digest、Compose 项目名、配置文件、数据库和对象存储卷，选定目标 Tag 或提交。按目标版本核对[仓库结构](../architecture/repository-layout.md)和启动命令。更换目录或改用生产覆盖模板前，确认解析后的网络和卷仍指向预期资源。
2. 在维护窗口中暂停写入并等待执行中的任务结束，或记录仍需恢复的任务。备份同一时间点的 PostgreSQL、MinIO 对象、部署配置，以及加密模型和外部连接凭据的 `MODEL_ENCRYPTION_KEY`。备份保存在受控位置，并在隔离环境验证恢复。旧单人实例还需保留原账号和历史引用，按[账号升级手册](v2-account-upgrade.md)执行绑定。
3. 在隔离恢复环境演练目标版本。使用独立项目名、网络、卷和存储桶，恢复数据时保留原加密密钥。生产部署使用发布后的不可变 `LANGSET_IMAGE` digest，不在目标主机现场构建。先用 `docker compose config --quiet` 检查配置，再 `pull` 并启动目标镜像。Web 会先执行数据库迁移。正式切换时，带上正式实例原有的 `--env-file`、`-f` 和 `-p` 等参数重新检查配置，确认仍使用对应的凭据和数据卷，再启动已演练的镜像。
4. 检查 Compose 服务状态、Web、普通 Worker 和模型 Worker 的就绪响应、返回的 `git_sha`，以及原账号登录、已发布版本和原始文件读取。生产模板默认关闭 `/metrics`，若启用采集，确认它只从内部监控路径可达。先在隔离环境用小规模合成任务检查两类 Worker 和已配置的评测连接，再恢复日常使用。

### 回滚判断

只有在确认数据库和对象格式仍与旧版本兼容时，才能直接切回旧镜像。若迁移已改变兼容性，先暂停写入，再用升级前对应的 PostgreSQL、MinIO、部署配置和加密密钥恢复旧版本。若切换后已有新写入，先保留当前数据副本并核对恢复会丢失的变更。

## 故障排查

以下命令从仓库根目录运行，示例使用默认 Compose 文件和端口。已有实例使用其原有项目参数与覆盖文件。

```bash
docker compose -f compose.yaml ps
docker compose -f compose.yaml logs --tail=100 web worker
curl -sS -i http://127.0.0.1:3000/health/ready
docker compose -f compose.yaml exec -T worker node -e 'fetch("http://127.0.0.1:3001/health/ready").then(async response => { console.log(response.status, await response.text()); if (!response.ok) process.exitCode = 1; })'
```

Web 和 Worker 的 `/health/live` 检查进程响应，`/health/ready` 检查 PostgreSQL 和 MinIO，失败时返回 HTTP 503。Worker 健康端口默认是容器内的 `3001`。配置了模型 Worker 时，可用相同命令将服务名换成 `model-worker`。如果生产环境返回 `/metrics` 的 404，先核对 `METRICS_ENABLED`，不要因此修改健康检查。

| 现象                   | 核对顺序                                                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web 一直启动中或重启   | 先看迁移日志及数据库连接。迁移仍在运行时，按隔离演练的耗时设置 `WEB_HEALTH_START_PERIOD`。迁移已报错时，按第一条失败记录定位。                             |
| Web 或 Worker 返回 503 | 检查响应中的 `dependencies.postgresql` 和 `dependencies.minio`，再核对地址、账号、卷和存储桶。                                                             |
| 模型处理排队           | 检查是否有 `WORKER_TASK_GROUP=model` 的 Worker，核对共享加密密钥、模型端点访问和最近的任务记录。                                                           |
| 评测无运行结果或评分   | 核对普通 Worker 到被测应用及 Langfuse 的网络和权限，按运行记录确认问题发生在应用执行、追踪采集还是评分读取。 [评测使用说明](evaluation-langfuse-scores.md) |

如需公开求助，只附脱敏的第一处错误、代码版本、就绪状态和最小复现。 [支持入口](../../SUPPORT.md)
