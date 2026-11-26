# LangChain 智能体接入调研与实现方案

2026 年 11 月 26 日。接入对象是已经发布为 LangSmith Agent Server 服务的 LangChain 或 LangGraph 对话智能体。LangChain 的 `create_agent` 以消息状态运行，Agent Server 为部署实例提供独立的 HTTP 地址。自定义 FastAPI、LangServe 的 Runnable 路由和仅能在本地调用的 Python 对象有各自的调用约定。本次选定 Agent Server 的公开协议。[LangChain Agents](https://docs.langchain.com/oss/python/langchain/agents) · [应用部署](https://docs.langchain.com/langsmith/deployment-quickstart)

## 接入设计

| 环节 | LangSet 的选择 | 协议依据 |
| --- | --- | --- |
| 识别应用 | 管理员提供部署 API 根地址、Assistant ID（UUID），以及部署要求的 API Key。读取指定 Assistant 并核对身份。运行可以使用图名或 UUID；选择 UUID 能在启动前核对具体配置。 | [管理 Assistants](https://docs.langchain.com/langsmith/configuration-cloud) · [Get Assistant](https://docs.langchain.com/langsmith/agent-server-api/assistants/get-assistant) |
| 区分题目 | 每道题生成独立 thread UUID，以 `POST /threads` 创建线程并核对回执。追问沿用同一线程。 | [Create Thread](https://docs.langchain.com/langsmith/agent-server-api/threads/create-thread) · [使用线程](https://docs.langchain.com/langsmith/use-threads) |
| 执行一轮 | 在同一个 `runs/stream` 请求中读取根图的最终状态、图和子图的任务事件。用本轮用户消息 ID 核对最终回答，用任务 ID 和子图命名空间关联节点。服务明确以 HTTP 405 拒绝流式操作时，可通过 `runs/wait` 取得回答。 | [Agent Server 流式 API](https://docs.langchain.com/langsmith/streaming) · [等待运行结果](https://docs.langchain.com/langsmith/agent-server-api/thread-runs/create-run-wait-for-output) |
| 阅读既有运行 | 优先使用该轮已保存的节点。旧报告缺少事件时，读取对应线程的历史检查点，核对应用修订、线程、各轮问题和实际回答，只展示能对应到该轮的任务。缺失的耗时和嵌套过程留空。 | [LangGraph 持久化与检查点](https://docs.langchain.com/oss/python/langgraph/persistence) |
| 异常和人工审批 | 对于需要人工批准的中断，记录中断并停止该题。对于发出后超时、断线或返回内容无法归属本轮，记录结果未知。沿用 LangSet 的运行状态，保留实际收到的作答与缺分状态。 | [LangGraph Interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts) · [SDK 等待语义](https://reference.langchain.com/python/langgraph-sdk/_sync/runs/SyncRunsClient/wait) |

## 实施与验收

1. 在已有被测应用配置中增加协议。沿用管理员权限、密钥加密与按服务地址放行的出站检查。身份检查只读取 Assistant。使用 LangSmith API Key 的部署通过 `x-api-key` 鉴权，使用自定义鉴权的部署需提供兼容入口。[自定义身份认证](https://docs.langchain.com/langsmith/custom-auth)
2. 将所选 Assistant ID 与协议保存到配置修订。普通评测、同题对比和回归运行从冻结的配置取得目标。每轮产出的作答进入既有报告和评分流程。
3. 用相同字面的追问检验新旧消息的归属，用独立题目检验会话隔离。分别覆盖纯文本、文本块、工具中间消息、运行错误、中断和超时。
4. 使用官方开发服务器、LangChain `create_agent` 和一个可重复的本地模型，跑完一道两轮题以及一道独立题。单题检验首轮回答，多轮检验第二轮能读到第一轮，独立题检验会话隔离。托管部署的密钥和业务模型质量另由连接所属项目验证。[本地开发服务器](https://docs.langchain.com/langsmith/local-server)
