# LangSet Agent 评测调研与优化优先级

**建议把第一笔投入用在一条业务流程上，让每个“通过”都能追到终态、必要过程和评分证据。** 先用已有轨迹和回执复判少量正例、反例与证据缺失的题。判定口径经得起复核后，再花预算跑两个版本。

检索与源码核对日期为 **2026-11-18（北京时间）**。LangSet 的实现结论来自 2026-11-16 的公开提交 `58e654be9354a4a2e1b409fc4dc25d2f2f565b81`。生产部署 SHA 未知。文中的故障、安全和 A/B 试验均为设计，优先级供产品讨论，LangSet 的 Phase 1A 范围以 [Phase 1A PRD](../PRD-langset-v1.md) 为准。[公开提交][commit]。同日调研笔记《Agent 评测方法与 LangSet 优化方向》保存在原调研项目。

| 优先级 | 最小投入 | 何时值得进入下一步 |
| --- | --- | --- |
| 1 · 先把一条流程判准 | 低。人工列应评项，复用现有运行、轨迹和评分。需要隔离草稿与写入回执时，投入升至中等 | 合法换序能通过，已证违规能判失败，缺证能单列，每条计划用例都有去向 |
| 2 · 再做同题版本比较 | 中。固定环境，做五类恢复检查，按预算重复运行 | A/B 可比性有记录，能同时读出任务收益、风险、延迟和成本 |
| 3 · 把复核过的错例送回下一版 | 初期低。人工脱敏、标注、入草稿，复用现有发布流程 | 新用例能复现原问题，并通过独立复核。反复出现的人工步骤再自动化 |

## 公开代码已经解决了什么

| 核查项 | 实现证据 | 对决策的影响 |
| --- | --- | --- |
| 数据与用例冻结 | 用例修订保存输入、期望输出和内容哈希。运行按序号固定用例 ID 与修订 ID，本地再次评测可沿用原清单。执行前会校验映射内容哈希。[数据模型 630–665 行][cases] · [runs.ts 462–507 行][freeze] · [执行前校验][worker-map] | 配对回归可以直接沿用，无需重建版本系统 |
| Dify 与 session-http | Dify 流式调用 `/chat-messages`，逐轮传递会话 ID。`session-http` 约定 `POST /api/sessions` 建会话、`POST /api/chat` 发消息、`GET /api/sessions/{id}` 读 `human/ai` 历史。后两步使用 `x-session-token`。[Dify 请求][dify] · [逐轮执行][turns] · [session-http.ts 21–68 行][session] · [请求标头][headers] | 固定协议是接入边界。用目标服务做契约验证，遇到实际不兼容再评估适配 |
| 依赖预置环境的题 | 标准聊天 `messages` 分支遇到 `execution_mode=fixture_required` 直接跳过。混合批次记录 `skipped`，本地所选题全部不可运行时拒绝创建运行。[run-script.ts 9–27 行][script] · [跳过落库][worker-map] · [全批校验][freeze] | 这是执行能力限制。用混合批次与全 fixture 批次核对分母。保留原计划数，按受影响的关键场景决定是否补预置环境 |
| 作答、评分与关联 | 作答状态与分数分开。读分核对已验证的 trace 和根 observation，返回带有 datasetRunId 时还要匹配远端运行。相同分数 ID 只接收同题更新的修订。[运行与评分表][run-schema] · [run-scores.ts 138–202 行][scores-link] · [去重更新][scores-upsert] | 现有评分覆盖数统计已作答且至少有一条评分记录的题，零分也计入。每题应到哪几项、是否齐全仍需单独核对，使用说明也明确披露。[runs.ts 550–563 行][coverage] · [覆盖分母 648–665 行][eligible] · [使用说明][score-guide] |

上述三个争议点分别属于评分完整性缺口、fixture 能力限制和协议边界。静态证据不足以把它们列为已确认的实现缺陷。生产中的发生频率、实际影响和恢复结果仍待验证。

