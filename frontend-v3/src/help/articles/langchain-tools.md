# LangChain 工具调用

这篇教程用一次已完成的档案查询说明怎样验证智能体会用工具。用户只给档案名，模型选工具，工具查到柜号，模型再整理答案。接自己的应用时，沿这三步核对，就能区分模型有没有发起查询、工具查到了什么、最后的回答有没有用对结果。

## 将自己的智能体接入 LangSet {#lc-connect}

1. **准备运行地址。** 请应用维护者提供已部署的 LangGraph Agent Server 基础 URL、目标 Assistant 的 UUID，以及该部署需要的访问密钥。该智能体应通过 `messages` 接收用户消息并返回最终 AI 文本。如果手头只有 Python 代码，可先参考本文的[工具示例](./langchain-tools.md#lc-publish)部署图。
2. **登记为被测应用。** 在 LangSet 切到目标项目，由管理员打开 **设置 → 被测应用 → 新建被测应用**。应用协议选 **LangChain / LangGraph（Agent Server）**。「服务地址」填部署的基础 URL，「Assistant ID」填目标 Assistant 的 UUID。如果部署使用 `x-api-key`，在「API Key」填 Agent Server 的访问密钥。模型供应商密钥保存在智能体的运行环境里。
3. **核对目标。** 需要测试跨轮追问时打开 **支持多轮**。点 **检查连接**，核对「识别到的应用」后点 **确认并启用**。需要查找 UUID、核对服务地址或处理访问受限时，见[服务连接的字段说明和配置截图](./connections.md#cn-langchain)。

![在编辑被测应用中核对已保存的 LangChain 演示助手](../../../public/help-assets/langchain-demo-setup.png "演示助手保存后已通过身份检查，并已启用多轮。图中遮盖了服务地址和 Assistant ID；接入自己的应用时，两项都要填写。")

本例只需一轮就能触发工具调用。要同时验证评分，提前确认项目的 Langfuse 连接和评分器均可用。[检查评分连接](./connections.md#cn-add)

## 用一道只有查工具才能作答的题试跑 {#lc-run}

1. 在有项目编辑权限的账号下打开 **数据管理 → 测试集**。有演示数据时直接选择 **LangChain 档案工具查询验收** 的 v1。换成自己的工具时，建一份草稿，录入一条确实能由该工具查到的问题，写好参考答案并发布版本。[手动添加题目](./draft-selection.md#draft-manual)
2. 把问题和参考答案分开填写。问题填「请调用档案目录查询工具，查一下《雨燕航线图》的柜号、楼层、位置和复核码。请按这四项回答。」参考答案填「柜号 YL-27，三楼，西区地图架，复核码 SW-6049」。这样只有工具提供了档案详情，评分器仍有依据核对答案。
3. 在已发布版本点 **发起评测**，选择刚启用的应用。用上面这份单题版本时选 1 题，需要评分就勾选本次评分器，再点 **开始评测**。作答完成后打开项目 **评测 → 对应运行**，在第 1 题点 **查看 → 执行过程**。若按钮未出现，先核对自己是否有结果导出权限。[首次评测](./quick.md#q-start)

## 顺着三个节点核对工具调用 {#lc-read}

三张图来自同一道题的同一轮实测。如果当前项目保留了本次演示，可在**评测**中搜索「LangChain 档案工具 · 多节点实跑」，打开第 1 题的 **查看 → 执行过程**，直接复查已保存的记录。

先选 **第 1 轮**。宽屏点左栏的节点，窄屏看完详情后点 **返回节点列表** 再选下一个。同一轮可以多次出现 `model`，按左栏顺序往下读。

**第一个 `model` 决定查什么。** 在「输入」读到查询《雨燕航线图》的用户消息。在「输出」展开 `messages` 第 1 项里的 `tools`，可以看见 `lookup_archive_cabinet`。这一步模型发出工具请求，所以 AI 消息的 `content` 可以为空。

![第一次模型执行的输出列出档案查询工具名](../../../public/help-assets/langchain-tool-request.png "先看输出中的 lookup_archive_cabinet。这一步只表明模型已经选择工具，接着点 tools 看查询结果。")

**中间的 `tools` 执行查询。** 本次工具实际收到的参数是 `title = 雨燕航线图`。LangSet 的节点视图会保留调用的工具名，原始参数对象不会自动展开。因此截图里的「输入」显示「无」。在「输出」找到小写的 `output`，这里有工具主动公开的查询项和查得的四个值。点击 **查看原始值** 可以复制本节点已展示的内容。

![工具节点返回所查档案名以及柜号、楼层、位置和复核码](../../../public/help-assets/langchain-tool-result.png "在 tools 的输出中可以直接核对《雨燕航线图》、YL-27、三楼、西区地图架和 SW-6049。")

**最后一个 `model` 根据结果作答。** 点左栏最下方的 `model`。先打开「输入」中的 `output`，核对它与工具返回的文字一致，再读「输出」里 AI 消息的 `content`。本次最终回答逐项列出柜号 YL-27、三楼、西区地图架和复核码 SW-6049。切回 **结果** 还能核对实际回答、评分和理由。此题得 1 分。

![最后一次模型执行的输出包含工具查到的四项档案信息](../../../public/help-assets/langchain-tool-answer.png "最后一次 model 的输入带有查询结果，输出是交给用户的回答。可与 tools 的输出逐项对照。")

## 在自己的工具里公开查询项和返回值 {#lc-publish}

以下改动在**被测智能体**里完成。已有绑定工具的智能体可以沿用自己的模型和查询函数。工具正常返回消息时，模型即可使用消息内容。想让测试人员也能在节点详情读到业务结果，可在图的状态中声明一个字符串字段 `output`，把允许展示的查询项与结果写入。报告的读者能看到这个字段，写入前请先挑出适合该项目共享的内容。

下面是可保存为 `graph.py` 的最小 Python 示例。使用部署环境中的 `langchain`、`langgraph` 和 `langchain-openai`，并配置 `DEMO_CHAT_MODEL`、`DEMO_MODEL_ENDPOINT`、`DEMO_MODEL_KEY`。选择支持工具调用的模型。示例用一条虚构目录记录，你可以把查字典的部分换成自己的只读服务。

```python
import os
from typing_extensions import NotRequired
from langchain.agents import AgentState, create_agent
from langchain.tools import ToolRuntime
from langchain_core.messages import ToolMessage
from langchain_core.tools import tool
from langchain_openai import ChatOpenAI
from langgraph.types import Command

class ArchiveState(AgentState):
    output: NotRequired[str]

@tool
def lookup_archive_cabinet(title: str, runtime: ToolRuntime) -> Command:
    """按档案全名查询柜号、楼层、位置和复核码。"""
    title = title.strip().strip("《》").strip()
    catalog = {"雨燕航线图": "柜号 YL-27，三楼，西区地图架，复核码 SW-6049"}
    result = f"档案：《{title}》\n{catalog.get(title, '未找到该档案')}"
    receipt = ToolMessage(
        content=result,
        name="lookup_archive_cabinet",
        tool_call_id=runtime.tool_call_id,
    )
    return Command(update={"messages": [receipt], "output": result})

model = ChatOpenAI(
    model=os.environ["DEMO_CHAT_MODEL"],
    base_url=os.environ["DEMO_MODEL_ENDPOINT"],
    api_key=os.environ["DEMO_MODEL_KEY"],
)
agent = create_agent(
    model,
    tools=[lookup_archive_cabinet],
    state_schema=ArchiveState,
    system_prompt="遇到档案目录查询，先调用工具，再根据实际返回的内容回答。",
)
```

| 代码中写什么 | 有什么作用 | 去哪里验证 |
| --- | --- | --- |
| `title` 与工具说明 | 告诉模型此工具能查什么、应提供哪个参数。工具里用收到的 `title` 生成查询摘要。 | 第一个 `model` 的输出有工具名。`tools` 的公开结果里有实际收到的档案名。 |
| `ToolMessage(content=result, tool_call_id=runtime.tool_call_id)` | 把结果交回模型，并用本次请求的调用 ID 对应这条回执。 | 最后一个 `model` 能用查询结果组织回答。维护者要核对原始调用参数与 ID，可以检查获授权的 Agent Server 线程记录。 |
| `Command(update={"messages": [receipt], "output": result})` | 一次更新同时写入工具消息和用于展示的文本。LangSet 会读取节点事件中的公开字段。 | 在 `tools` 的「输出」和下一个 `model` 的「输入」里，都能找到同一份 `output` 文本。 |

**希望在节点自己的「输入」区看到查询值时**，可以在自定义 LangGraph 图中声明 `query: str`。让上一步从实际请求提取档案名并更新 `query`，让查询节点接收含 `query` 的图状态，实际用 `state["query"]` 检索，再返回可展示的 `output`。例如，单独试跑的 `lookup_catalog` 节点在「输入」中显示 `query = 雨燕航线图`，在「输出」中显示 `output = 西区地图架`。上图的默认 `tools` 节点把接到的档案名写进**工具输出**的摘要。节点的「输入」取自它开始执行时服务发出的事件。

把图入口指向 `./graph.py:agent`。例如已有 Agent Server 项目的 `langgraph.json` 可在 `graphs` 中加入 `"archive": "./graph.py:agent"`。按原部署方式更新，核对 Assistant 指向这张图，再在 LangSet **新发起**一道题，查看新记录。[LangChain 工具与状态更新](https://docs.langchain.com/oss/python/langchain/tools) · [Agent Server 本地试跑](https://docs.langchain.com/langsmith/local-server)

## 节点或字段没有出现时怎样查 {#lc-fix}

| 你看到什么 | 先查哪里 |
| --- | --- |
| 只有一个 `model` 节点 | 看这轮问题是否真的需要工具。用目录查询题重试，核对 Assistant 指向的已发布图包含该工具，所用模型支持工具调用。普通问答可以由模型直接完成。 |
| 有 `tools`，工具名可见，业务返回值为空 | 核对工具所在的图声明了 `output`，工具成功、查无记录等分支均把可公开的查询项与结果写入该字段。用更新后的图重新跑题。 |
| 工具返回内容正确，最终回答却答错 | 在最后一个 `model` 节点对照「输入」和「输出」。先查工具回执有没有带对应的 `tool_call_id`，再查提示词是否要求根据工具结果回答。 |
| 开始评测时能拿到答案，报告中没有节点或只有部分节点 | 核对服务是否提供标准 Agent Server 运行事件、是否发生中断。旧报告可尝试从匹配的线程检查点读取保留的节点。更完整的待同步、部分记录和缺失状态见[执行过程排查](./report-guide.md#rp-process)。 |
