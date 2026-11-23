import { access, readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Marked, type Token, type Tokens } from "marked";
import type { Plugin } from "vite";
import type { Guide, GuideSection } from "./src/help/types.ts";

const localImage = /^\/help-assets\/[a-z0-9-]+\.(?:png|webp)$/;
const publicLink =
  /^(?:\/help(?:\/[-a-z0-9]+)?(?:#[-a-z0-9]+)?$|\/help-assets\/practice\.csv$|https:\/\/)/;
const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!,
  );

// Only repository-owned Markdown enters the manual. Reject raw HTML and unsafe destinations at build time.
const markdown = new Marked({
  walkTokens(token) {
    if (token.type === "link" || token.type === "image") {
      token.href = token.href
        .replace(/^\.\/([a-z0-9-]+)\.md(?=#|$)/, "/help/$1")
        .replace(/^\.\.\/\.\.\/\.\.\/public\/help-assets\//, "/help-assets/");
    }
    if (
      token.type === "html" ||
      (token.type === "image" && !localImage.test(token.href)) ||
      (token.type === "link" && !publicLink.test(token.href))
    )
      throw new Error("Unsupported help markup: " + token.raw);
  },
  renderer: {
    link(token: Tokens.Link) {
      if (token.href !== "/help-assets/practice.csv") return false;
      return (
        '<a href="' +
        escape(token.href) +
        '" download>' +
        this.parser.parseInline(token.tokens) +
        "</a>"
      );
    },
    paragraph(token: Tokens.Paragraph) {
      const first = token.tokens[0];
      if (token.tokens.length === 1 && first?.type === "link")
        return '<p class="help-action">' + this.parser.parseInline(token.tokens) + "</p>";
      if (token.tokens.length !== 1 || first?.type !== "image") return false;
      if (!first.text || !first.title)
        throw new Error("Help images need alt text and a caption: " + first.href);
      return (
        '<figure><button type="button" data-help-image aria-label="放大图片 · ' +
        escape(first.text) +
        '"><img loading="lazy" decoding="async" src="' +
        escape(first.href) +
        '" alt="' +
        escape(first.text) +
        '"></button><figcaption>' +
        escape(first.title) +
        "</figcaption></figure>"
      );
    },
  },
});
function compileGuide(slug: string, raw: string): Guide {
  const tokens = markdown.lexer(raw);
  const heading = tokens.shift();
  if (heading?.type !== "heading" || heading.depth !== 1) throw new Error(slug + " needs a title");
  let section: GuideSection | undefined;
  let buffer: Token[] = [];
  let intro = "";
  const sections: GuideSection[] = [];
  function flush() {
    const source = buffer.map((t) => t.raw).join("");
    const html = markdown.parse(source, { async: false });
    if (section) {
      section.html = html;
      section.text = source
        .replace(/!\[[^\]]*\]\([^\n]*\)/g, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[#*`|\s]+/g, " ")
        .trim();
    } else intro = html;
    buffer = [];
  }
  for (const token of tokens) {
    if (token.type === "heading" && token.depth === 2) {
      flush();
      const match = /^(.+?)\s+\{#([a-z][a-z0-9-]*)\}$/.exec(token.text);
      if (!match || sections.some((s) => s.id === match[2]))
        throw new Error(slug + " has an invalid section: " + token.text);
      section = { title: match[1]!, id: match[2]!, html: "", text: "" };
      sections.push(section);
    } else buffer.push(token);
  }
  flush();
  if (!intro || !sections.length) throw new Error(slug + " needs an introduction and sections");
  return { slug, title: heading.text, intro, sections };
}

export function helpMarkdown(): Plugin {
  const moduleId = "virtual:langset-help";
  let articles: string;
  let build: boolean;
  return {
    name: "langset-help-markdown",
    configResolved(config) {
      articles = resolve(config.root, "src/help/articles");
      build = config.command === "build";
    },
    configureServer(server) {
      server.watcher.on("all", (event, file) => {
        if (!["add", "change", "unlink"].includes(event) || dirname(resolve(file)) !== articles)
          return;
        const module = server.moduleGraph.getModuleById("\0" + moduleId);
        if (module) server.moduleGraph.invalidateModule(module);
        server.ws.send({ type: "full-reload" });
      });
    },
    resolveId(id) {
      return id === moduleId ? "\0" + moduleId : undefined;
    },
    async load(id) {
      if (id !== "\0" + moduleId) return;
      if (build) this.addWatchFile(articles);
      const files = (await readdir(articles)).filter((name) => name.endsWith(".md")).sort();
      const guides = await Promise.all(
        files.map(async (name) => {
          const path = resolve(articles, name);
          if (build) this.addWatchFile(path);
          return compileGuide(name.slice(0, -3), await readFile(path, "utf8"));
        }),
      );
      for (const guide of guides) {
        for (const html of [guide.intro, ...guide.sections.map((section) => section.html)]) {
          for (const match of html.matchAll(/(?:src|href)="(\/help-assets\/[^"]+)"/g)) {
            await access(resolve(articles, "../../../public", match[1]!.slice(1)));
          }
          for (const match of html.matchAll(/href="\/help\/([a-z0-9-]+)(?:#([a-z0-9-]+))?"/g)) {
            const destination = guides.find((item) => item.slug === match[1]);
            if (
              !destination ||
              (match[2] && !destination.sections.some((item) => item.id === match[2]))
            ) {
              throw new Error(guide.slug + " contains a broken link: " + match[0]);
            }
          }
        }
      }
      return "export default " + JSON.stringify(guides);
    },
  };
}
