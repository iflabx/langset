# 按需评分

想让一道题只运行「回答质量」这一个评分器？先在 LangSet 打开已发布的测试集版本，点**发起评测**，找到**本次评分**。

## 根据「本次评分」选择下一步 {#r-identify}

| 评分方式 | 在「本次评分」里怎么做 |
| --- | --- |
| **按需评分** | 看到「选择要运行的评分器」时，只勾选目标评分器。确认「本次只运行所选评分器」后，先跑一道题，再[核对执行次数](./rules.md#r-verify)。 |
| **自动评分** | 看到「Langfuse 自动评分」时，勾选仅用于核对报告收分。要指定运行哪个评分器，请维护者先[配置按需规则](./rules.md#r-prepare)。 |

> 如果你是从外部绑定数据集发起评测，「更多设置 → 获取已有评分（Langfuse）」用来读取现有分数。要指定运行哪个评分器，请改从 LangSet 的本地已发布版本发起。

在「选择要运行的评分器」下保持全部未勾选，也会使用自动评分，由 Langfuse 已有规则决定哪些评分器执行。若提示「原选评分器暂时不可用」，先点**刷新列表**。确认接受自动评分时，可点**改用自动评分**，核对新的设置后再开始。

## 设置只收分、及格线或布尔通过条件 {#r-checklist}

在本地版本的评测表单中，先勾选要核对的评分项，再决定这项评分怎样参与判定。每次最多选择 12 项。遇到同名评分，请看名称下方的规则名、适用范围及来源提示。

| 评分器返回什么 | 怎样设置 | 报告怎样判断 |
| --- | --- | --- |
| 数值，例如 0 到 1 分 | 勾 **为这项评分设置及格线**，例如填 0.8。按该评分器实际量程填写。 | 得 0.8 或更高即通过，低于 0.8 未通过。 |
| 是 / 否 | 勾 **把「是」算作通过**。 | 收到「是」通过，收到「否」未通过。 |
| 只关心有没有分数，或返回分类标签 | 勾选评分器即可。数值、布尔项均可保留为只收分。 | 报告记录值与收齐情况。只有收分要求时，报告没有整题通过判定。 |

例如同时选择「回答质量 ≥ 0.8」和只收分的「回答风格」。质量得 0.9，风格尚未返回，整题仍需等风格收齐。质量得 0.6 时，整题已经未通过，风格仍可能缺分。打开单题核对每一项，可以看清哪个条件影响了结论。

## 首次配置时，先检查两个连接 {#r-connect}

| 谁来操作 | 到哪里取值 | 在 LangSet 做什么 |
| --- | --- | --- |
| LangSet 管理员 | 向应用维护者取得服务地址和对应凭据；使用 Agent Server 时还需 Assistant ID。 | 打开**设置 → 被测应用**，选择对应协议。点**检查连接**，核对识别出的应用名称后点**确认并启用**。 |
| LangSet 管理员或有本项目「管理 Langfuse」权限的成员 | 按[连接 Langfuse 项目](./langfuse-connection.md#lf-connect)取得服务地址、公钥和密钥 | 在 LangSet 切到对应项目，打开**设置 → Langfuse 连接**。填写后点**检查连接**，核对识别出的项目，再点**确认并启用**。 |

应用尚未接入时，按应用类型打开教程。[接入 Dify](./dify.md#dify-connect) · [接入 LangChain](./langchain-tools.md#lc-connect)

## 生成规则要用的两个值 {#rule-values}

1. **在 LangSet** 打开这次要发起评测的项目，从浏览器地址复制 `/projects/` 后、下一个斜杠前的项目 ID，填入下方「LangSet 项目 ID」。
2. **在 Langfuse** 的评估器目录核对目标评分器。把它的稳定 ID 填入「Langfuse 评分器 ID」。通过公开 API 查询时，从 `GET /api/public/v2/evaluators` 中读取对应评分器的 `id`。规则 ID 和模板版本 ID 用于标识其他对象。
3. 点**生成填写值**。计算在当前页面完成。保留结果，下一节填规则时会用到 **Environment**（本项目专用环境值）和 **Metadata 标记**（该评分器的完整标记）。

## 在 Langfuse 为一个评分器建立规则 {#r-prepare}

以下步骤对应 Langfuse v4.83.0。维护者先核对[项目连接](./rules.md#r-connect)，再[生成规则填写值](./rules.md#rule-values)。如果还没有目标评分器，先[创建并测试一个评分器](./rules.md#judge-create)。

1. 在目标 Langfuse 项目打开 **Evaluators → Rules → New rule**。查看已有规则时，从对应行的 **Actions → Edit** 进入。
2. 在 **Filter observations** 只保留下表三项。LangSet 检查按需规则时要求刚好有这三项，同一道题须同时满足它们。
3. 在 **Sampling rate** 填 **100%**。展开 **Step 2: Attach evaluators**，只关联这次要运行的一个评分器。
4. 展开该评分器，[核对变量映射](./rules.md#r-mapping)，确认每个变量都能取到对应的数据。例如，五个变量都完成映射时会显示 **5/5 variables mapped**。预览一题确认内容后，保存并启用规则。每个拟供选择的评分器在本项目的专用环境中各用一条按需规则。

| Filter observations 字段 | 操作符 | 填写值 |
| --- | --- | --- |
| Environment | any of | 只填生成的 **Environment**。 |
| Is Experiment Item Root Span | = | `true`，匹配本题作答对应的实验根记录。 |
| Metadata | contains | 键填 `langset_selected_evaluators`，值填生成的 **Metadata 标记**，保留首尾的竖线。 |

![一个评分器、三个筛选条件与 100% 采样的关系](../../../public/help-assets/rule-fields.png "核对筛选条件、采样率和关联的评分器。图中的环境值和评分器标记需替换为刚生成的值。")

Langfuse 的规则创建界面可参照[官方在线评分指南](https://langfuse.com/docs/evaluation/get-started/online)。

## 核对实际回答、参考答案和其他变量 {#r-mapping}

在 Langfuse 的变量映射预览中，选一道**实际回答与参考答案不同**的题。例如，参考答案是「9 点开门」，应用却答「10 点」，对应的两个变量应该分别出现这两句话。若两项都选 **Output**，评分器会拿实际回答和它自己比较。下表是综合评测器的映射示例，按自己评分器的提示词变量填写。

| 提示词变量 | 映射字段 | 预览里应看到什么 |
| --- | --- | --- |
| `case_input` | `input` | 这道题的输入 |
| `actual_output` | `output` | 被测应用刚生成的实际回答，例如「10 点」 |
| `reference_output` | `expected_output` | 测试集为这道题保存的参考答案，例如「9 点开门」 |
| `case_metadata` | `experiment_item_metadata` | 这道题在测试集中的元数据 |
| `runtime_context` | `metadata` | 本次作答记录的上下文 |

对于 LangSet 同步的本地版本，若预览中的答案包在 `answer` 字段里，可用 JSONPath `$.answer` 取出答案值。题目元数据的键值条目可从 `$.entries` 读取。逐项确认预览中的值符合提示词要求。

### 找不到 Rules 或 Expected Output

先核对 Langfuse 版本和页面。**Evaluator Library** 展示评分器定义。要配置触发条件和变量映射，请打开运行规则。如果看到旧界面 **Running Evaluators**，可按[旧版变量映射步骤](./rules.md#old-interface)进入编辑页。

![旧 Observations 表单中 reference_output 的可选字段](../../../public/help-assets/observation-mapping.png "旧版 Observations 表单中，Output 指实际回答。这个菜单没有 Expected Output。")

使用 v4 且页面缺少所需选项时，维护者可以通过 [v4.83.0 规则 API](https://github.com/langfuse/langfuse/blob/v4.83.0/fern/apis/server/definition/evaluation-rules.yml) 读取原规则，复用其中已验证的 `evaluatorAssignments` 和 `variableMapping`。创建规则用 `POST /api/public/v2/evaluation-rules`，更新已有的非 Legacy 规则用 `PATCH /api/public/v2/evaluation-rules/{id}`。修改过滤条件时提交完整条件列表。

## 让原有自动规则避开按需作答 {#r-isolate}

1. 在 **Langfuse → Evaluators → Rules** 检查同一项目内已启用、采样率大于零的其他规则。若环境条件已经排除了这个专用环境，可以保留。启用的 **Legacy** 规则如果可能覆盖专用环境，请维护者按原用途安排迁移。安排迁移前，请核对 v4.83.0 对[编辑旧规则筛选条件的限制](https://github.com/langfuse/langfuse/blob/v4.83.0/fern/apis/server/definition/evaluation-rules.yml)。
2. 对仍可能匹配本次作答的普通自动规则，保留已有条件，增加 **Environment → none of → 本项目专用环境值**。若已有环境排除列表，直接把新值追加到列表中。
3. 保存并重新打开规则。例如，原规则用 **Type → any of → GENERATION**，还排除了两个环境，保存后应同时看到原来的 Type 条件、原来的两个环境和新追加的环境值。

> 注意环境条件的方向。本项目的按需规则用 **any of** 选中专用环境，可能与它同时触发的自动规则用 **none of** 排除同一个值。

回到 LangSet 的评测表单点**刷新列表**。看到「选择要运行的评分器」后，核对列表里有刚配置的评分器。仍显示自动评分时，先核对连接是否指向刚编辑的 Langfuse 项目，再检查重复的按需规则或尚未排除该环境的自动规则。提交时和发题前都会复查配置。若这期间规则改变导致检查失败，请修正规则后再发起。

## 用一道题确认只运行了一个评分器 {#r-verify}

1. **发一道单轮题。** 在 LangSet 打开已发布版本的「发起评测」，选「顺序选取」，题数填 **1**，只勾选目标评分器。看到「本次只运行所选评分器」后开始。已经按这些条件发过题时，打开那次报告即可。
2. **定位同一次作答。** 在报告的**更多操作 → 查看 Langfuse 运行**打开实验，选这道题。记下它的 trace ID（整道题的追踪记录）和根 observation ID（本题的实验根记录）。若还没有这个入口，先[核对这道题的运行记录](./report-guide.md#rp-action)。
3. **在 Langfuse 数执行。** 请能查看评分执行记录的维护者，按这道题的目标 trace 查全部裁判执行。确认所选评分器的执行指向这道题的根 observation。一次裁判执行可能产生多条记录，按唯一执行 ID 计数。再查同一 trace 的全部原始分数，核对评分器、目标记录以及执行 ID。以本例为准，应查到目标评分器执行 **1 次**，其他评分器执行 **0 次**。若其他评分器也执行了，请[检查自动规则的环境条件](./rules.md#r-isolate)。
4. **回 LangSet 对分。** 在同一份报告点目标评分器右侧的结果，再点**第 1 题**，与 Langfuse 的原始分数和理由对照。没有分值时检查执行是否完成或报错。只有报告的一列分数时，还需要上一步的执行记录才能确认实际执行次数。

一次已核对的单题运行中，Dify 作答 1 次，目标评分器执行 1 次，其他评分器执行 0 次。对应实验根记录上有 1 条原始评分，LangSet 报告显示 1 分。自己的练习应核对实际返回的值。

![LangSet 的单题评分和实际评分理由](../../../public/help-assets/score-reason.png "点平均分进入单题，在这里对照分值和理由。")

## 旧界面如何找到 Variable mapping {#old-interface}

1. 在 **Langfuse → Evaluator Library** 打开模板，记下它要求的变量，例如 `query`、`generation`。
2. 返回 **Running Evaluators**。修改已有配置时，点对应运行配置的编辑入口。新建时，点 **Set up evaluator** 并选择刚才的模板。
3. 在 **Run Evaluator** 步骤向下找到 **Variable mapping**。每个变量旁的 **Object Field** 指定数据来源。如果取值在结构内部，可用 **JsonPath** 定位字段。
4. 提交前先预览一条已知样例。只读问题和回答的安全评分器，应看到 `query` 是用户问题、`generation` 是实际回答。综合评测器还要核对参考答案和评测上下文。若 Observations 表单只列出 **Input、Output、Metadata、Tool Calls**，按[参考答案映射说明](./rules.md#r-mapping)核对如何取到测试集里的答案。

## 还没有评分器时，先创建一个 {#judge-create}

1. 请维护者确认 Langfuse 项目已配置可用的裁判模型连接。在新版 **Langfuse → Evaluators** 点 **New evaluator**，选择 **LLM-as-a-Judge**。
2. 填写评分提示词，选择评分类型，写明需要什么评分理由，并核对用来打分的模型。
3. 用一条已知作答试评。确认分数和理由符合预期后，保存评分器。接下来参照[按需规则配置步骤](./rules.md#r-prepare)，在 Langfuse 的 Rules 页面为这个评分器建立规则。

![Langfuse 官方示例中创建评分器的入口](../../../public/help-assets/langfuse-evaluators.png "在 Evaluators 标签页点 New evaluator 开始创建。")

如需对照 Langfuse 的操作界面，可以查看[官方指南中的界面截图](https://langfuse.com/docs/evaluation/get-started/online)。
