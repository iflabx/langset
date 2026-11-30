import { QueryCache, QueryClient } from "@tanstack/react-query";
import { canRetainReadResult } from "./workspace";

/** Retain successful reads during outages, but discard data rejected by the server. */
export function createWorkspaceQueryClient() {
  return new QueryClient({
    queryCache: new QueryCache({
      onError(error, query) {
        if (!canRetainReadResult(error)) {
          // Keep the error state; resetting/refetching here would start another request.
          query.setState({ data: undefined, dataUpdatedAt: 0 });
        }
      },
    }),
  });
}
