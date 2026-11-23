import { BookOpen } from "lucide-react";
import type { GuideSlug } from "@/help/navigation";

/** A separate tab leaves unfinished forms and draft inputs in place. */
export function HelpLink({
  article,
  section,
  children,
}: {
  article: GuideSlug;
  section?: string;
  children: string;
}) {
  return (
    <a
      href={"/help/" + article + (section ? "#" + section : "")}
      target="_blank"
      rel="noopener"
      title="在新标签页打开帮助"
      className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
    >
      <BookOpen className="size-3.5 shrink-0" aria-hidden="true" />
      {children}
    </a>
  );
}
