# 按需评分

想让一道题只运行「回答质量」这一个评分器？先在 LangSet 打开已发布的测试集版本，点**发起评测**，找到**本次评分**。

## 根据「本次评分」选择下一步 {#r-identify}

| 在 LangSet 看到什么 | 接下来怎么做 |
| --- | --- |
| **选择要运行的评分器** | 只勾选「回答质量」（或这次要用的评分器）。看到「本次只运行所选评分器」后，点**开始评测**。完成后可[用这一题核对执行次数](./rules.md#r-verify)。 |
| **Langfuse 自动评分** | Langfuse 的已有规则决定谁来评分。这里勾选的项目只用于核对报告收到了哪些分数。若必须只运行一个，请维护者[在 Langfuse 准备按需规则](./rules.md#r-prepare)。 |

> 如果你是从外部绑定数据集发起评测，「更多设置 → 获取已有评分（Langfuse）」用来读取现有分数。要指定运行哪个评分器，请改从 LangSet 的本地已发布版本发起。

若提示「原选评分器暂时不可用」，LangSet 会拦住提交。点**刷新列表**后重新选择。如果接受由已有规则评分，可以点**改用自动评分**。

## 首次配置时，先检查两个连接 {#r-connect}

| 谁来操作 | 到哪里取值 | 在 LangSet 做什么 |
| --- | --- | --- |
| 能管理 Dify 应用的人和 LangSet 管理员 | 在 Dify 的目标应用取得服务地址和应用 API Key | 打开**设置 → 被测应用**，选择对应协议，填写后点**检查连接**，核对识别出的应用名称。 |
| 有「管理 Langfuse」权限的成员 | 在目标 Langfuse 项目取得服务地址、公钥和密钥 | 打开对应 LangSet 项目的**设置 → Langfuse 连接**，填写并检查连接，核对识别出的项目。 |

如果还需要给数据处理配置模型，见[服务连接中的模型设置](./connections.md#model-service)。

## 生成规则要用的两个值 {#rule-values}

1. **在 LangSet** 打开这次要发起评测的项目，从浏览器地址复制 `/projects/` 后的项目 ID，填入下方「LangSet 项目 ID」。
2. **在 Langfuse** 的评估器目录核对目标评分器。把它的稳定 ID 填入「Langfuse 评分器 ID」。通过公开 API 查询时，从 `GET /api/public/v2/evaluators` 中读取对应评分器的 `id`。规则 ID 和模板版本 ID 用于标识其他对象。
3. 点**生成填写值**。计算在当前页面完成。保留结果，下一节填规则时会用到 **Environment**（本项目专用环境值）和 **Metadata 标记**（该评分器的完整标记）。

## 在 Langfuse 为一个评分器建立规则 {#r-prepare}

以下步骤对应 Langfuse v4.83.0。维护者先核对[项目连接](./rules.md#r-connect)，再[生成规则填写值](./rules.md#rule-values)。如果还没有目标评分器，先[创建并测试一个评分器](./rules.md#judge-create)。

1. 在目标 Langfuse 项目打开 **Evaluators → Rules → New rule**。查看已有规则时，从对应行的 **Actions → Edit** 进入。
2. 在 **Filter observations** 添加下表三项。只有同时满足三项的作答才会匹配这条规则。
3. 在 **Sampling rate** 填 **100%**。展开 **Step 2: Attach evaluators**，只关联这次要运行的一个评分器。
4. 展开该评分器，复用已经验证的变量映射。例如，五个变量都完成映射时会显示 **5/5 variables mapped**。按[下节的样例](./rules.md#r-mapping)核对取值来源，再保存并启用规则。

| Filter observations 字段 | 操作符 | 填写值 |
| --- | --- | --- |
| Environment | any of | 只填生成的 **Environment**。 |
| Is Experiment Item Root Span | = | `true`，匹配本题作答对应的实验根记录。 |
| Metadata | contains | 键填 `langset_selected_evaluators`，值填生成的 **Metadata 标记**，保留首尾的竖线。 |

![一个评分器、三个筛选条件与 100% 采样的关系](../../../public/help-assets/rule-fields.png "核对筛选条件、采样率和关联的评分器。图中的环境值和评分器标记需替换为刚生成的值。")

Langfuse 的规则创建界面可参照[官方在线评分指南](https://langfuse.com/docs/evaluation/get-started/online)。

## 核对实际回答、参考答案和其他变量 {#r-mapping}

在 Langfuse 的变量映射预览中，选一道**实际回答与参考答案不同**的题。若两项都选 **Output**，评分器会拿实际回答和它自己比较。以下是综合评测器的映射示例，其他评分器按各自的提示词变量填写。

| 提示词变量 | 映射字段 | 预览里应看到什么 |
| --- | --- | --- |
| `case_input` | `input` | 这道题的输入 |
| `actual_output` | `output` | 被测应用刚生成的实际回答 |
| `reference_output` | `expected_output` | 测试集为这道题保存的参考答案 |
| `case_metadata` | `experiment_item_metadata` | 这道题在测试集中的元数据 |
| `runtime_context` | `metadata` | 本次作答记录的上下文 |

### 找不到 Rules 或 Expected Output

先核对 Langfuse 版本和页面。**Evaluator Library** 展示评分器定义。要配置触发条件和变量映射，请打开运行规则。如果看到旧界面 **Running Evaluators**，可按[旧版变量映射步骤](./rules.md#old-interface)进入编辑页。

![旧 Observations 表单中 reference_output 的可选字段](../../../public/help-assets/observation-mapping.png "旧版 Observations 表单中，Output 指实际回答。这个菜单没有 Expected Output。")

页面缺少所需选项时，维护者可以通过 v4 规则 API 读取原规则，复用其中已验证的 `evaluatorAssignments` 和 `variableMapping`。创建规则用 `POST /api/public/v2/evaluation-rules`，更新已有规则用 `PATCH /api/public/v2/evaluation-rules/{id}`。修改过滤条件时提交完整条件列表。[查看 v4.83.0 规则接口定义](https://github.com/langfuse/langfuse/blob/v4.83.0/fern/apis/server/definition/evaluation-rules.yml)

## 让原有自动规则避开按需作答 {#r-isolate}

1. 在 **Langfuse → Evaluators → Rules** 检查同一项目内已启用的其他规则。若环境条件已经排除了这个专用环境，保留该规则即可。若看到启用的 **Legacy** 规则，先请维护者确认其用途和迁移方式。
2. 对仍可能匹配本次作答的普通自动规则，保留已有条件，增加 **Environment → none of → 本项目专用环境值**。若已有环境排除列表，直接把新值追加到列表中。
3. 保存并重新打开规则。例如，原规则用 **Type → any of → GENERATION**，还排除了两个环境，保存后应同时看到原来的 Type 条件、原来的两个环境和新追加的环境值。

> 注意环境条件的方向。本项目的按需规则用 **any of** 选中专用环境，可能与它同时触发的自动规则用 **none of** 排除同一个值。

## 用一道题确认只运行了一个评分器 {#r-verify}

1. **在 LangSet 发题。** 重新打开「发起评测」或点「刷新列表」。选「顺序选取」，题数填 **1**，只勾选「回答质量」并开始评测。若已经按这组条件发过题，直接打开那次评测。
2. **在 Langfuse 数执行记录。** 从这道题的运行记录定位对应的 trace 和根 observation（实验根记录），查看关联到这道题的**全部评分执行和原始分数**。逐条核对执行 ID、评分器名称和目标记录。例如，「回答质量」应有 **1 次**执行，「内容安全」等其他评分器都应为 **0 次**。若有其他评分器也执行了，回到[自动规则的环境条件](./rules.md#r-isolate)核对。若只有一次执行却没有分值，打开该执行记录查看状态。
3. **在 LangSet 对分数。** 回到同一次评测的报告，点「回答质量」右侧的**平均分**，再点对应题目。确认能读到这道题的分值和评分理由。报告里选了几列不能用来判断 Langfuse 的执行次数。

![LangSet 的单题评分和实际评分理由](../../../public/help-assets/score-reason.png "点平均分进入单题，在这里对照分值和理由。")

## 旧界面如何找到 Variable mapping {#old-interface}

1. 在 **Langfuse → Evaluator Library** 打开模板，记下它要求的变量，例如 `query`、`generation`。
2. 返回 **Running Evaluators**。修改已有配置时，点对应运行配置的编辑入口。新建时，点 **Set up evaluator** 并选择刚才的模板。
3. 在 **Run Evaluator** 步骤向下找到 **Variable mapping**。每个变量旁的 **Object Field** 指定数据来源。如果取值在结构内部，可用 **JsonPath** 定位字段。
4. 提交前先预览一条已知样例。只读问题和回答的安全评分器，应看到 `query` 是用户问题、`generation` 是实际回答。综合评测器还要核对参考答案和评测上下文。若 Observations 表单只列出 **Input、Output、Metadata、Tool Calls**，按[参考答案映射说明](./rules.md#r-mapping)核对如何取到测试集里的答案。

## 还没有评分器时，先创建一个 {#judge-create}

1. 在新版 **Langfuse → Evaluators** 点 **New evaluator**，选择 **LLM-as-a-Judge**。
2. 填写评分提示词，选择评分类型，写明需要什么评分理由，并核对用来打分的模型。
3. 用一条已知作答试评。确认分数和理由符合预期后保存评分器，再回到 **Rules** [建立按需规则](./rules.md#r-prepare)。

![Langfuse 官方示例中创建评分器的入口](../../../public/help-assets/langfuse-evaluators.png "在 Evaluators 标签页点 New evaluator 开始创建。")

查看 [Langfuse 官方操作说明及原图](https://langfuse.com/docs/evaluation/get-started/online)。
