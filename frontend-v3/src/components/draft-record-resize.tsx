import { useEffect, useRef, useState, type RefObject } from "react";
import { GripVertical } from "lucide-react";

const minListWidth = 224;
const minEditorWidth = 340;
const separatorWidth = 16;
const defaultListRatio = 0.56;

export function DraftRecordResize({ layout }: { layout: RefObject<HTMLDivElement | null> }) {
  const preferredRatio = useRef<number | undefined>(undefined);
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | undefined>(undefined);
  const [width, setWidth] = useState(minListWidth);
  const [available, setAvailable] = useState(minListWidth + minEditorWidth);
  const maximum = Math.max(minListWidth, available - minEditorWidth);

  useEffect(() => {
    const element = layout.current;
    if (!element) return;
    const sync = () => {
      const usable = element.clientWidth - separatorWidth;
      const max = Math.max(minListWidth, usable - minEditorWidth);
      const next = Math.round(Math.max(minListWidth, Math.min(max, usable * (preferredRatio.current ?? defaultListRatio))));
      element.style.setProperty("--draft-list-width", next + "px");
      setAvailable(usable);
      setWidth(next);
    };
    const observer = new ResizeObserver(sync);
    sync();
    observer.observe(element);
    return () => {
      observer.disconnect();
      element.style.removeProperty("--draft-list-width");
    };
  }, [layout]);

  function resize(value: number) {
    const next = Math.round(Math.min(maximum, Math.max(minListWidth, value)));
    preferredRatio.current = next / available;
    layout.current?.style.setProperty("--draft-list-width", next + "px");
    setWidth(next);
  }

  return (
    <div
      className="draft-record-resize"
      role="separator"
      tabIndex={0}
      aria-label="调整编辑记录宽度"
      aria-orientation="vertical"
      aria-valuemin={minEditorWidth}
      aria-valuemax={Math.max(minEditorWidth, available - minListWidth)}
      aria-valuenow={Math.max(minEditorWidth, available - width)}
      aria-controls="draft-record-editor"
      title="拖动以调整宽度，也可使用左右方向键"
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
      }}
      onPointerMove={(event) => {
        const active = drag.current;
        if (active?.pointerId === event.pointerId) resize(active.startWidth + event.clientX - active.startX);
      }}
      onLostPointerCapture={() => { drag.current = undefined; }}
      onKeyDown={(event) => {
        const next = { ArrowLeft: width - 32, ArrowRight: width + 32, Home: maximum, End: minListWidth }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        resize(next);
      }}
    >
      <GripVertical size={14} aria-hidden />
    </div>
  );
}
