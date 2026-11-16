import { useEffect, useRef } from "react";

/** Server revisions invalidate a resource; they are not part of its cache identity. */
export function useRefreshOnChange(
  scope: string,
  revision: string,
  refresh: () => Promise<unknown>,
  initialReadPending: boolean,
) {
  const previous = useRef({ scope, revision });
  useEffect(() => {
    const last = previous.current;
    if (last.scope !== scope) {
      previous.current = { scope, revision };
      return;
    }
    // Refetch deduplicates an initial in-flight read. Keep the revision pending until it settles.
    if (initialReadPending || last.revision === revision) return;
    previous.current = { scope, revision };
    void refresh();
  }, [scope, revision, refresh, initialReadPending]);
}
