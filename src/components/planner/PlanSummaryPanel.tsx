import { CheckCircleIcon, LockIcon } from "@/components/Icons";
import {
  CATEGORY_META,
  COMMITMENT_TYPE_META,
  formatDuration,
  minutesToTimeLabel,
} from "@/lib/planner/format";
import {
  classifyMissedSessions,
  getActivitySummaryStatusDisplay,
} from "@/lib/planner/session-status";
import type {
  PlannerWorkspaceState,
  ValidationIssue,
  WeeklySchedule,
} from "@/lib/planner/types";

const SHORTFALL_REASON_LABEL: Record<
  WeeklySchedule["shortfalls"][number]["reason"],
  string
> = {
  insufficient_free_time: "Not enough open time",
  deadline_too_close: "Deadline too close",
  fixed_target_conflict: "Protected targets conflict",
  gap_too_small: "Gaps shorter than minimum block",
};

const TARGET_MODE_LABEL = {
  fixed: "Fixed",
  minimum: "Minimum",
  flexible: "Flexible",
} as const;

interface PlanSummaryPanelProps {
  workspace: PlannerWorkspaceState;
  warnings: ValidationIssue[];
  layout?: "stack" | "grid";
  onOpenRescue?: () => void;
}

export default function PlanSummaryPanel({
  workspace,
  warnings,
  layout = "stack",
  onOpenRescue,
}: PlanSummaryPanelProps) {
  const { schedule, fixedCommitments, activities, availability } = workspace;

  if (!schedule) {
    return (
      <div className="space-y-4">
        <section className="rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)]">
          <h2 className="text-sm font-semibold text-[#082D1C]">
            In your week so far
          </h2>
          <p className="mt-1 text-xs leading-5 text-[#567565]">
            Review what is ready before generating your schedule. Edit anytime
            under Availability or Activities.
          </p>

          <div className="mt-4 space-y-4">
            <div>
              <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#14532D]">
                Fixed Commitments ({fixedCommitments.length})
              </p>
              {fixedCommitments.length === 0 ? (
                <p className="mt-1.5 text-xs text-[#567565]">
                  None added yet.
                </p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {fixedCommitments.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-start justify-between gap-2 rounded-xl border border-[#082D1C] bg-[#0B3622] px-3 py-2 text-xs text-white"
                    >
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 font-semibold">
                          <LockIcon className="h-3 w-3 shrink-0 text-[#86EFAC]" />
                          <span className="truncate">{item.title}</span>
                        </p>
                        <p className="mt-0.5 text-[11px] text-[#CBE5D6]">
                          {COMMITMENT_TYPE_META[item.type].label} ·{" "}
                          {minutesToTimeLabel(item.timeRange.startMinute)}–
                          {minutesToTimeLabel(item.timeRange.endMinute)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#14532D]">
                Activities &amp; Goals ({activities.length})
              </p>
              {activities.length === 0 ? (
                <p className="mt-1.5 text-xs text-[#567565]">
                  None added yet.
                </p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {activities.map((activity) => {
                    const cat = CATEGORY_META[activity.category];
                    return (
                      <li
                        key={activity.id}
                        className="rounded-xl border border-[#DCECE1] bg-[#F6FBF7] px-3 py-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5 font-semibold text-[#082D1C]">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${cat.dotClass}`}
                            />
                            <span className="truncate">{activity.title}</span>
                          </span>
                          <span className="shrink-0 rounded-full border border-[#CFE3D6] bg-white px-2 py-0.5 text-[9px] font-semibold text-[#3F5E4E]">
                            {TARGET_MODE_LABEL[activity.target.mode]}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-[#567565]">
                          {cat.label} ·{" "}
                          {activity.target.unit === "minutes"
                            ? formatDuration(activity.target.targetValue)
                            : `${activity.target.targetValue} units (${activity.target.estimatedMinutesPerUnit}m each)`}{" "}
                          / {activity.target.period}
                          {activity.dueDate ? ` · due ${activity.dueDate}` : ""}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="rounded-xl border border-[#DCECE1] bg-[#F6FBF7] px-3 py-2.5 text-[11px] text-[#3F5E4E]">
              <span className="font-semibold text-[#082D1C]">Breaks:</span>{" "}
              {availability.protectedBreaks.length} protected ·{" "}
              {availability.defaultBreakMinutes}m between sessions
            </div>
          </div>
        </section>
      </div>
    );
  }

  const { activitySummaries, shortfalls } = schedule;
  const missedRecoveryMap = classifyMissedSessions(
    schedule,
    workspace.rescueEvents
  );
  const recoveredMinutesByActivity = new Map<string, number>();
  const unresolvedMinutesByActivity = new Map<string, number>();
  for (const s of schedule.sessions) {
    if (s.sourceType !== "activity" || s.status !== "missed") continue;
    const mState = missedRecoveryMap.get(s.id) ?? "unresolved";
    if (mState === "unresolved") {
      unresolvedMinutesByActivity.set(
        s.sourceId,
        (unresolvedMinutesByActivity.get(s.sourceId) ?? 0) + s.durationMinutes
      );
    } else {
      recoveredMinutesByActivity.set(
        s.sourceId,
        (recoveredMinutesByActivity.get(s.sourceId) ?? 0) + s.durationMinutes
      );
    }
  }

  return (
    <div
      className={
        layout === "grid"
          ? "grid min-w-0 gap-5 lg:grid-cols-12"
          : "space-y-4"
      }
    >
      {/* Targets & Progress */}
      <section
        className={`rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] ${
          layout === "grid" ? "lg:col-span-8" : ""
        }`}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#082D1C]">
            Goal progress
          </h2>
          <span className="rounded-full border border-[#CFE3D6] bg-[#F6FBF7] px-2 py-0.5 font-mono text-[10px] font-medium text-[#14532D]">
            {activitySummaries.length} active
          </span>
        </div>

        {activitySummaries.length === 0 ? (
          <p className="mt-3 text-xs text-[#567565]">
            No active goals scheduled for this week.
          </p>
        ) : (
          <ul
            className={
              layout === "grid"
                ? "mt-3.5 grid gap-2.5 sm:grid-cols-2"
                : "mt-3.5 space-y-2.5"
            }
          >
            {activitySummaries.map((item) => {
              const cat = CATEGORY_META[item.category] ?? CATEGORY_META.other;
              const statusDisplay = getActivitySummaryStatusDisplay(
                item,
                formatDuration
              );
              const actUnresolvedMissed =
                unresolvedMinutesByActivity.get(item.activityId) ?? 0;
              const actRecoveredMissed =
                recoveredMinutesByActivity.get(item.activityId) ?? 0;

              return (
                <li
                  key={item.activityId}
                  className="rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2 text-xs font-semibold text-[#082D1C]">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-full ${cat.dotClass}`}
                      />
                      <span className="truncate">{item.activityTitle}</span>
                    </span>
                    <span className="shrink-0 rounded-full border border-[#CFE3D6] bg-white px-2 py-0.5 text-[9px] font-semibold text-[#3F5E4E]">
                      {TARGET_MODE_LABEL[item.targetMode]}
                    </span>
                  </div>

                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#DCECE1]">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${cat.dotClass}`}
                      style={{ width: `${statusDisplay.completedPercent}%` }}
                    />
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-[#3F5E4E]">
                    <span className="font-mono font-semibold text-[#082D1C]">
                      {formatDuration(item.completedMinutes)} done ·{" "}
                      {formatDuration(item.scheduledMinutes)} planned
                    </span>
                    <span>of {formatDuration(item.targetMinutes)}</span>
                  </div>

                  {statusDisplay.kind === "shortfall" ? (
                    <p className="mt-1 text-[10px] font-semibold text-amber-800">
                      {statusDisplay.label}
                    </p>
                  ) : statusDisplay.kind === "completed" ? (
                    <p className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-[#14532D]">
                      <CheckCircleIcon className="h-3 w-3" />
                      {statusDisplay.label}
                    </p>
                  ) : statusDisplay.kind === "below_target" ? (
                    <p className="mt-1 text-[10px] font-semibold text-amber-800">
                      {statusDisplay.label}
                    </p>
                  ) : (
                    <p className="mt-1 text-[10px] font-medium text-[#3F5E4E]">
                      {statusDisplay.label}
                      {actRecoveredMissed > 0
                        ? ` · ${formatDuration(actRecoveredMissed)} rescheduled`
                        : ""}
                      {actUnresolvedMissed > 0
                        ? ` · ${formatDuration(actUnresolvedMissed)} missed`
                        : ""}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Honest Shortfalls */}
      <section
        className={`rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] ${
          layout === "grid" ? "lg:col-span-4" : ""
        }`}
      >
        <h2 className="text-sm font-semibold text-[#082D1C]">
          What didn’t fit
        </h2>

        {shortfalls.length === 0 ? (
          <div className="mt-3 rounded-2xl border border-[#BBF7D0] bg-[#ECFDF5] p-3.5 text-xs leading-relaxed text-[#14532D]">
            Everything requested fits within your open hours — nothing was
            overbooked.
          </div>
        ) : (
          <div className="mt-3 space-y-2.5">
            <ul className="space-y-2.5">
              {shortfalls.map((item) => (
                <li
                  key={item.activityId}
                  className="rounded-2xl border border-amber-200 bg-amber-50/85 p-3.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-semibold text-amber-950">
                      {item.activityTitle}
                    </p>
                    <span className="shrink-0 rounded-full border border-amber-300 bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-900">
                      {formatDuration(item.shortfallMinutes)} short
                    </span>
                  </div>
                  <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-amber-800">
                    {SHORTFALL_REASON_LABEL[item.reason]} ·{" "}
                    {TARGET_MODE_LABEL[item.targetMode]}
                  </p>
                  <p className="mt-1.5 leading-relaxed text-amber-950/90">
                    {item.explanation}
                  </p>
                  <p className="mt-1.5 font-mono text-[10px] text-amber-800">
                    Scheduled {formatDuration(item.scheduledMinutes)} of{" "}
                    {formatDuration(item.requestedMinutes)}
                    {item.shortfallUnits !== undefined
                      ? ` (${item.shortfallUnits} units short)`
                      : ""}
                  </p>
                </li>
              ))}
            </ul>
            {onOpenRescue && (
              <button
                type="button"
                onClick={onOpenRescue}
                className="inline-flex h-9 w-full items-center justify-center rounded-xl bg-[#0B3622] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#14532D] cursor-pointer"
              >
                Open Week Rescue →
              </button>
            )}
          </div>
        )}
      </section>

      {/* Non-blocking warnings */}
      {warnings.length > 0 && (
        <section
          className={`rounded-2xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-950 ${
            layout === "grid" ? "lg:col-span-12" : ""
          }`}
        >
          <p className="font-semibold">Heads up ({warnings.length})</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[11px] leading-relaxed">
            {warnings.map((w, idx) => (
              <li key={`${w.code}-${w.field}-${idx}`}>{w.message}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
