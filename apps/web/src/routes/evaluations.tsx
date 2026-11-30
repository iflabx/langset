import { createFileRoute } from "@tanstack/react-router";
import { EvaluationsPage } from "@/components/evaluations-page";
import { evaluationListSearch } from "@/lib/evaluation-navigation";

export const Route = createFileRoute("/evaluations")({
  validateSearch: evaluationListSearch,
  component: AllEvaluations,
});

function AllEvaluations() {
  const navigate = Route.useNavigate();
  return (
    <EvaluationsPage
      filters={Route.useSearch()}
      updateFilters={(search) => void navigate({ search, replace: true, resetScroll: false })}
    />
  );
}
