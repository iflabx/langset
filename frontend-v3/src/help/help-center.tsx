import { memo, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Link, useMatch, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Activity,
  ArrowLeft,
  BookOpen,
  GitCompareArrows,
  RotateCcw,
  Check,
  ChevronRight,
  ClipboardList,
  Copy,
  FileInput,
  List,
  Search,
} from "lucide-react";
import articles from "virtual:langset-help";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { commonQuestions, guideGroups } from "./navigation";
import { ScoreRuleValues } from "./score-rule-values";
import "./help.css";

declare module "@tanstack/react-router" {
  interface HistoryState {
    helpReturnTo?: string | undefined;
  }
}

const startPoints = [
  {
    slug: "import-data",
    title: "把文件做成测试集",
    detail: "从两行练习数据开始，核对字段、选题并发布版本。",
    icon: FileInput,
  },
  {
    slug: "quick",
    title: "用现有测试集跑一题",
    detail: "选择被测应用，找到实际回答和单题评分理由。",
    icon: ClipboardList,
  },
  {
    slug: "agent-compare",
    title: "比较两次评测",
    detail: "选定基准，找出退步或缺分的题，导出逐题结果。",
    icon: GitCompareArrows,
  },
  {
    slug: "regression-guide",
    title: "把未达标的题留给下次复测",
    detail: "从报告收录原题和验收要求，下一版回来验证。",
    icon: RotateCcw,
  },
];
const homeSections = [
  { id: "start", title: "从这里开始" },
  { id: "questions", title: "常见问题" },
  { id: "browse", title: "按功能查找" },
];

function productUrl(value: string | undefined) {
  if (!value) return;
  try {
    const url = new URL(value, window.location.origin);
    if (
      url.origin === window.location.origin &&
      /^(?:\/$|\/(?:projects|evaluations|settings)(?:\/|$))/.test(url.pathname)
    )
      return url.pathname + url.search + url.hash;
  } catch {
    /* A shared or external link has no product context. */
  }
  return undefined;
}

type Destination = { slug: string; section?: string | undefined };
type SearchHit = Destination & { title: string; context: string; preview: string; rank: number };
const directory = guideGroups.map((group) => ({
  title: group.title,
  entries: group.entries.map((entry) => {
    const article = articles.find((article) => article.slug === entry.slug);
    if (!article) throw new Error("Missing help article: " + entry.slug);
    return { ...entry, title: article.title };
  }),
}));
const entriesBySlug = new Map(
  directory.flatMap((group) =>
    group.entries.map((entry) => [entry.slug as string, entry] as const),
  ),
);
function searchGuides(value: string): SearchHit[] {
  const term = value.trim().toLocaleLowerCase();
  if (!term) return [];
  const hits: SearchHit[] = [];
  for (const guide of articles) {
    const entry = entriesBySlug.get(guide.slug);
    if (
      entry &&
      [entry.title, entry.subtitle, ...entry.aliases].some((text) =>
        text.toLocaleLowerCase().includes(term),
      )
    ) {
      hits.push({
        slug: guide.slug,
        title: entry.title,
        context: "文章",
        preview: entry.subtitle,
        rank: [entry.title, ...entry.aliases].some((name) => name.toLocaleLowerCase() === term) ? 6 : 3,
      });
    }
    for (const section of guide.sections) {
      const alias = commonQuestions.find(
        (q) =>
          q.slug === guide.slug &&
          q.section === section.id &&
          (q.label.includes(term) || q.keywords.some((word) => word.toLowerCase().includes(term))),
      );
      const index = section.text.toLocaleLowerCase().indexOf(term);
      const headingMatches = section.title.toLocaleLowerCase().includes(term);
      if (!alias && !headingMatches && index < 0) continue;
      const from = Math.max(0, index - 18);
      hits.push({
        slug: guide.slug,
        section: section.id,
        title: section.title,
        context: guide.title,
        preview: alias?.label ?? (from ? "…" : "") + section.text.slice(from, from + 70),
        rank: alias ? 5 : headingMatches ? 4 : 1,
      });
    }
  }
  return hits.sort((a, b) => b.rank - a.rank).slice(0, 16);
}

const GuideBody = memo(function GuideBody({
  html,
  className,
}: {
  html: string;
  className: string;
}) {
  return <div className={className} dangerouslySetInnerHTML={{ __html: html }} />;
});

