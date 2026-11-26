import { createFileRoute } from "@tanstack/react-router";
import { RegressionLibrary } from "@/components/regression-library";
import { useProjectAccess } from "@/hooks/use-project-access";
import { StateView } from "@/components/state-view";

export const Route = createFileRoute("/projects/$projectId/regressions/")({
  component: RegressionIndex,
});

function RegressionIndex() {
  const { projectId } = Route.useParams();
  const access = useProjectAccess(projectId);
  return (
    <main className="mx-auto max-w-7xl">
      <StateView
        isLoading={access.isLoading}
        error={access.error}
        data={access.data}
        onRetry={() => void access.refetch()}
      >
        {() =>
          access.canRead ? (
            <RegressionLibrary
              key={projectId + access.actorId}
              project={projectId}
              actor={access.actorId}
              write={access.canWrite}
            />
          ) : (
            <p>没有查看此项目的权限。</p>
          )
        }
      </StateView>
    </main>
  );
}