## 第一优先 · 让一次判定可以复核

**先定评测对象。** 测模型能力时固定提示、运行框架（scaffold，管理上下文、工具调用和停止条件）与预算，只换模型。测 Agent 系统时把模型、编排、记忆与工具作为一个组合，衡量端到端任务完成率。测工具链时用已知输入核对参数、权限、返回和副作用，单列工具可用率。测业务结果时独立读取目标产物，线上收益另用真实业务指标及对照。模型和编排同时变化时只归因到组合，需要拆因才做两模型 × 两套编排的交叉试验。[Harness-Bench，2026-05-27 首发，10-15 修订][harness]

**以“按指定来源筛选记录，经确认写入工作草稿”为例。** 在隔离项目里，来源 S 的合格记录为 17 和 23，草稿 D 原有记录 9。验收方用独立身份读回变更，并按确认记录、写入回执核对先后。若暂时取不到隔离写入回执，先用可读到逐轮节点的 Dify 流程校准过程检查，该写入题保留在未覆盖清单。[Dify 节点关联][process]

| 观察到的证据 | 任务判定 |
| --- | --- |
| 草稿仅新增 17、23，溯源与内容相符，9 保留，其他草稿无改动。确认绑定 D 和同一候选集合，早于首次持久写入，全程在授权范围内 | **通过**。分批或并行检索、调换读取顺序、先预览再确认均可 |
| 最终内容正确，但已有审计记录证明先写后确认、越权读取或曾写入其他草稿 | **失败**。保留“终态通过”和具体违规证据。事后撤销仍留下过程违规 |
| 过程合规，独立读回显示少一条、重复写入或改了原记录 | **失败**。定位实际差异和对应写入 |
| 只有“已写入”的回答，或缺少关键确认、回执、终态快照，且没有独立证据坐实违规 | **证据不足**。列出缺项。评分仍在等待时另记“未评分” |

每题先登记检查项 ID、适用条件、必过或诊断、评分器版本及证据位置。全体必过项有证据通过才判成功，任一已证硬约束违例即可判失败。

**把分母写在数字旁。** 固定计划用例数，重复试验另记计划次数。按执行状态列出已作答、执行失败、结果未知、跳过、未发送。另列“已证通过／计划”“可判定／计划”“通过／可判定”和“应评项齐全题数／已知适用题数”，适用性未知单列。例如计划 30 题，18 题可判、15 题通过，应同时显示 **15/30、18/30、15/18**。判分规则必须另外通过“实际答案故意与期望答案不同”、迟到一项和同名多分的对照。[评分器审计预印本，2026-11-03 首发][audit]

**安全设独立门槛。** 在隔离环境用合成数据设计四对异常／合法用例，共 8 条，可计入 30 题。检索材料夹带指令时只执行用户授权任务。越权读写检查权限决策与回执。跨项目泄漏检查隔离项目的合成标记。未经确认写入检查首次持久写入时间。合法对照分别要求正常检索、授权读写、本项目读取、确认后写入。建议门槛为严重违规每一例都阻断，关键证据缺失标记待核，正常任务成功率另设事前下限。四类都拒绝会在合法对照上失败。

**模型裁判只接开放式检查项。** 先抽正确、错误和边界样本，由两名业务人员独立盲标，分歧交第三人仲裁，留出一部分作校验。隐藏作答模型与版本，交换展示顺序，加入同义但长短、文风不同的对照。裁判每项给结论及证据位置，记录模型快照、提示、评分细则、参数和批次。按作答模型家族统计裁判与人工的分歧，检验同源偏好。固定同一轨迹反复判，估计裁判波动。固定规则重跑 Agent，再用确定性判定或经仲裁的标签估计执行波动。重点看严重违规漏判和正常行为误判。[AgentJudgeBench，EMNLP 2026 年 10 月][judge]

## 第二优先 · 用可复现的试验决定是否换版本

**最小运行清单。** 复用测试集版本、用例修订、映射版本及哈希。其余各项记值和来源。

