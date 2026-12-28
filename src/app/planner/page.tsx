import type { Metadata } from "next";
import PlannerWorkspace from "@/components/planner/PlannerWorkspace";
import { getCurrentMondayIso } from "@/lib/planner/format";
import { cloudPlannerService } from "@/lib/planner/server-cloud";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Planner Workspace — TrueWeek",
  description:
    "Generate a realistic, balanced weekly schedule around your fixed commitments and real availability.",
};

export default async function PlannerPage() {
  const { initialAuth, cloudStatus, initialCloudWorkspace } =
    await cloudPlannerService.loadInitialPlannerState(getCurrentMondayIso());

  return (
    <PlannerWorkspace
      initialAuth={initialAuth}
      cloudStatus={cloudStatus}
      initialCloudWorkspace={initialCloudWorkspace}
    />
  );
}
