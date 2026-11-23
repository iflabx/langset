# 只运行我选择的评分器

只勾选一个评分器，让 Langfuse 对这道题实际只运行这一个。使用已有连接的成员先检查本次评分区，维护连接的人再配置规则。

## 在 LangSet 看是否已就绪 {#r-identify}

从 LangSet 的**已发布测试集版本**进入**发起评测 → 本次评分**。外部绑定数据集在「更多设置」中提供「获取已有评分（Langfuse）」，若要直接选择本次实际运行的评分器，先使用本地已发布版本作为来源。看到「选择要运行的评分器」，就可以选一个并开始。看到「Langfuse 自动评分」，表示目前只能由 Langfuse 的已有规则决定谁来评分。若刚选完规则就失效，LangSet 会拦住提交，可以刷新列表，或明确点「改用自动评分」。

## 由谁准备连接 {#r-connect}

### 在 Dify 和 LangSet

由能管理被测应用的人取得该应用的服务地址和应用 API Key，在 LangSet 的「设置 → 被测应用」选择对应协议，填写并检查连接。确认识别出的应用是预期目标。

### 在 Langfuse 和 LangSet

在目标 Langfuse 项目取得该项目的公钥和密钥，由有「管理 Langfuse」权限的人在 LangSet 对应项目的「设置 → Langfuse 连接」配置并检查。核对两边项目身份。模型连接是另一项设置，按实际用途单独介绍。

## 在 Langfuse 准备按需规则 {#r-prepare}

以下字段对应 Langfuse v4.83.0 的规则接口。维护者打开**Evaluators → Rules → New rule**，为一个现有评分器新建一条规则。**Attach evaluators** 只关联这个评分器。采样设为 **100%**。复用已验证的变量映射。

