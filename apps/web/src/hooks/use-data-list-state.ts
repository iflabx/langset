import { useState, type Dispatch, type SetStateAction } from "react";
// Store only list controls, never row content or selection; isolate by account and project.
const lists = new Map<string, unknown>();
export function useDataListState<T>(
  scope: string,
  field: string,
  initial: T,
): [T, Dispatch<SetStateAction<T>>] {
  const key = scope + ":" + field;
  const [value, setValue] = useState<T>(() => (lists.get(key) as T | undefined) ?? initial);
  const [previous, setPrevious] = useState(key);
  if (previous !== key) {
    setPrevious(key);
    setValue((lists.get(key) as T | undefined) ?? initial);
  }
  return [
    value,
    (next) =>
      setValue((old) => {
        const result = typeof next === "function" ? (next as (value: T) => T)(old) : next;
        lists.set(key, result);
        return result;
      }),
  ];
}
