// Article titles come from the Markdown H1. Subtitles describe what readers can do there.
export const guideGroups = [
  {
    title: "入门指南",
    entries: [
      {
        slug: "permissions",
        subtitle: "登录账号、接受邀请、查看自己的权限",
        aliases: ["账号与项目权限", "登录账号", "加入项目", "账号、项目与成员权限", "接受邀请，找到项目，并判断该找谁开权限"],
      },
      {
        slug: "workspace",
        subtitle: "找到当前项目里的资料、测试集和评测记录",
        aliases: ["项目工作区", "项目工作区导航", "从哪里开始", "切换项目", "文件和题目在哪里", "数据血缘", "在线成员"],
      },
      {
        slug: "quick",
        subtitle: "用已发布版本跑一道题，查看回答和评分",
        aliases: ["首次评测", "开始评测", "用已有测试集评测一道题", "用现有测试集跑一题", "用现有测试集跑第一题"],
      },
    ],
  },
  {
    title: "原始资料",
    entries: [
      {
        slug: "import-data",
        subtitle: "上传文件，把原始列对应到问题和期望输出",
        aliases: ["文件导入", "字段映射", "上传文件与字段映射", "把一份问答文件导入成可选取的记录"],
      },
      {
        slug: "material-library",
        subtitle: "查看解析记录，把文件移入集合或交给助手",
        aliases: ["原始资料库", "原始数据", "集合", "未整理", "文件详情", "整理资料", "全选跨页", "资料库"],
      },
    ],
  },
  {
    title: "测试集制作",
    entries: [
      {
        slug: "draft-selection",
        subtitle: "从资料选题，手动添加问题、追问和 Metadata",
        aliases: ["工作草稿", "创建测试集", "编辑冲突", "预览选题，核对实际加入的题数", "选题与工作草稿", "选几道题加入草稿，并确认保存成功"],
      },
      {
        slug: "versions",
        subtitle: "发布可评测的版本，查看历史或恢复误删版本",
        aliases: ["测试集版本", "发布测试集", "协作、版本与恢复", "解决草稿冲突，发布 v1，再从 v1 改出新版"],
      },
      {
        slug: "chat-csv",
        subtitle: "下载版本 CSV，将单轮和多轮题目重新导入",
        aliases: ["多轮 CSV", "对话 CSV", "混合测试集", "CSV 再导入"],
      },
    ],
  },
  {
    title: "数据处理与项目助手",
    entries: [
      {
        slug: "processing",
        subtitle: "选择处理方式，审核候选并保存到草稿",
        aliases: ["题目清洗与生成", "数据处理", "处理数据与采用候选", "选对处理方式，把好结果保存到草稿"],
      },
      {
        slug: "assistant-trial",
        subtitle: "用对话查资料、准备题目，确认后写入草稿",
        aliases: ["项目助手（试用）", "项目助手", "在试用助手中预览候选并核对写入结果"],
      },
    ],
  },
  {
    title: "评测、对比与回归",
    entries: [
      {
        slug: "rules",
        subtitle: "选择本次评分器，决定如何判定通过",
        aliases: ["按需评分", "通过线", "通过条件", "只运行本次勾选的评分器", "只运行所选评分器", "只运行我选择的评分器"],
      },
      {
        slug: "report-guide",
        subtitle: "查看一次运行的回答和评分，排查缺分或下载明细",
        aliases: ["评测报告", "单次评测报告", "查评分理由、补测或下载结果", "读报告、补测与下载", "分清作答、收分和通过，再决定要不要重跑"],
      },
      {
        slug: "agent-compare",
        subtitle: "逐题比较两次运行的分数，导出所选范围",
        aliases: ["Agent 对比", "对比 Agent", "比较两次运行", "评分器筛选", "Agent 对比、评分器筛选和报告下载"],
      },
      {
        slug: "regression-guide",
        subtitle: "从报告收录题目，复测并追溯原题",
        aliases: ["回归测试", "回归测试集", "复测", "加入回归", "待改进", "必须保持", "验证主题"],
      },
    ],
  },
  {
    title: "被测应用接入",
    entries: [
      {
        slug: "dify",
        subtitle: "连接 Chatbot 或 Chatflow，试跑并查看节点",
        aliases: ["Dify", "Dify 接入", "Dify Chatbot", "Dify Chatflow", "Dify API Key", "连接 Dify 应用"],
      },
      {
        slug: "langchain-tools",
        subtitle: "连接 Agent Server，试跑并查看工具调用",
        aliases: ["LangChain", "LangGraph", "LangChain 接入", "LangGraph Agent Server", "LangChain 工具调用", "Assistant ID", "model tools model", "档案工具演示"],
      },
      {
        slug: "connections",
        subtitle: "设置多轮、超时和并发，排查连接故障",
        aliases: ["服务连接", "运行参数", "被测应用高级设置", "学院会话式 HTTP"],
      },
    ],
  },
  {
    title: "Langfuse 连接与评测",
    entries: [
      {
        slug: "langfuse-connection",
        subtitle: "绑定评分项目，检查或更换项目密钥",
        aliases: ["Langfuse", "Langfuse 连接", "Langfuse 接入", "Public Key", "Secret Key"],
      },
      {
        slug: "scoring-setup",
        subtitle: "为可选评分器配置触发规则，用一题验证",
        aliases: ["配置按需规则", "规则填写值", "评分器配置", "变量映射", "Variable mapping"],
      },
      {
        slug: "external-data",
        subtitle: "把本地版本同步出去，或绑定已有的外部数据集",
        aliases: ["Langfuse 数据集", "同步数据集", "绑定数据集", "同步与绑定外部数据集", "同步本地版本，或绑定 Langfuse 已有的数据集"],
      },
      {
        slug: "remote-trigger",
        subtitle: "配置远程触发，从外部实验查看对应运行",
        aliases: ["远程触发评测", "Webhook", "从外部触发评测", "让 Langfuse 启动一次已绑定数据集的评测"],
      },
    ],
  },
  {
    title: "团队管理",
    entries: [
      {
        slug: "team-members",
        subtitle: "创建项目、邀请同事、调整成员权限",
        aliases: ["邀请成员", "创建项目", "成员管理", "加入项目，邀请成员并分配权限"],
      },
      {
        slug: "model-connections",
        subtitle: "管理供应商、密钥和团队可用的模型",
        aliases: ["多模型连接", "模型连接", "配置团队共用模型", "多把 Key", "默认模型"],
      },
    ],
  },
] as const;

