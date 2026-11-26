// Article titles come from the Markdown H1. Subtitles describe what readers can do there.
export const guideGroups = [
  {
    title: "入门指南",
    entries: [
      {
        slug: "permissions",
        subtitle: "登录账号、加入项目、分配权限",
        aliases: [
          "加入项目，邀请成员并分配权限",
          "账号、项目与成员权限",
          "接受邀请，找到项目，并判断该找谁开权限",
        ],
      },
      {
        slug: "workspace",
        subtitle: "找到资料、测试集、运行和回归结果",
        aliases: ["项目工作区导航", "从哪里开始", "切换项目", "文件和题目在哪里", "数据血缘", "在线成员"],
      },
      {
        slug: "quick",
        subtitle: "用已有测试集跑一道题，查看回答和评分",
        aliases: ["用已有测试集评测一道题", "用现有测试集跑一题", "用现有测试集跑第一题"],
      },
    ],
  },
  {
    title: "测试集管理",
    entries: [
      {
        slug: "material-library",
        subtitle: "查找原始记录、移动文件、交给助手",
        aliases: ["原始数据", "集合", "未整理", "文件详情", "整理资料", "全选跨页", "资料库"],
      },
      {
        slug: "import-data",
        subtitle: "把原始字段对应到问题和答案",
        aliases: ["上传文件与字段映射", "把一份问答文件导入成可选取的记录"],
      },
      {
        slug: "draft-selection",
        subtitle: "从资料选题、添加追问、填写 Metadata",
        aliases: [
          "预览选题，核对实际加入的题数",
          "选题与工作草稿",
          "选几道题加入草稿，并确认保存成功",
        ],
      },
      {
        slug: "versions",
        subtitle: "处理编辑冲突，发布或恢复版本",
        aliases: ["协作、版本与恢复", "解决草稿冲突，发布 v1，再从 v1 改出新版"],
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
    title: "评分与报告",
    entries: [
      {
        slug: "rules",
        subtitle: "选择这次由哪些评分器打分",
        aliases: ["只运行本次勾选的评分器", "只运行所选评分器", "只运行我选择的评分器"],
      },
      {
        slug: "report-guide",
        subtitle: "读单题评分、对比 Agent、导出报告",
        aliases: [
          "查评分理由、补测或下载结果",
          "读报告、补测与下载",
          "分清作答、收分和通过，再决定要不要重跑",
          "Agent 对比、评分器筛选和报告下载",
        ],
      },
      {
        slug: "regression-guide",
        subtitle: "收录问题、运行回归、追溯原题",
        aliases: ["回归测试集", "复测", "加入回归", "待改进", "必须保持", "验证主题"],
      },
    ],
  },
  {
    title: "数据处理",
    entries: [
      {
        slug: "processing",
        subtitle: "清洗、改写或扩充题目，保存结果",
        aliases: ["处理数据与采用候选", "选对处理方式，把好结果保存到草稿"],
      },
      {
        slug: "assistant-trial",
        subtitle: "让助手选题，确认后写入草稿",
        aliases: ["在试用助手中预览候选并核对写入结果"],
      },
    ],
  },
  {
    title: "Langfuse 与模型服务",
    entries: [
      {
        slug: "langfuse-connection",
        subtitle: "连接评分项目，检查和更换项目密钥",
        aliases: ["Langfuse", "Langfuse 连接", "Langfuse 接入", "Public Key", "Secret Key"],
      },
      {
        slug: "external-data",
        subtitle: "同步测试集版本或绑定外部数据集",
        aliases: ["同步与绑定外部数据集", "同步本地版本，或绑定 Langfuse 已有的数据集"],
      },
      {
        slug: "remote-trigger",
        subtitle: "从 Langfuse 实验发起评测",
        aliases: ["从外部触发评测", "让 Langfuse 启动一次已绑定数据集的评测"],
      },
      {
        slug: "model-connections",
        subtitle: "添加供应商，为助手和数据处理选默认模型",
        aliases: ["模型连接", "配置团队共用模型", "多把 Key", "默认模型"],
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
    slug: "report-guide",
    section: "compare-export",
    keywords: ["导出对比", "对比文件", "对比 CSV", "离线报告"],
  },
  {
    label: "同事看得到的按钮，我为什么看不到？",
    slug: "permissions",
    section: "perm-roles",
    keywords: ["权限", "没有按钮", "管理权限", "看不到项目"],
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
    slug: "permissions",
    section: "perm-manage",
    keywords: ["撤销邀请", "移除成员", "变更角色", "成员已移除"],
  },
];
