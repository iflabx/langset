import { useEffect, useState } from "react";
const lastTab = new Map<string, string>();
import { Link } from "@tanstack/react-router";
export function DataNavigation({
  projectId,
  active,
}: {
  projectId: string;
  active: "datasets" | "test-sets";
}) {
  const [position, setPosition] = useState(lastTab.get(projectId) ?? active);
  useEffect(() => {
    const timer = requestAnimationFrame(() => setPosition(active));
    lastTab.set(projectId, active);
    return () => cancelAnimationFrame(timer);
  }, [active, projectId]);
  return (
    <nav
      aria-label="数据管理"
      className="relative inline-grid h-9 grid-cols-2 items-center rounded-lg bg-muted/60 p-1 text-sm font-medium"
    >
      <span
        aria-hidden
        className="absolute bottom-1 left-1 top-1 w-[calc(50%-4px)] rounded-md bg-background shadow-sm transition-transform duration-200 motion-reduce:transition-none"
        style={{ transform: position === "test-sets" ? "translateX(100%)" : "translateX(0)" }}
      />
      <Link
        to="/projects/$projectId/datasets"
        params={{ projectId }}
        aria-current={active === "datasets" ? "page" : undefined}
        className="relative z-10 flex h-7 items-center justify-center rounded-md px-3 text-center focus-visible:outline-ring"
      >
        原始数据
      </Link>
      <Link
        to="/projects/$projectId/test-sets"
        params={{ projectId }}
        aria-current={active === "test-sets" ? "page" : undefined}
        className="relative z-10 flex h-7 items-center justify-center rounded-md px-3 text-center focus-visible:outline-ring"
      >
        测试集
      </Link>
    </nav>
  );
}
