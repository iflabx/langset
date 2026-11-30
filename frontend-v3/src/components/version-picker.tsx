import {
  Command,
  CommandInput,
  CommandList,
  CommandItem,
  CommandEmpty,
} from "@/components/ui/command";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ErrorBlock } from "@/components/state-view";
import { Button } from "@/components/ui/button";
import { useListSearch } from "@/hooks/use-list-search";
import { request } from "@/services/workspace";

const versionPageSize = 20;
export type PublishedVersionOption = {
  testSetId: string;
  versionId: string;
  name: string;
  label: string;
  count: number;
};

export function VersionPicker({
  projectId,
  value,
  onChange,
  ordinaryOnly = false,
}: {
  projectId: string;
  value: PublishedVersionOption | undefined;
  onChange: (version: PublishedVersionOption | undefined) => void;
  ordinaryOnly?: boolean;
}) {
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const search = useListSearch(setPage);
  const versions = useQuery({
    queryKey: ["evaluation-versions", projectId, search.committedSearch, page, ordinaryOnly],
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({
        search: search.committedSearch,
        offset: String((page - 1) * versionPageSize),
      });
      if (ordinaryOnly) query.set("kind", "ordinary");
      return request<{ items: PublishedVersionOption[]; total: number }>(
        "/api/projects/" + encodeURIComponent(projectId) + "/evaluation-versions?" + query,
        { signal },
      );
    },
    retry: false,
  });
  const choices = versions.data?.items ?? [];
  return (
    <div className="space-y-2 text-sm">
      <span id="new-evaluation-version">已发布版本</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-labelledby="new-evaluation-version"
            className="w-full justify-between font-normal"
          >
            {value
              ? value.name + " · " + value.label + " · " + value.count + " 条"
              : "搜索并选择测试集版本"}
            <span aria-hidden>⌄</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
          <Command shouldFilter={false}>
            <CommandInput
              placeholder="搜索测试集或版本"
              value={search.search}
              onValueChange={search.setSearch}
              maxLength={200}
              onCompositionStart={search.inputProps.onCompositionStart}
              onCompositionEnd={search.inputProps.onCompositionEnd}
            />
            <CommandList>
              <CommandEmpty>
                {versions.isPending
                  ? "正在读取版本…"
                  : versions.isError
                    ? "版本读取失败，请重试"
                    : "没有匹配的已发布版本"}
              </CommandEmpty>
              {choices.map((item) => (
                <CommandItem
                  key={item.versionId}
                  value={item.versionId}
                  onSelect={() => {
                    onChange(item);
                    setOpen(false);
                  }}
                >
                  {item.name} · {item.label} · {item.count} 条
                </CommandItem>
              ))}
            </CommandList>
          </Command>
          {(versions.data?.total ?? 0) > versionPageSize && (
            <div className="flex justify-between p-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                上一页
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={page * versionPageSize >= (versions.data?.total ?? 0)}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      {versions.isPending && (
        <p role="status" className="text-muted-foreground">
          正在读取已发布版本…
        </p>
      )}
      {versions.isSuccess && !choices.length && (
        <p className="text-muted-foreground">
          {search.committedSearch ? "没有符合条件的已发布版本。" : "暂无可用的已发布版本。"}
        </p>
      )}
      {versions.isError && (
        <ErrorBlock message="已发布版本暂时无法读取" onRetry={() => void versions.refetch()} />
      )}
    </div>
  );
}
