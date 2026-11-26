import { createFileRoute } from "@tanstack/react-router";
import { RegressionDraftPage } from "@/components/regression-workspace";
import { regressionSearch } from "@/lib/regression-navigation";

export const Route = createFileRoute("/projects/$projectId/regressions/drafts/$draftId")({
  validateSearch: regressionSearch,
  component: RegressionDraftRoute,
});
function RegressionDraftRoute() {
  const { projectId, draftId } = Route.useParams();
  const search = Route.useSearch();
  return (
    <RegressionDraftPage
      key={projectId + draftId}
      project={projectId}
      draftId={draftId}
      search={search}
    />
  );
}
