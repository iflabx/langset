// Short labels for the sidebar. The article and section titles come from Markdown.
export const guideGroups = [
  {
    title: "快速入门",
    entries: [
      ["permissions", "账号、项目与成员权限"],
      ["quick", "用现有测试集跑一题"],
    ],
  },
  {
    title: "数据管理",
    entries: [
      ["import-data", "上传文件与字段映射"],
      ["draft-selection", "选题与工作草稿"],
      ["versions", "协作、版本与恢复"],
    ],
  },
  {
    title: "数据处理",
    entries: [
      ["processing", "处理数据与采用候选"],
      ["assistant-trial", "项目助手（试用）"],
    ],
  },
  {
    title: "评测与连接",
    entries: [
      ["connections", "连接 Dify、Langfuse 与模型"],
      ["external-data", "同步与绑定外部数据集"],
      ["rules", "只运行所选评分器"],
      ["report-guide", "读报告、补测与下载"],
      ["remote-trigger", "从外部触发评测"],
    ],
  },
] as const;

export type GuideSlug = (typeof guideGroups)[number]["entries"][number][0];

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
];