[Langfuse 官方在线评分指南](https://langfuse.com/docs/evaluation/get-started/online)

在 **Filter observations** 中添加以下三项，三项需同时满足。进入 **Sampling rate** 填 100%；展开 **Step 2: Attach evaluators** 核对只挂了一个评分器。已有规则可从规则行右侧的 **Actions → Edit** 查看。核对变量时展开评分器行，例如五个变量都已映射时，旁边会显示 **5/5 variables mapped**。

环境值由 LangSet 项目 ID 决定；评分器标记由 Langfuse 评分器的稳定 ID 决定。两处的项目名字即使一样，ID 也各有用途。

| Langfuse 字段 | 操作符 | 填什么 |
| --- | --- | --- |
| Environment | any of | 只填本 LangSet 项目的专用环境值 |
| Is Experiment Item Root Span | = | true，匹配本题作答对应的实验根记录 |
| Metadata | contains | 键为 `langset_selected_evaluators`，值为该评分器的完整标记，保留首尾的竖线 |

![一个评分器、三个筛选条件与 100% 采样的关系](../../../public/help-assets/rule-fields.png "规则填写示意。将专用环境值和评分器标记替换为下方计算器生成的本项目值。")

## 算出本项目要填的两个值 {#rule-values}

在 LangSet 项目的浏览器地址里复制 `/projects/` 后的项目 ID。在 Langfuse 的评估器目录中核对评分器的稳定 ID；使用公开 API 时从 `GET /api/public/v2/evaluators` 的同名条目读取 `id`。规则 ID 和模板版本 ID 各有不同用途。

填好下方两个 ID 后，把 Environment 复制到环境筛选，把完整标记填到 Metadata 的值，保留两端的竖线。计算在当前页面内完成，只需要两个 ID。

## 参考答案和实际回答分别填哪里 {#r-mapping}

以综合评测器为例。「实际回答」读取智能体刚生成的回答，「参考答案」读取测试集为该题保存的期望输出。若两项都选 **Output**，评分器可能拿实际回答与它自己比较。

这份综合评测示例的映射为 `case_input → input`、`actual_output → output`、`reference_output → expected_output`、`case_metadata → experiment_item_metadata`、`runtime_context → metadata`。其他评分器按自己的提示词变量配置。

### 页面没有 Rules 或 Expected Output 怎么办？

![旧 Observations 表单中 reference_output 的可选字段](../../../public/help-assets/observation-mapping.png "旧版 Observations 编辑表单实图。此处的 Output 是实际回答，当前菜单没有 Expected Output。")

先核对 Langfuse 版本和所在页面。评分器库展示定义，运行规则管理触发和映射。若页面仍缺对应选项，维护者可以读取原规则，在 v4 规则 API 中复用 `evaluatorAssignments` 及 `variableMapping`。创建用 `POST /api/public/v2/evaluation-rules`，更新已有规则用 `PATCH /api/public/v2/evaluation-rules/{id}`。更新过滤条件要提交完整列表。[查看 v4.83.0 规则接口定义](https://github.com/langfuse/langfuse/blob/v4.83.0/fern/apis/server/definition/evaluation-rules.yml)

## 让原有自动规则避开本次按需作答 {#r-isolate}

检查同一 Langfuse 项目里启用的规则。对可能匹配这批作答的规则，在原有条件基础上增加 **Environment → none of → 该项目专用环境值**。如果已有排除列表，将新值追加进去。已通过环境限制排除该值的规则可直接保留。活动的 Legacy 规则需要维护者先确认用途及可迁移方式。

例如，已有自动规则原来是「Type any of GENERATION」并排除了两个环境，编辑时保留 Type 和两个旧值，只在原 Environment 排除列表追加本项目专用环境。保存后重新打开，逐项核对旧条件和新值。普通自动规则、其他项目和本项目的专用规则各有不同的适用范围。

## 怎样确认真的只运行了一次 {#r-verify}

1. **在 LangSet**重新打开「发起评测」或刷新列表，顺序选一题，勾选一个评分器。完成后从平均分打开单题理由。
2. **在 Langfuse**定位同一题的 trace 和根 observation，查看关联到该题的全部评分执行及原始分数。检查执行 ID、评分器名称和目标记录。只看筛选后的报告列无法证明总执行数。
3. **成功标志**是这一题的所选评分器执行 1 次、其他评分器执行 0 次，且 LangSet 对应题目能看到这个分数。

核对示例：本次选「回答质量」，按同一题的目标记录查到一条执行 ID，来源为该评分器；「内容安全」的执行 ID 数量为 0。然后回 LangSet 点「回答质量」右侧平均分，再点该题核对分值和理由。若发现另一个评分器也有执行 ID，回到上一节检查自动规则。若只有一条执行却还没有分值，打开这一条执行记录查看运行状态。

![LangSet 的单题评分和实际评分理由](../../../public/help-assets/score-reason.png "报告收分核对示例。同一题实际执行了几个评分器，要到 Langfuse 的运行记录核对。")

## 界面显示 Running Evaluators，在哪里找变量映射 {#old-interface}

如果顶栏是 **Evaluator Library** 和 **Running Evaluators**，先在模板详情记下变量名，例如 `query` 和 `generation`。返回 **Running Evaluators**，从现有运行配置的编辑入口进入；新建运行配置则点 **Set up evaluator**，选用刚才的模板，在 **Run Evaluator** 步骤向下滚到 **Variable mapping**。变量旁的 **Object Field** 决定取哪种数据，**JsonPath** 可进一步定位结构中的字段。

给只读问题和回答的安全评分器，先用一条已知样例核对 `query` 对应用户问题、`generation` 对应实际回答。综合评测器另需核对参考答案和评测上下文。如果当前的 Observations 表单只列 Input、Output、Metadata 和 Tool Calls，回到[参考答案映射说明](./rules.md#r-mapping)。提交规则前先用样例预览，确认渲染出的参考答案确实来自该题的测试集记录。

## 尚未创建评分器时，从哪里开始 {#judge-create}

在新版 Langfuse 的 **Evaluators** 标签页点 **New evaluator**。选择 LLM-as-a-Judge，填写评分提示词、评分类型、理由要求并核对评估模型。用一条已知的作答测试评分结果，保存评分器后回 **Rules** 新建运行规则。如果已有可用评分器，可以直接从规则中关联它。

![Langfuse 官方示例中创建评分器的入口](../../../public/help-assets/langfuse-evaluators.png "官方示例图标出 Evaluators 和 New evaluator。已有评分器的使用者请切换到 Rules。")

[Langfuse 官方操作说明及原图](https://langfuse.com/docs/evaluation/get-started/online)
