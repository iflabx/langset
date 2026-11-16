import { useEffect, useEffectEvent, useState, type Dispatch, type SetStateAction } from "react";

/** Keep typing immediate; commit one list query after IME composition and a short pause. */
export function useListSearch(
  resetPage: Dispatch<SetStateAction<number>>,
  initial = "",
  onCommit?: (value: string) => void,
) {
  const [committedSearch, setCommitted] = useState(initial);
  const input = useListSearchInput(committedSearch, (value) => {
    setCommitted(value);
    onCommit?.(value);
    resetPage(1);
  });
  return { ...input, committedSearch };
}

export function useListSearchInput(committedSearch: string, commit: (value: string) => void) {
  const [search, setValue] = useState(committedSearch);
  const [previous, setPrevious] = useState(committedSearch);
  if (committedSearch !== previous) {
    setPrevious(committedSearch);
    setValue(committedSearch);
  }
  const [composing, setComposing] = useState(false);
  function setSearch(value: string) {
    setValue(value);
    if (!value) commit("");
  }
  const commitOnIdle = useEffectEvent(commit);
  useEffect(() => {
    if (composing || search === committedSearch) return;
    const timer = window.setTimeout(() => commitOnIdle(search), 275);
    return () => window.clearTimeout(timer);
  }, [search, committedSearch, composing]);
  return {
    search,
    setSearch,
    inputProps: {
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => setSearch(event.target.value),
      onCompositionStart: () => setComposing(true),
      onCompositionEnd: (event: React.CompositionEvent<HTMLInputElement>) => {
        setValue(event.currentTarget.value);
        setComposing(false);
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter" && !composing && !event.nativeEvent.isComposing) commit(search);
      },
    },
  };
}
