# Langfuse TypeScript SDK 接缝与版本合同

本模块是评测集成的客户端接缝及契约验证基础，不是已开放的评测页面、Webhook 服务或持久任务运行器。正式运行仍需业务受理、权限、固定版本、逐项回执和恢复实现。

## 版本与复用

使用官方 `@langfuse/client`、`@langfuse/core`、`@langfuse/tracing`、`@langfuse/otel` 5.14.0。OTel API 1.9.0、core/trace provider 2.9.0、HTTP exporter 及 exporter base 0.220.0 组成锁定组合。显式固定 OTel peers，避免宽松的 `<1.0.0` 范围意外引入新主版本 SDK。

官方矩阵支持 Langfuse server v3 >=3.63.0 使用 JS SDK v5；SDK v6 不适用于该服务端系列。兼容矩阵不是某个实例已通过实验写入和评分的证据，实例级验证必须独立记录。[官方版本矩阵](https://langfuse.com/self-hosting/upgrade/versioning)、[固定 SDK 发布](https://github.com/langfuse/langfuse-js/releases/tag/v5.14.0)。

## 项目连接设置

全局管理员可在项目成员页授予或收回「管理 Langfuse」。此权限与「编辑」「查看」独立，随项目成员关系失效。获授权成员仅能管理所属项目的 Langfuse 连接，接口根据项目和连接类型限制读写范围。启用另一条连接会在同一事务里停用旧连接并保存历史修订。被测应用和外部数据集绑定由全局管理员配置。项目成员的可选项接口返回脱敏摘要。

部署使用已有的 `MODEL_ENCRYPTION_KEY` 保存 AES-GCM 加密凭据。被测应用及部署明确批准的 Langfuse 地址使用 `EVALUATION_ALLOWED_ENDPOINTS` 中的完整基础地址，包含协议、主机、端口和所需的基础路径。公开 HTTPS Langfuse 可直接配置。对未列入部署配置的地址，每次出站连接都校验 DNS 返回的地址并使用通过校验的结果建立 TLS 连接。地址不含凭据、查询参数或片段。服务端拒绝重定向、已知管理端口和元数据地址。

Dify 检查读取应用信息并比对名称和类型。Langfuse 检查通过项目公私钥核对项目身份和数据集读取权限。两项均为只读检查。会话式 HTTP 的身份由管理员核对，在设置页单独标示。连接检查结果关联到当次配置修订。

新建被测应用表单只显示 Dify 协议。已有会话式 HTTP 配置仍可编辑和用于评测，其协议、凭据及历史运行保持原样；此调整仅收起新建入口，没有删除后端协议支持。

## 调用与隔离

`createEvaluationSdkRuntime(connections)` 为评测进程创建一个 OTel provider，客户端各自显式带连接凭据。`withConnection(id, callback)` 使用官方 `propagateAttributes` 和 processor 的 `shouldExportSpan`，将当前连接的根及子 observation 路由到对应项目；每次从 ROOT_CONTEXT 开始，避免继承其他请求的父 trace。档案按构造时复制，不跟随外部可变对象。

已有 tracer provider 时初始化明确拒绝，不覆盖应用的仪表化。一个进程只拥有一个活动 runtime，所有需要交错运行的连接一次提供；配置变更后的生命周期接线留给评测 Worker。关闭先等待已开始的回调及 Score 队列、flush OTel，再注销自己拥有的 provider/context；已有 context manager 保留。调用者应在 `withConnection` 外关闭 runtime。

flush/关闭默认最多等待30秒，`lifecycleTimeoutMs` 可在120秒以内显式调整。flush超时只报告尚未排空，不隐式停止业务；close一经调用就拒绝新工作，即使关闭等待超时也不重新开放。旧provider在实际排空前仍保持占用，防止残留任务被路由到新连接；取消任意业务回调仍由Worker承担。排空后可再次观察关闭结果，不自动重新执行任务或重置运行额度。

调用者直接使用官方 `client.experiment.run(...)` 或 hosted dataset 的 `dataset.runExperiment(...)`。没有第二个自研实验循环或顶层 `langfuse.runExperiment()`。凭据必须显式提供；该接缝不代替设置层的端点允许策略、权限或加密存储。

SDK 的错误日志可能包含 evaluator 输入、参考答案及原始 HTTP 错误，因此 runtime 将 **Langfuse SDK 日志**设为 NONE；不改变应用的一般日志。业务层必须以脱敏的执行/回写回执报告错误，不能因 SDK 没有输出错误就当成功。不得在用户可控代码中传递或打印 SDK 凭据。

## 数据与读取合同

| 内容           | SDK/OTel 合同                                                                      |
| -------------- | ---------------------------------------------------------------------------------- |
| 原始条目身份   | hosted dataset item 的 id/datasetId；关联请求附 traceId/observationId              |
| 输入与实际输出 | 根 observation 的 input/output，最后实际输出不是 expectedOutput                    |
| 参考输出       | dataset item.expectedOutput，根 span 的 `langfuse.experiment.item.expected_output` |
| 题目元数据     | item.metadata，以及根 observation metadata 和实验传播属性                          |
| 运行上下文     | experiment metadata 与相应根 observation metadata，单独于应用输入                  |
| 分数及理由     | Score 的 value/comment，关联到实际 trace/observation；不是 Trace 评论              |
| v3 观测读取    | `client.api.legacy.observationsV1`，不能用默认 v2 observation API 替代             |
| v3 分数读取    | `client.api.scores.getMany`；不要猜测 legacy alias 的方法名                        |

v5 hosted dataset helper 读取 `/api/public/v2/datasets` 和分页 dataset items；这个 v2 **dataset** API 与不受旧实例支持的 v2 **observations/metrics** API 不同。具体实例的 root、实验字段及评估器变量还须用独立合成实验核对，不能仅由受控 HTTP 服务的绿色断言推导。

## LangSet 答案映射

对 LangSet 新同步的评测数据，使用 `langset-answer-object-v1` 映射。期望输出放入 `expectedOutput.answer`，实际输出放入根观测的 `output.answer`。v3.162.0 会解析顶层 JSON 文本，对象内的 `"4"`、`"004"` 和空字符串仍是文本。数字、布尔值及显式空值保留原类型。省略期望输出与对象内的 `null` 是不同状态。

同步、运行和结果读取复用 [答案映射模块](../../packages/application/src/evaluation/langfuse-answer.ts)，按已保存的映射版本取值。格式不符需要报告映射错误。历史运行和外部绑定数据集按其原映射读取。发送给应用的输入独立于评测输出的包装。

确定性评分从实际输出和期望输出分别读取 `answer`。配置 Langfuse 托管评分时，需在各自数据来源核对 `$.answer` 的实际变量渲染，再启用该映射的规则。具体字段和检查边界见[数据与读取合同](#数据与读取合同)。

## 必须由业务层承担的限制

- item 关联失败时 SDK 仍可能执行 task；task 抛错后结果项会被过滤。
- evaluator 失败不会使整个实验 reject；Score 上报逐项失败后 `score.flush()` 也可能 resolve。
- 返回实验 URL、itemResults 或成功的 flush 都不等于远端回执完整。
- 重用 runName 不会跳过已完成 task；v3 的 run item 关联也不提供外部调用 exactly-once。
- 中断后不得盲目重新调用同名 Runner。先保留和核对实际输出、发送及关联事实；已有答案只修报告，不重新调用被测应用。

这些边界来自[固定版本 Runner 源码](https://github.com/langfuse/langfuse-js/blob/61ed57d1a341d9f01fc04c0d5122266977fb4b04/packages/client/src/experiment/ExperimentManager.ts)与[Score 队列实现](https://github.com/langfuse/langfuse-js/blob/61ed57d1a341d9f01fc04c0d5122266977fb4b04/packages/client/src/score/index.ts)。

## 可重复的受控验证

运行 `npm run test:evaluation-sdk`。测试使用真正安装的官方客户端、tracing、processor 和 HTTP exporter；外部边界由合成 LF/应用 HTTP 服务接收，覆盖根和子 observation、原 item/Score 身份、多连接交错、任务/关联/评分/上报失败、关闭与配置冻结。不需要数据库、真实 API key、真实应用或模型。

官方 v3.162 远程触发样本为[固定源码 fixture](../../tests/fixtures/evaluation/langfuse-v3-remote-trigger.json)：20秒投递时限，payload 为 JSON 字符串，不发送新版签名头。该样本不代表已实现/启用接收端或可省略认证。

实际实例写入默认使用可隔离的合成 dataset/run。若不能隔离，需要有本次活动适用的明确评分授权，或者保留只读检查和受控回归的验证范围。既有评分规则与凭据按原用途保留。保留私有活动的首次失败和已用预算；不得自动重置或整批重跑。
