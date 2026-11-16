import { createFileRoute } from "@tanstack/react-router";
import { EvaluationsPage } from "@/components/evaluations-page";
import { evaluationListSearch } from "@/lib/evaluation-navigation";

export const Route = createFileRoute("/projects/$projectId/evaluations/")({
  validateSearch: evaluationListSearch,
  component: ProjectEvaluations,
});

function ProjectEvaluations() {
  const { projectId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <EvaluationsPage
      key={projectId}
      fixedProject={projectId}
      filters={Route.useSearch()}
      updateFilters={(search) => void navigate({ search, replace: true, resetScroll: false })}
    />
  );
}
