import { RecordValue } from "@/components/record-value";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Card, CardContent } from "@/components/ui/card";
import { useRecordDensity } from "@/components/record-density";
import type { UnifiedRecord } from "@/services/workspace";
import { RecordBody, RecordPreview, MetadataPreview } from "./record-content";
import {
  ReadingRecords,
  RecordDetailSheet,
  useRecordDetail,
  type RecordMode,
} from "./record-reader";

export function MaterialRecordTable({
  records,
  mode,
  page,
  pageSize,
  total,
  onPageChange,
  pending,
  error,
  onRetry,
  includeSourceFile = false,
  selection,
}: {
  records: UnifiedRecord[];
  mode: RecordMode;
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  pending: boolean;
  error: boolean;
  onRetry?: () => void;
  includeSourceFile?: boolean;
  selection?: {
    has: (record: UnifiedRecord) => boolean;
    toggle: (record: UnifiedRecord) => void;
    disabled?: boolean;
  };
}) {
  const { density } = useRecordDensity();
  const offset = (page - 1) * pageSize;
  const detail = useRecordDetail({
    rowKey: (record) => record.assetId + ":" + record.ordinal,
    rows: records,
    offset,
    total,
    pageSize,
    onPageChange,
    pending,
    mode,
  });
  const record = detail.row;
  const selectionControl = selection && {
    checked: selection.has,
    toggle: selection.toggle,
    disabled: () => selection.disabled ?? false,
  };

  return (
    <div ref={detail.region} tabIndex={-1}>
      {!records.length ? null : mode === "reading" ? (
        <ReadingRecords
          rows={records}
          rowKey={(row) => row.assetId + ":" + row.ordinal}
          offset={offset}
          label={(row) =>
            includeSourceFile
              ? row.sourceFile + " · 第 " + row.ordinal + " 条"
              : "第 " + row.ordinal + " 条"
          }
          onOpen={detail.open}
          {...(selectionControl ? { selection: selectionControl } : {})}
          render={(row, showMetadata) => (
            <RecordBody
              record={row}
              chatInput={row.chat?.input}
              source={row.sourceFile}
              showMetadata={showMetadata}
            />
          )}
        />
      ) : (
        <Card>
          <CardContent className="overflow-x-auto p-0">
            <table
              className={`material-record-table record-table-density-${density} w-full text-sm`}
            >
              <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                <tr>
                  {selection && (
                    <th className="w-10 px-4 py-2">
                      <span className="sr-only">选择记录</span>
                    </th>
                  )}
                  <th className="px-4 py-2 font-medium">序号</th>
                  {includeSourceFile && <th className="px-4 py-2 font-medium">来源文件</th>}
                  {["问题", "期望输出", "Metadata"].map((heading) => (
                    <th key={heading} className="px-4 py-2 font-medium">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {records.map((record, index) => (
                  <tr
                    key={`${record.assetId}-${record.ordinal}`}
                    className="border-t border-border"
                  >
                    {selection && (
                      <td className="px-4 py-2">
                        <Checkbox
                          aria-label={`选择 ${record.sourceFile} 第 ${record.ordinal} 条`}
                          checked={selection.has(record)}
                          disabled={selection.disabled}
                          onCheckedChange={() => selection.toggle(record)}
                        />
                      </td>
                    )}
                    <td className="px-4 py-2">
                      <Button
                        variant="link"
                        className="h-auto p-0 font-mono"
                        aria-label={`查看 ${record.sourceFile} 第 ${record.ordinal} 条记录`}
                        data-record-key={record.assetId + ":" + record.ordinal}
                        onClick={(event) => detail.open(index, event)}
                      >
                        {record.ordinal}
                      </Button>
                    </td>
                    {includeSourceFile && (
                      <td className="px-4 py-2">
                        <RecordCell value={record.sourceFile} />
                      </td>
                    )}
                    <td className="px-4 py-2">
                      <RecordPreview
                        text={record.chat ? JSON.stringify(record.chat.input) : record.question}
                        question
                      />
                    </td>
                    <td className="px-4 py-2">
                      <RecordPreview text={record.expectedOutput} />
                    </td>
                    <td className="px-4 py-2">
                      <MetadataPreview entries={record.metadata} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
      <RecordDetailSheet
        open={detail.position !== undefined}
        onClose={detail.close}
        title={record ? "记录 " + record.ordinal : "记录详情"}
        description={record?.sourceFile ?? "正在读取记录"}
        navigation={detail.navigation}
        onRestoreFocus={detail.restoreFocus}
        widthPreferenceKey="langset:material-record-width"
      >
        {record ? (
          <RecordBody record={record} chatInput={record.chat?.input} source={record.sourceFile} />
        ) : error ? (
          <div role="alert" className="space-y-2 text-sm">
            <p>读取记录失败。</p>
            <Button size="sm" variant="outline" onClick={onRetry}>
              重试
            </Button>
          </div>
        ) : (
          <p role="status">正在读取记录…</p>
        )}
      </RecordDetailSheet>
    </div>
  );
}

export function MetadataSummary({
  entries,
  structuredValues = false,
}: {
  entries: UnifiedRecord["metadata"];
  structuredValues?: boolean;
}) {
  const { density } = useRecordDensity();
  const visible = entries.slice(0, 2);
  const hidden = entries.slice(2);
  if (!entries.length)
    return <span className={`metadata-empty record-table-density-${density}`}>未填写</span>;
  return (
    <span className={`metadata-cell record-table-density-${density}`}>
      <span className="metadata-summary">
        {visible.map((entry, index) => (
          <span
            key={`${entry.key}-${index}`}
            className="metadata-tag"
            title={structuredValues ? undefined : `${entry.key}: ${entry.value}`}
          >
            <span className="metadata-tag-key">{entry.key}：</span>
            {structuredValues ? (
              <RecordValue
                className="metadata-tag-value"
                value={entry.value}
                empty="(空)"
                title={`${entry.key}: ${entry.value}`}
              />
            ) : (
              <span className="metadata-tag-value">{entry.value || "(空)"}</span>
            )}
          </span>
        ))}
        {hidden.length > 0 && (
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" className="metadata-more">
                +{hidden.length} 项
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="metadata-popover" aria-label="全部 Metadata">
              <h3>Metadata · {entries.length} 项</h3>
              <dl className="metadata-list">
                {entries.map((entry, index) => (
                  <div key={`${entry.key}-${index}`}>
                    <dt>{entry.key}</dt>
                    <dd>
                      {structuredValues ? (
                        <RecordValue value={entry.value} empty="(空)" />
                      ) : (
                        entry.value || "(空)"
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </PopoverContent>
          </Popover>
        )}
      </span>
    </span>
  );
}

function RecordCell({ value }: { value: string }) {
  return <span className="record-cell-content">{value || "未填写"}</span>;
}