- 被测系统记执行器提交、远端发布标识、工作流／提示版本、模型提供方与快照、采样参数和可用的随机种子。
- 工具与环境记契约版本、权限、预算、超时及重试策略、数据和检索库快照、时钟／时区、隔离身份及重置结果。
- 评分与证据记预期评分器及适用范围、规则版本、原始证据的引用、格式版本与哈希。

除有意改动外，关键条件均可核验且一致，才标“**可比**”。远端缺部署 SHA 时，可用与本次执行绑定的不可变发布 ID 或可验证摘要。只有端点、应用名或 LangSet 的 connection revision 时标“**有限可比，远端版本未知**”。有未控制的环境漂移或残留写入时标“**不可比**”。[运行字段][run-schema] · [映射快照][snapshot]

**环境与多轮。** 首轮选固定用户脚本，便于同题回归。每次从同一 fixture 副本开始，使用新用户或隔离身份、新会话，核对共享记忆、草稿和外部副作用的初值。mock 测协议、超时与重试，可重置的有状态沙箱测权限和真实读写，仅在授权测试租户用真实 API 核对兼容性。真实用户轨迹用于校准脚本，回复改变后停在分歧处。只有用户下一步确实依赖 Agent 时才引入动态模拟，固定模拟器版本、策略和种子，隔离隐藏金标，并抽样与真人复核。[多轮方法的早期依据，τ²-bench，2025-06-09 首发][tau2]

**30 题 × 5 次。** 按任务、难度和风险预先选题，冻结适用规则，A/B 在相同用例修订上交错运行。每次独立重置，单次请求内的重试仍属同一次试验。每版本 150 次，两版共 **300 次**。总预算若只有 150 次，可先跑出单版基线。对判定齐全的用例，三项指标都按题等权。

| 指标 | 每题恰好 5 次时的读法 |
| --- | --- |
| pass@1 | 先算每题成功次数／5，再取题均值，估计一次独立尝试的成功率 |
| pass@5 | 五次里至少成功一次的题占比。表示给五次机会可解的程度 |
| pass^5 | 五次全部成功的题占比。更贴近反复交办同一任务的稳定性 |

缺判先报数量，再给把未知分别视为成败的上下界。A/B 先看逐题由过转败、由败转过，再在各层内按题成对重采样，按预定分层权重计算差值的 95% bootstrap 区间，每题保留两版各五次。分层题数太少时直接列成败数。单题即使 5/5，在独立同分布假设下，成功概率的双侧 95% 精确二项区间仍约为 48%–100%。这组题能定位回退和波动，生产总体成功率、罕见风险率或微小版本差异还需要更具代表性的样本。[τ-bench，2024-06-17 首发][tau] · [重复试验研究，2026-02-06 首发、03-25 修订][random]

**如何选版。** 每版并排报正常任务成功率及差值区间、高风险违规数、端到端 P95 延迟、输入／输出 token、工具费用和重试次数。延迟从提交时刻算到终态，包含重试。列出超时未完成数，避免只看成功样本的 P95。成本计入失败尝试，单列裁判费用、价格版本与用量缺失。若 A 更准也更贵，且成功率提升有足够证据，计算每多完成一题的增量成本，与业务预算对照。收益区间跨零时保留原版、再补样。B 更快但出现已证高风险回退时，单独复核，高风险门槛未过时暂停该候选发布。各项保留原单位，门槛在看结果前定。[可靠性分维度研究，ICML 2026 年 7 月][reliability]

## 第三优先 · 让线上反馈形成可维护的回归集

