import { useState } from "react";
import { Checkbox } from "./ui/checkbox";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import type { MetricPair } from "@/lib/evaluation-comparison";
import type { ScoreGroupSummary } from "./evaluation-score-details";

export type DisplayMetric = MetricPair & {
  label: string;
  left?: ScoreGroupSummary | undefined;
  right?: ScoreGroupSummary | undefined;
};
export function MetricPicker({
  metrics,
  selected,
  onChange,
}: {
  metrics: DisplayMetric[];
  selected: DisplayMetric[];
  onChange: (keys: string[] | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const selectedKeys = new Set(selected.map((m) => m.key));
  const all = metrics.length === selected.length;
  function toggle(key: string) {
    if (selectedKeys.has(key)) selectedKeys.delete(key);
    else selectedKeys.add(key);
    onChange(selectedKeys.size === metrics.length ? null : [...selectedKeys]);
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          aria-label={"筛选评分器，已选 " + selected.length + " 项"}
        >
          <SlidersHorizontal aria-hidden />
          评分器
          <span className="font-normal text-muted-foreground">
            {all
              ? "全部 " + metrics.length + " 项"
              : selected.length + " / " + metrics.length}
          </span>
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="筛选评分器"
        className="w-80 max-w-[calc(100vw-2rem)] p-1"
      >
        <div className="flex items-center justify-between border-b px-2 py-1.5">
          <span className="text-sm font-medium">显示评分器</span>
          <Button
            size="sm"
            variant="ghost"
            disabled={all}
            onClick={() => {
              onChange(null);
              setOpen(false);
            }}
          >
            全选
          </Button>
        </div>
        <div className="max-h-72 overflow-y-auto py-1">
          {metrics.map((m) => (
            <div
              key={m.key}
              className="flex items-center gap-1 rounded-sm px-1 hover:bg-accent"
            >
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-2 text-sm">
                <Checkbox
                  checked={selectedKeys.has(m.key)}
                  aria-label={m.label}
                  disabled={selectedKeys.size === 1 && selectedKeys.has(m.key)}
                  onCheckedChange={() => toggle(m.key)}
                />
                <span className="min-w-0 break-words">{m.label}</span>
              </label>
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0 px-2 text-xs text-muted-foreground"
                aria-label={"只看" + m.label}
                onClick={() => {
                  onChange([m.key]);
                  setOpen(false);
                }}
              >
                只看
              </Button>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
