import { createFileRoute } from "@tanstack/react-router";
import { RegressionVersionPage } from "@/components/regression-workspace";
import { regressionSearch } from "@/lib/regression-navigation";

export const Route = createFileRoute("/projects/$projectId/regressions/$testSetId")({
  validateSearch: regressionSearch,
  component: RegressionVersionRoute,
});
function RegressionVersionRoute() {
  const { projectId, testSetId } = Route.useParams();
  const search = Route.useSearch();
  return (
    <RegressionVersionPage
      key={projectId + testSetId + (search.version ?? "")}
      project={projectId}
      testSetId={testSetId}
      search={search}
    />
  );
}
