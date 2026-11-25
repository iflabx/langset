import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { GripVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

export type RecordMode = "list" | "reading";

export function RecordModeControl({
  mode,
  onChange,
}: {
  mode: RecordMode;
  onChange: (mode: RecordMode) => void;
}) {
  return (
    <div
      role="group"
      aria-label="记录显示方式"
      className="inline-flex shrink-0 gap-1 rounded-md border bg-muted/40 p-0.5"
    >
      {(["list", "reading"] as const).map((value) => (
        <Button
          key={value}
          type="button"
          size="sm"
          variant={mode === value ? "outline" : "ghost"}
          className="h-7 px-3"
          aria-pressed={mode === value}
          onClick={() => onChange(value)}
        >
          {value === "list" ? "列表" : "阅读"}
        </Button>
      ))}
    </div>
  );
}

export function useRecordDetail<T>({
  rows,
  rowKey,
  offset,
  total,
  pageSize,
  onPageChange,
  pending,
  mode,
}: {
  rows: readonly T[];
  rowKey: (row: T) => string | number;
  offset: number;
  total: number;
  pageSize: number;
  onPageChange?: (page: number) => void;
  pending?: boolean;
  mode?: RecordMode;
}) {
  const [position, setPosition] = useState<number>();
  const lastRecordKey = useRef<string | number>(undefined);
  const trigger = useRef<HTMLElement | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const row = position === undefined || pending ? undefined : rows[position - offset];

  useEffect(() => {
    if (row !== undefined) lastRecordKey.current = rowKey(row);
  }, [row, rowKey]);

  function currentElement() {
    return [...(region.current?.querySelectorAll<HTMLElement>("[data-record-key]") ?? [])].find(
      (element) => element.dataset["recordKey"] === String(lastRecordKey.current),
    );
  }

  useEffect(() => {
    if (lastRecordKey.current !== undefined) currentElement()?.scrollIntoView({ block: "nearest" });
  }, [mode]);

  function move(delta: number) {
    if (position === undefined || row === undefined) return;
    const next = position + delta;
    const outsidePage = next < offset || next >= offset + rows.length;
    if (next < 0 || next >= total || (outsidePage && !onPageChange)) return;
    setPosition(next);
    if (outsidePage) onPageChange?.(Math.floor(next / pageSize) + 1);
  }

  return {
    row,
    position,
    region,
    open(index: number, event?: MouseEvent<HTMLElement> | { currentTarget: HTMLElement }) {
      const selected = rows[index];
      if (pending || selected === undefined) return;
      trigger.current = event?.currentTarget ?? null;
      lastRecordKey.current = rowKey(selected);
      setPosition(offset + index);
    },
    close: () => setPosition(undefined),
    navigation:
      position === undefined
        ? undefined
        : {
            position: position + 1,
            total,
            previous:
              row !== undefined && position > (onPageChange ? 0 : offset)
                ? () => move(-1)
                : undefined,
            next:
              row !== undefined && position + 1 < (onPageChange ? total : offset + rows.length)
                ? () => move(1)
                : undefined,
          },
    restoreFocus() {
      const current = currentElement();
      const target = current ?? (trigger.current?.isConnected ? trigger.current : region.current);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    },
  };
}

type Navigation = {
  position: number;
  total: number;
  previous?: (() => void) | undefined;
  next?: (() => void) | undefined;
};

const minSheetWidth = 384;
const defaultSheetWidth = 768;
const sheetEdgeGap = 16;

export function RecordDetailSheet({
  open,
  onClose,
  title,
  description,
  navigation,
  onRestoreFocus,
  widthPreferenceKey,
  initialWidth = defaultSheetWidth,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  navigation?: Navigation | undefined;
  onRestoreFocus?: (() => void) | undefined;
  widthPreferenceKey: string;
  initialWidth?: number;
  children: ReactNode;
}) {
  const [width, setWidth] = useState(initialWidth);
  const [viewportWidth, setViewportWidth] = useState(defaultSheetWidth + sheetEdgeGap);
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; width?: number } | null>(null);
  const maxWidth = Math.max(minSheetWidth, viewportWidth - sheetEdgeGap);
  const sheetWidth = Math.min(width, maxWidth);

  useLayoutEffect(() => {
    if (!open) return;
    try {
      const savedWidth = Number(window.localStorage.getItem(widthPreferenceKey));
      setWidth(Number.isSafeInteger(savedWidth) && savedWidth >= minSheetWidth ? savedWidth : initialWidth);
    } catch {
      // Keep the current width when browser settings block storage.
    }
    const updateViewport = () => setViewportWidth(window.innerWidth);
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => {
      drag.current = null;
      window.removeEventListener("resize", updateViewport);
    };
  }, [initialWidth, open, widthPreferenceKey]);

  function resize(nextWidth: number) {
    const adjustedWidth = Math.min(maxWidth, Math.max(minSheetWidth, Math.round(nextWidth)));
    setWidth(adjustedWidth);
    return adjustedWidth;
  }

  function rememberWidth(nextWidth: number) {
    try {
      window.localStorage.setItem(widthPreferenceKey, String(nextWidth));
    } catch {
      // Resizing still works for this page when storage is unavailable.
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <SheetContent
        className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:w-[var(--record-sheet-width)] sm:max-w-[calc(100%_-_1rem)]"
        style={{ "--record-sheet-width": `${sheetWidth}px` } as CSSProperties}
        onCloseAutoFocus={
          onRestoreFocus
            ? (event) => {
                event.preventDefault();
                onRestoreFocus();
              }
            : undefined
        }
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            window.getSelection()?.toString() ||
            (event.target instanceof Element &&
              event.target.closest(
                "input, textarea, select, [contenteditable=true], [role=combobox]",
              ))
          )
            return;
          const action =
            event.key === "ArrowLeft"
              ? navigation?.previous
              : event.key === "ArrowRight"
                ? navigation?.next
                : undefined;
          if (action) {
            event.preventDefault();
            action();
          }
        }}
      >
        <div
          role="separator"
          tabIndex={0}
          aria-label="调整抽屉宽度"
          aria-orientation="vertical"
          aria-valuemin={minSheetWidth}
          aria-valuemax={maxWidth}
          aria-valuenow={sheetWidth}
          className="absolute inset-y-0 left-0 z-10 hidden w-3 cursor-col-resize touch-none select-none items-center justify-center text-muted-foreground hover:bg-primary/10 hover:text-primary focus-visible:outline focus-visible:-outline-offset-1 sm:flex"
          onPointerDown={(event) => {
            if (event.button !== 0 || drag.current) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: sheetWidth };
          }}
          onPointerMove={(event) => {
            const active = drag.current;
            if (active?.pointerId === event.pointerId)
              active.width = resize(active.startWidth + active.startX - event.clientX);
          }}
          onLostPointerCapture={(event) => {
            const active = drag.current;
            if (active?.pointerId !== event.pointerId) return;
            drag.current = null;
            if (active.width !== undefined) rememberWidth(active.width);
          }}
          onKeyDown={(event) => {
            const widths: Record<string, number> = {
              ArrowLeft: sheetWidth + 32,
              ArrowRight: sheetWidth - 32,
              Home: minSheetWidth,
              End: maxWidth,
            };
            const nextWidth = widths[event.key];
            if (typeof nextWidth !== "number") return;
            event.preventDefault();
            rememberWidth(resize(nextWidth));
          }}
        >
          <GripVertical aria-hidden="true" className="size-3 shrink-0" />
        </div>
        <SheetHeader className="shrink-0 border-b px-4 py-4 pr-12 text-left sm:px-6 sm:pr-12">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <div
          key={navigation?.position}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6"
        >
          {children}
        </div>
        {navigation && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-t bg-card px-4 py-3 sm:px-6">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!navigation.previous}
              onClick={navigation.previous}
            >
              上一条
            </Button>
            <span className="text-xs text-muted-foreground" aria-live="polite">
              {navigation.position} / {navigation.total}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!navigation.next}
              onClick={navigation.next}
            >
              下一条
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function ReadingRecords<T>({
  rows,
  rowKey,
  label,
  offset,
  render,
  onOpen,
  selection,
  pending,
}: {
  rows: readonly T[];
  rowKey: (row: T) => string | number;
  label?: (row: T, index: number) => string;
  offset: number;
  render: (row: T, showMetadata: boolean) => ReactNode;
  onOpen: (index: number, event: MouseEvent<HTMLButtonElement>) => void;
  pending?: boolean;
  selection?: {
    checked: (row: T) => boolean;
    disabled?: (row: T) => boolean;
    toggle: (row: T, value: boolean) => void;
  };
}) {
  const [showMetadata, setShowMetadata] = useState(false);
  if (!rows.length)
    return <p className="px-4 py-8 text-center text-sm text-muted-foreground">没有匹配的记录。</p>;
  return (
    <Card className="min-w-0 divide-y">
      <label className="flex items-center gap-2 px-4 py-3 text-sm sm:px-6">
        <Checkbox
          checked={showMetadata}
          onCheckedChange={(value) => setShowMetadata(value === true)}
        />
        显示附加信息
      </label>
      {rows.map((row, index) => {
        const title = label?.(row, index) ?? `第 ${offset + index + 1} 条`;
        return (
          <article
            key={rowKey(row)}
            aria-label={title}
            className="min-w-0 space-y-4 px-4 py-5 text-sm sm:px-6"
          >
            <div className="flex items-center gap-3">
              {selection && (
                <Checkbox
                  aria-label={`选择${title}`}
                  checked={selection.checked(row)}
                  disabled={selection.disabled?.(row)}
                  onCheckedChange={(value) => selection.toggle(row, value === true)}
                />
              )}
              <h3 className="min-w-0 break-all font-semibold">{title}</h3>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="ml-auto shrink-0"
                data-record-key={rowKey(row)}
                disabled={pending}
                aria-label={`查看${title}详情`}
                onClick={(event) => onOpen(index, event)}
              >
                查看详情
              </Button>
            </div>
            {render(row, showMetadata)}
          </article>
        );
      })}
    </Card>
  );
}
