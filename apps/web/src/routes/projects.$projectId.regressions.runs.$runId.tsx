import { createFileRoute } from "@tanstack/react-router";
import { evaluationRunSearch } from "@/lib/evaluation-navigation";
import { RunDetail } from "./projects.$projectId.evaluations.$runId";

export const Route = createFileRoute("/projects/$projectId/regressions/runs/$runId")({
  validateSearch: evaluationRunSearch,
  component: RegressionReport,
});

function RegressionReport() {
  const { projectId, runId } = Route.useParams();
  return (
    <RunDetail
      key={runId}
      projectId={projectId}
      runId={runId}
      returnSearch={Route.useSearch()}
      regressionPage
    />
  );
}