export type GuideSlug = (typeof guideGroups)[number]["entries"][number]["slug"];

export const commonQuestions: {
  label: string;
  slug: GuideSlug;
  section: string;
  keywords: string[];
}[] = [
  {
    label: "选了两题，为什么只加了一题？",
    slug: "draft-selection",
    section: "draft-add",
    keywords: ["怎么只加了一条", "重复", "去重", "已选", "本次新增"],
  },
  {
    label: "已有回答，为什么还没出分？",
    slug: "report-guide",
    section: "rp-action",
    keywords: ["没出分", "没有评分", "有回答没分", "等待评分", "补分", "待核对"],
  },
  {
    label: "怎么只运行一个评分器？",
    slug: "rules",
    section: "r-identify",
    keywords: ["按需评分", "只跑一个", "找不到评分器", "单个评分器", "选评", "评分设置"],
  },
  {
    label: "普通评测里找不到回归运行，去哪里看？",
    slug: "regression-guide",
    section: "run",
    keywords: ["回归运行在哪", "回归记录", "运行记录", "找不到回归", "回归集查看"],
  },
  {
    label: "怎样导出两次 Agent 的逐题对比？",
    slug: "agent-compare",
    section: "compare-export",
    keywords: ["导出对比", "对比文件", "对比 CSV", "离线报告"],
  },
  {
    label: "同事看得到的按钮，我为什么看不到？",
    slug: "permissions",
    section: "perm-roles",
    keywords: ["权限", "没有按钮", "管理权限"],
  },
  {
    label: "文件里的问题和答案反了怎么办？",
    slug: "import-data",
    section: "import-steps",
    keywords: ["导入", "字段选错", "问题和答案反了", "映射", "列选反"],
  },
  {
    label: "保存了草稿，为什么评测还在用旧答案？",
    slug: "versions",
    section: "version-publish",
    keywords: ["怎么发布", "版本不对", "没更新", "保存了怎么找不到"],
  },
  {
    label: "误删了测试集版本，在哪里恢复？",
    slug: "versions",
    section: "version-trash",
    keywords: ["误删", "回收站", "恢复版本"],
  },
  {
    label: "数据处理只完成了一部分，怎么继续？",
    slug: "processing",
    section: "pr-recover",
    keywords: ["部分完成", "继续处理", "任务中断"],
  },
  {
    label: "有多个供应商或多把 Key，怎么设置？",
    slug: "model-connections",
    section: "model-service",
    keywords: ["多供应商", "多个供应商", "多个key", "多个 key", "多把密钥", "多模型", "默认模型"],
  },
  {
    label: "怎么让助手聊天和改写题目用不同的模型？",
    slug: "assistant-trial",
    section: "ast-model",
    keywords: ["切换模型", "换模型", "助手模型", "处理模型"],
  },
  {
    label: "怎样填写或粘贴嵌套的 Metadata？",
    slug: "draft-selection",
    section: "draft-metadata",
    keywords: ["嵌套字段", "元数据", "粘贴json", "粘贴 json", "粘贴列表", "粘贴对象"],
  },
  {
    label: "文件在「未整理」里，怎么移到另一个集合？",
    slug: "material-library",
    section: "library-move",
    keywords: ["移动文件", "整理文件", "转移文件", "换集合"],
  },
  {
    label: "上传的文档怎样作为助手背景，怎样用于选题？",
    slug: "assistant-trial",
    section: "ast-materials",
    keywords: ["背景文档", "附件", "参考文件", "助手上传"],
  },
  {
    label: "单轮能答，为什么带追问的题被跳过？",
    slug: "connections",
    section: "cn-app-options",
    keywords: ["多轮跳过", "支持多轮", "追问被跳过", "并发数", "应用超时"],
  },
  {
    label: "工具执行成功，为什么看不到输入或返回值？",
    slug: "langchain-tools",
    section: "lc-publish",
    keywords: ["工具输入", "工具输出", "工具入参", "工具回执", "工具返回值", "公开字段"],
  },
  {
    label: "如何收回项目权限或撤销发错的邀请？",
    slug: "team-members",
    section: "perm-manage",
    keywords: ["撤销邀请", "移除成员", "变更角色", "成员已移除"],
  },
  {
    label: "怎么找出新版本答得更差的题？",
    slug: "agent-compare",
    section: "compare-changes",
    keywords: ["退步题", "哪些题退步", "找退步", "比较两个 Agent"],
  },
  {
    label: "已有单轮和多轮题，CSV 怎么导回来？",
    slug: "chat-csv",
    section: "chat-import",
    keywords: ["CSV 格式", "重新导入 CSV", "多轮题文件", "导回测试集"],
  },
  {
    label: "管理员在哪里配置评分器触发规则？",
    slug: "scoring-setup",
    section: "r-prepare",
    keywords: ["按需规则", "触发条件", "配置评分器", "Attach evaluators"],
  },
  {
    label: "在哪里邀请项目成员？",
    slug: "team-members",
    section: "team-invite",
    keywords: ["邀请同事", "邀请链接", "添加成员"],
  },
  {
    label: "外部数据集和本地版本应该从哪里开始？",
    slug: "external-data",
    section: "xd-choose",
    keywords: ["外部绑定", "本地同步", "同步还是绑定"],
  },
  {
    label: "登录后看不到项目怎么办？",
    slug: "permissions",
    section: "perm-troubleshoot",
    keywords: ["看不到项目", "项目不见了"],
  },
];