export function HelpCenter() {
  const match = useMatch({ from: "/help/$article", shouldThrow: false });
  const slug = match?.params.article;
  const guide = articles.find((item) => item.slug === slug);
  const navigate = useNavigate();
  const location = useRouterState({ select: (state) => state.location });
  const [returnTo] = useState(
    () => productUrl(location.state.helpReturnTo) ?? productUrl(document.referrer) ?? "/",
  );
  const state = { helpReturnTo: returnTo };
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [mobileNav, setMobileNav] = useState(false);
  const [mobileToc, setMobileToc] = useState(false);
  const [image, setImage] = useState<{ src: string; alt: string; caption: string }>();
  const imageButton = useRef<HTMLElement | undefined>(undefined);
  const [copied, setCopied] = useState<"ok" | "manual">();
  const [active, setActive] = useState("");
  const sections = guide?.sections ?? (slug ? [] : homeSections);
  const group = directory.find((item) => item.entries.some((entry) => entry.slug === slug));
  const desktopNav = useRef<HTMLElement>(null);
  const mobilePanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    for (const panel of [desktopNav.current, mobilePanel.current]) {
      const selected = panel?.querySelector('a[aria-current="page"]');
      if (!panel?.clientHeight || !selected) continue;
      const bounds = panel.getBoundingClientRect();
      const row = selected.getBoundingClientRect();
      if (row.bottom > bounds.bottom) panel.scrollTop += row.bottom - bounds.bottom + 4;
      else if (row.top < bounds.top) panel.scrollTop += row.top - bounds.top - 4;
    }
  }, [slug, mobileNav]);
  const results = useMemo(() => searchGuides(query), [query]);
  const hash = location.hash;
  const hrefState = { state };
  const searchButton = useRef<HTMLButtonElement>(null);
  const openSearch = () => {
    setQuery("");
    setSearchOpen(true);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuery("");
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    setMobileNav(false);
    setMobileToc(false);
    setSearchOpen(false);
    setCopied(undefined);
    setImage(undefined);
    document.title = (guide?.title ?? (slug ? "文章未找到" : "帮助文档")) + " · LangSet";
    const frame = requestAnimationFrame(() => {
      if (hash) document.getElementById(hash)?.scrollIntoView();
      else window.scrollTo(0, 0);
    });
    return () => cancelAnimationFrame(frame);
  }, [slug, guide, hash]);
  useEffect(() => {
    const headings = sections
      .map((s) => document.getElementById(s.id))
      .filter((e): e is HTMLElement => Boolean(e));
    function update() {
      let current = headings[0];
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top > 145) break;
        current = heading;
      }
      const pageBottom =
        window.scrollY > 0 &&
        Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight;
      setActive((pageBottom ? headings.at(-1) : current)?.id ?? "");
    }
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, [guide, slug]);
  const follow = ({ slug: next, section }: Destination) => {
    setSearchOpen(false);
    setMobileNav(false);
    setMobileToc(false);
    void navigate({ to: "/help/$article", params: { article: next }, hash: section ?? "", state });
  };
  function articleClick(event: MouseEvent<HTMLElement>) {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("button[data-help-image]");
    const pic = button?.querySelector("img");
    if (button && pic) {
      imageButton.current = button;
      setImage({
        src: pic.src,
        alt: pic.alt,
        caption: button.closest("figure")?.querySelector("figcaption")?.textContent ?? pic.alt,
      });
      return;
    }
    const a = event.target.closest<HTMLAnchorElement>("a[href]");
    if (
      a &&
      a.origin === window.location.origin &&
      a.pathname.startsWith("/help/") &&
      event.button === 0 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      follow({ slug: a.pathname.slice(6), section: a.hash.slice(1) });
    }
  }
  function topicLink(destination: Destination, label: string) {
    return (
      <Link
        to="/help/$article"
        params={{ article: destination.slug }}
        hash={destination.section ?? ""}
        {...hrefState}
        onClick={() => {
          setMobileNav(false);
          setMobileToc(false);
          setSearchOpen(false);
        }}
      >
        {label}
      </Link>
    );
  }
  function contents() {
    return (
      <nav aria-label="章节目录">
        <Link
          to="/help"
          {...hrefState}
          activeOptions={{ exact: true }}
          className={!slug ? "help-current" : ""}
          onClick={() => setMobileNav(false)}
        >
          帮助首页
        </Link>
        {directory.map((g) => (
          <section key={g.title} className="help-nav-group">
            <h2>{g.title}</h2>
            {g.entries.map(({ slug: id, title, subtitle }) => (
              <Link
                key={id}
                to="/help/$article"
                params={{ article: id }}
                {...hrefState}
                aria-label={title}
                aria-description={subtitle}
                aria-current={id === slug ? "page" : undefined}
                className={id === slug ? "help-current" : ""}
                onClick={() => setMobileNav(false)}
              >
                <span className="help-nav-title">{title}</span>
                <span className="help-nav-subtitle">{subtitle}</span>
              </Link>
            ))}
          </section>
        ))}
      </nav>
    );
  }
  function onPage() {
    return (
      <nav aria-label="文章小节">
        {sections.map((s) => (
          <a
            key={s.id}
            href={"#" + s.id}
            aria-current={active === s.id ? "location" : undefined}
            onClick={() => setMobileToc(false)}
          >
            {s.title}
          </a>
        ))}
      </nav>
    );
  }
  return (
    <div className="help-site">
      <a href="#help-reading" className="help-skip">
        跳到正文
      </a>
      <header className="help-top">
        <div className="help-bar">
          <Link to="/help" {...hrefState} className="help-brand">
            <span>
              <Activity size={19} />
            </span>
            <b>LangSet</b>
            <i />
            帮助文档
          </Link>
          <button
            type="button"
            className="help-search-button"
            onClick={openSearch}
            ref={searchButton}
          >
            <Search size={16} />
            <span>搜索帮助文档</span>
            <kbd>Ctrl K</kbd>
          </button>
          <a href={returnTo} className="help-return">
            <ArrowLeft size={15} />
            返回 LangSet
          </a>
        </div>
      </header>
      <div className="help-body">
        <aside ref={desktopNav} className="help-sidebar">
          {contents()}
        </aside>
        <main id="help-reading" className="help-reading">
          <div className="help-mobile-tools">
            <button
              className="help-mobile-nav-trigger"
              aria-expanded={mobileNav}
              onClick={() => {
                setMobileNav(!mobileNav);
                setMobileToc(false);
              }}
            >
              <BookOpen size={16} />
              文档目录
            </button>
            {sections.length > 0 && (
              <button
                aria-expanded={mobileToc}
                onClick={() => {
                  setMobileToc(!mobileToc);
                  setMobileNav(false);
                }}
              >
                <List size={16} />
                本页目录
              </button>
            )}
          </div>
          {mobileNav && (
            <div ref={mobilePanel} className="help-mobile-panel help-nav-panel">
              {contents()}
            </div>
          )}
          {mobileToc && <div className="help-mobile-panel">{onPage()}</div>}
          {!slug ? (
            <>
              <p className="help-crumb">使用指南</p>
              <h1>LangSet 帮助文档</h1>
              <p className="help-intro">
                第一次使用？先{topicLink({ slug: "workspace", section: "workspace-start" }, "找到项目里的常用功能")}，按手头的任务选择入口。
              </p>
              <h2 id="start">从这里开始</h2>
              <div className="help-start">
                {startPoints.map(({ slug: id, title, detail, icon: Icon }) => (
                  <Link key={id} to="/help/$article" params={{ article: id }} {...hrefState}>
                    <Icon size={21} />
                    <span>
                      <b>{title}</b>
                      <small>{detail}</small>
                    </span>
                    <ChevronRight size={16} />
                  </Link>
                ))}
              </div>
              <p className="help-intro">
                还没有可作答的应用？按你的应用选择{topicLink({ slug: "dify" }, "接入 Dify")}或{topicLink({ slug: "langchain-tools" }, "接入 LangChain")}。
              </p>
              <h2 id="questions">常见问题</h2>
              <ul className="help-questions">
                {commonQuestions.slice(0, 6).map((q) => (
                  <li key={q.section}>
                    {topicLink(q, q.label)}
                  </li>
                ))}
              </ul>
              <details className="help-more-questions">
                <summary>更多常见问题（{commonQuestions.length - 6}）</summary>
                <ul className="help-questions">
                  {commonQuestions.slice(6).map((q) => (
                    <li key={q.section}>{topicLink(q, q.label)}</li>
                  ))}
                </ul>
              </details>
              <h2 id="browse">按功能查找</h2>
              <div className="help-topics">
                {directory.map((g) => (
                  <section key={g.title}>
                    <h3>{g.title}</h3>
                    {g.entries.map(({ slug: id, title: label }) => (
                      <p key={id}>{topicLink({ slug: id }, label)}</p>
                    ))}
                  </section>
                ))}
              </div>
            </>
          ) : guide ? (
            <>
              <p className="help-crumb">
                <Link to="/help" {...hrefState}>
                  帮助文档
                </Link>
                <ChevronRight size={13} />
                {group?.title}
              </p>
              <article onClick={articleClick}>
                <h1>{guide.title}</h1>
                <GuideBody className="help-intro" html={guide.intro} />
                {guide.sections.map((s) => (
                  <section key={guide.slug + ":" + s.id} className="help-section">
                    <h2 id={s.id}>{s.title}</h2>
                    <GuideBody className="help-prose" html={s.html} />
{guide.slug === "scoring-setup" && s.id === "rule-values" && <ScoreRuleValues />}
                  </section>
                ))}
              </article>
              <div className="help-foot">
                <Link to="/help" {...hrefState}>
                  返回帮助首页
                </Link>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(window.location.href);
                      setCopied("ok");
                    } catch {
                      setCopied("manual");
                    }
                  }}
                >
                  {copied === "ok" ? <Check size={14} /> : <Copy size={14} />}{" "}
                  {copied === "ok" ? "链接已复制" : "复制页面链接"}
                </button>
              </div>
              {copied === "manual" && (
                <label className="text-sm">
                  选中并复制此链接
                  <Input
                    readOnly
                    value={window.location.href}
                    onFocus={(e) => e.target.select()}
                    autoFocus
                  />
                </label>
              )}
            </>
          ) : (
            <>
              <p className="help-crumb">帮助文档</p>
              <h1>文章未找到</h1>
              <p>可以按功能名搜索，或从帮助首页选择教程。</p>
              <Link to="/help" {...hrefState}>
                打开帮助首页
              </Link>
            </>
          )}
        </main>
        {sections.length > 0 && (
          <aside className="help-toc">
            <b>本页目录</b>
            {onPage()}
          </aside>
        )}
      </div>
      <Dialog open={searchOpen} onOpenChange={setSearchOpen}>
        <DialogContent
          className="help-search-dialog"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            searchButton.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader>
            <DialogTitle>搜索帮助文档</DialogTitle>
            <DialogDescription>输入功能名、按钮文字或遇到的问题。</DialogDescription>
          </DialogHeader>
          <Input
            type="search"
            aria-label="搜索词"
            placeholder="例如：没出分、草稿保存、字段映射"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                document.querySelector<HTMLAnchorElement>(".help-search-results a")?.focus();
              }
            }}
          />
          <div className="help-search-results">
            {query.trim() ? (
              results.length ? (
                results.map((hit) => (
                  <Link
                    key={hit.slug + ":" + hit.section}
                    to="/help/$article"
                    params={{ article: hit.slug }}
                    hash={hit.section ?? ""}
                    {...hrefState}
                    onClick={() => setSearchOpen(false)}
                  >
                    <small>{hit.context}</small>
                    <b>{hit.title}</b>
                    {hit.preview && <span>{hit.preview}</span>}
                  </Link>
                ))
              ) : (
                <p role="status">没有找到相关内容。可换用按钮名或较短的关键词。</p>
              )
            ) : (
              commonQuestions
                .slice(0, 4)
                .map((q) => <div key={q.section}>{topicLink(q, q.label)}</div>)
            )}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(image)}
        onOpenChange={(open) => {
          if (!open) setImage(undefined);
        }}
      >
        <DialogContent
          className="help-image-dialog"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            imageButton.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader>
            <DialogTitle>查看原图</DialogTitle>
            <DialogDescription>{image?.caption}</DialogDescription>
          </DialogHeader>
          {image && (
            <div className="help-large-image" tabIndex={0} aria-label="原图，可滚动">
              <img src={image.src} alt={image.alt} />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