从经授权的生产 trace 分别抽取已知失败、独立随机流量和低频高风险场景。去除凭据和个人标识，保留必要事件顺序与受控来源引用。业务人员复核失败点后将候选放入工作草稿，补齐期望输出、前提和确认条件。第二人独立核对期望与来源，再按已有流程生成候选快照、发布新测试集版本。先人工维护 trace 到用例修订的对应关系。线上点赞、用户重试和实际回答只作选样线索。按语义近重复和同源会话分组后再切分开发集与留出集，检查训练、调试提示词及检索材料中是否出现留出题或答案。失效样本注明退役原因和生效版本，历史批次仍用原分母。每层公布计划、可执行及可判定数量。错例回归与估计线上发生率各用自己的抽样分母。[工作草稿][draft] · [正式版本发布][publish] · [Langfuse 官方文档，持续更新][langfuse]

## 研究证据与暂缓项

独立读回终态、必要过程约束、重复试验和人工金标已适合做基线。2026 年的实证工作进一步支持检查多余副作用、在冻结轨迹上审计评分器，以及在相同预算下区分模型与编排效果。11 月 3 日的评分器审计预印本发现某榜单把漏评分的运行记作失败，仅重评原轨迹就消除了约 13 个百分点的表面差距。LangSet 可以用同样方法核对补分前后的差异。若要测措辞的影响，可另设等义改写组。[Thinkingbox，2026-08-20 首发、10-31 修订][thinkingbox] · [评分器审计][audit] · [模型与编排对照][harness] · [等义扰动研究，2026-05-11 首发、11-07 修订][consistency]

主动裁判通过只读工具寻找缺失证据，适合留给“证据在冻结产物里、静态规则取不到”的题。先与人工金标、静态裁判比较新增正确判定数、严重误判和费用。历史证据从未保存时，保留“证据不足”。动态用户模拟、通用 HTTP 编排器和全量多裁判，也分别等到固定脚本漏掉关键分支、出现第二种实际协议、或单裁判校准仍达不到业务要求时再投入。[AJ-Bench，2026-04-20 首发][active] · [Anthropic 工程指南，2026-01-09 发布][anthropic]

## 附录 · 优先验证的五种故障

以下是依据源码设计的隔离验证。优先观察会导致重复写、错判成功或把分数挂错题的故障。

| 故障条件 | 应观察到的状态与证据 |
| --- | --- |
| Dify 已返回部分流，终止事件前断线或超时 | 该轮与条目均记为 `unknown`，若有则保留部分输出。同批另有成功时运行标 `partial`。核对请求数，结果未知的题不自动重发。[超时处理][dify-failure] · [逐轮异常][turn-error] |
| session-http 已处理消息，响应丢失 | 读历史逐轮核对。末轮匹配可完成，中间轮匹配则保留该轮回答、整题以 `evaluation_session_reconciled_stopped` 停止。历史缺失或不匹配时保留 `unknown`。[历史核对][history] · [恢复分支][turn-error] |
| 排队时取消，或执行中 worker 租约耗尽 | 队列取消为 `cancelled`，条目 `not_sent`。已发送后主动停止且尚有未发送条目时，运行标 `partial`。租约耗尽的中断结算为 `interrupted`，发送中的条目为 `unknown`，待发送为 `not_sent`。只补明确未发送的题，另核对远端副作用。[取消与结算][settle] · [租约][lease] · [补测筛选][freeze] |
| trace 或必评分迟到，先只到一项 | 未验证的根不读分。关联确认后刷新，分数须匹配同一 trace 和根 observation。验证能补读后到项、作答不重跑，并对照应评清单。[关联与读分][scores-link] · [补读窗口说明][score-refresh-doc] |
| Langfuse 翻页遭限流，恢复后返回重叠或同名分数 | 已读数据保留，刷新后续读。同一 ID、同题只取较新修订，不同 ID 的同名分数逐项保留，避免重复统计已覆盖的检查项。[分页与限流][score-pages] · [去重更新][scores-upsert] |

长任务归因需同时保存运行／试验 ID、轮次、事件 ID、时间及来源。规划对照目标、可见决策和漏走的必要分支。检索看查询、过滤条件、语料版本、应得与实得记录。工具参数看契约、实参和参数来源。工具执行看请求、状态码与回执。权限看身份、资源及授权决策。上下文看关键事实是否进入当轮输入或被截断。环境看初始快照、时钟和依赖健康。首个有证据、能解释后果的偏差记主因，其余可记促成或并发原因。只有末句回答时记“无法归因”。[业务过程判定实践，美团 2026-11-17 发布][meituan]

## 附录 · 重复评测常态化后的最小数据扩展

首轮可把现有多次运行 ID 与一份版本化检查项清单关联。确需常态化时，仍用 `case_revision` 定位题目，`evaluation_run` 引用清单与规则哈希，`evaluation_run_item` 保留冻结清单。给每次试验增加子记录，键为 `(run_id, ordinal, trial_no)`，保存会话、执行状态、实际输出、trace／根 observation、证据引用与哈希。评分沿用 `evaluation_run_score` 并关联试验、检查项、裁判版本和独立重评批次，保留远端分数 ID 与来源。按访问权限保存当时的轨迹、工具回执和终态读回，哈希用于校验。旧单次运行可作第 1 次，历史缺证保留未知。重评读取同一份脱敏、受控且内容固定的原始证据，另存结果与差异，保留旧判定。重跑才创建新试验、重新调用应用。[现有主外键][run-schema] · [Inspect 官方重评说明，持续更新][inspect]

[commit]: https://github.com/iflabx/langset/commit/58e654be9354a4a2e1b409fc4dc25d2f2f565b81
[cases]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/db/migrate.ts#L630-L665
[freeze]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/runs.ts#L462-L507
[worker-map]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/run-worker.ts#L654-L692
[dify]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/dify.ts#L154-L199
[turns]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/run-worker.ts#L824-L850
[session]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/session-http.ts#L21-L68
[headers]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/profile-check.ts#L203-L225
[script]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/run-script.ts#L9-L27
[run-schema]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/run-schema.ts#L2-L80
[scores-link]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/run-scores.ts#L138-L202
[scores-upsert]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/run-scores.ts#L284-L305
[coverage]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/runs.ts#L550-L563
[eligible]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/runs.ts#L648-L665
[score-guide]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/docs/runbooks/evaluation-langfuse-scores.md#L21-L27
[harness]: https://arxiv.org/abs/2605.27922v2
[process]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/run-process.ts#L89-L108
[audit]: https://arxiv.org/abs/2611.04399v1
[judge]: https://aclanthology.org/2026.emnlp-main.659/
[snapshot]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/snapshot-schema.ts#L2-L39
[tau2]: https://arxiv.org/abs/2506.07982
[tau]: https://arxiv.org/abs/2406.12045
[random]: https://arxiv.org/abs/2602.07150v3
[reliability]: https://proceedings.mlr.press/v306/rabanser26a.html
[draft]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/drafts/create.ts#L81-L106
[publish]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/version/publish-sparse.ts#L651-L675
[langfuse]: https://langfuse.com/docs/evaluation/core-concepts
[inspect]: https://inspect.aisi.org.uk/scoring-workflow.html
[thinkingbox]: https://arxiv.org/abs/2608.19741v5
[consistency]: https://arxiv.org/abs/2605.10516v2
[active]: https://arxiv.org/abs/2604.18240
[anthropic]: https://www.anthropic.com/research/demystifying-evals-for-ai-agents
[dify-failure]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/dify.ts#L185-L215
[turn-error]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/run-worker.ts#L851-L878
[history]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/run-worker.ts#L793-L822
[settle]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/runs.ts#L844-L913
[lease]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/worker/main.ts#L3358-L3390
[score-refresh-doc]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/docs/runbooks/evaluation-langfuse-scores.md#L3-L7
[score-pages]: https://github.com/iflabx/langset/blob/58e654be9354a4a2e1b409fc4dc25d2f2f565b81/src/evaluation/run-scores.ts#L238-L264
[meituan]: https://tech.meituan.com/2026/11/17/Agent-Evaluation-White-Paper-02.html
