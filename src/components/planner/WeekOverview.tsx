import {
  CalendarIcon,
  CheckCircleIcon,
  ClockIcon,
  LockIcon,
} from "@/components/Icons";
import {
  CATEGORY_META,
  formatDuration,
  minutesToTimeLabel,
} from "@/lib/planner/format";
import {
  computeHonestWeekBreakdown,
  computeRemainingFreeMinutes,
  getLocalNowInTimezone,
} from "@/lib/planner/session-status";
import type {
  ActivityCategory,
  IsoDate,
  WeeklySchedule,
  WeekRescueEvent,
} from "@/lib/scheduler/types";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function addIsoDays(isoDate: IsoDate, offset: number): IsoDate {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d + offset);
  dt.setUTCHours(0, 0, 0, 0);
  return `${String(dt.getUTCFullYear()).padStart(4, "0")}-${String(
    dt.getUTCMonth() + 1
  ).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

export function formatWeekRange(weekStartDate: IsoDate): string {
  const weekEnd = addIsoDays(weekStartDate, 6);
  const [sy, sm, sd] = weekStartDate.split("-").map(Number);
  const [ey, em, ed] = weekEnd.split("-").map(Number);
  const startMonth = MONTH_NAMES[sm - 1] ?? "";
  const endMonth = MONTH_NAMES[em - 1] ?? "";
  if (sy === ey && sm === em) {
    return `${startMonth} ${sd}–${ed}, ${sy}`;
  }
  if (sy === ey) {
    return `${startMonth} ${sd} – ${endMonth} ${ed}, ${sy}`;
  }
  return `${startMonth} ${sd}, ${sy} – ${endMonth} ${ed}, ${ey}`;
}

function formatDayShort(isoDate: IsoDate, weekStartDate: IsoDate): string {
  for (let i = 0; i < 7; i += 1) {
    if (addIsoDays(weekStartDate, i) === isoDate) {
      const [, m, d] = isoDate.split("-").map(Number);
      return `${DAY_NAMES[i]}, ${MONTH_NAMES[m - 1] ?? ""} ${d}`;
    }
  }
  return isoDate;
}

interface WeekOverviewProps {
  weekStartDate: IsoDate;
  schedule: WeeklySchedule;
  rescueEvents?: readonly WeekRescueEvent[];
  onOpenRescue: () => void;
  onOpenActivities: () => void;
}

export default function WeekOverview({
  weekStartDate,
  schedule,
  rescueEvents = [],
  onOpenRescue,
  onOpenActivities,
}: WeekOverviewProps) {
  const { summary, sessions } = schedule;
  const nowInTz = getLocalNowInTimezone(schedule.timezone);
  const breakdown = computeHonestWeekBreakdown(schedule, nowInTz, rescueEvents);
  const remainingFreeMinutes = computeRemainingFreeMinutes(
    schedule.freeSlots,
    nowInTz
  );

  const weekDates = Array.from({ length: 7 }, (_, i) =>
    addIsoDays(weekStartDate, i)
  );
  const todayIso = nowInTz.date;
  const isTodayInWeek = weekDates.includes(todayIso);
  const focusDate = isTodayInWeek
    ? todayIso
    : sessions[0]?.date ?? weekStartDate;

  const focusSessions = sessions.filter((s) => s.date === focusDate);
  const upcomingActivities = sessions
    .filter(
      (s) =>
        s.sourceType === "activity" &&
        (s.date > focusDate || (isTodayInWeek && s.date === todayIso))
    )
    .slice(0, 4);

  return (
    <div className="space-y-4">
      {/* Progress & Capacity Strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-[#CFE3D6] bg-white p-4 shadow-[0_6px_24px_-18px_rgba(8,45,28,0.18)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[#567565]">
              Completed
            </span>
            <span className="font-mono text-xs font-semibold text-[#14532D]">
              {breakdown.completedPercent}%
            </span>
          </div>
          <p className="mt-1.5 text-xl font-semibold tracking-tight text-[#082D1C]">
            {formatDuration(breakdown.completedMinutes)}
          </p>
          <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[#E6F1E9]">
            <div
              className="h-full rounded-full bg-[#14532D] transition-all duration-300"
              style={{ width: `${breakdown.completedPercent}%` }}
            />
          </div>
          <p className="mt-1.5 text-[11px] text-[#567565]">
            {formatDuration(breakdown.upcomingPlannedMinutes)} upcoming
            {breakdown.needsCheckinMinutes > 0
              ? ` · ${formatDuration(breakdown.needsCheckinMinutes)} needs check-in`
              : ""}
            {breakdown.missedMinutes > 0
              ? ` · ${formatDuration(breakdown.missedMinutes)} missed`
              : ""}
            {breakdown.recoveredMissedMinutes > 0
              ? ` · ${formatDuration(breakdown.recoveredMissedMinutes)} rescheduled`
              : ""}
          </p>
        </div>

        <div className="rounded-2xl border border-[#082D1C] bg-[#0B3622] p-4 text-white shadow-[0_10px_28px_-18px_rgba(8,45,28,0.45)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[#CBE5D6]">
              Fixed &amp; locked
            </span>
            <LockIcon className="h-3.5 w-3.5 text-[#86EFAC]" />
          </div>
          <p className="mt-1.5 text-xl font-semibold tracking-tight text-white">
            {formatDuration(summary.fixedCommitmentMinutes)}
          </p>
          <p className="mt-2 text-[11px] text-[#CBE5D6]">
            Classes, labs &amp; shifts never move
          </p>
        </div>

        <div className="rounded-2xl border border-[#CFE3D6] bg-white p-4 shadow-[0_6px_24px_-18px_rgba(8,45,28,0.18)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[#567565]">
              Open free time
            </span>
            <ClockIcon className="h-3.5 w-3.5 text-[#14532D]" />
          </div>
          <p className="mt-1.5 text-xl font-semibold tracking-tight text-[#082D1C]">
            {formatDuration(remainingFreeMinutes)}
          </p>
          <p className="mt-2 text-[11px] text-[#567565]">
            Buffer left after breaks ({formatDuration(summary.protectedBreakMinutes + summary.commitmentBufferMinutes)})
          </p>
        </div>

        <div
          className={`rounded-2xl border p-4 shadow-[0_6px_24px_-18px_rgba(8,45,28,0.18)] ${
            breakdown.isAllClear
              ? "border-[#BBF7D0] bg-[#ECFDF5]"
              : "border-amber-200 bg-amber-50/90"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className={`text-[11px] font-medium ${
                breakdown.isAllClear ? "text-[#14532D]" : "text-amber-900"
              }`}
            >
              Week status
            </span>
            <CheckCircleIcon
              className={`h-3.5 w-3.5 ${
                breakdown.isAllClear ? "text-[#14532D]" : "text-amber-700"
              }`}
            />
          </div>
          <p
            className={`mt-1.5 text-xl font-semibold tracking-tight ${
              breakdown.isAllClear ? "text-[#082D1C]" : "text-amber-950"
            }`}
          >
            {breakdown.isAllClear
              ? "All fits"
              : summary.totalShortfallMinutes > 0
                ? `${formatDuration(summary.totalShortfallMinutes)} short`
                : breakdown.missedCount > 0
                  ? `${breakdown.missedCount} missed`
                  : `${breakdown.needsCheckinCount} to check in`}
          </p>
          {breakdown.isAllClear ? (
            <button
              type="button"
              onClick={onOpenRescue}
              className="mt-2 text-left text-[11px] font-semibold text-[#14532D] underline-offset-2 hover:underline cursor-pointer"
            >
              {breakdown.recoveredMissedCount > 0
                ? `${breakdown.recoveredMissedCount} missed ${
                    breakdown.recoveredMissedCount === 1 ? "session" : "sessions"
                  } rescheduled · Open Rescue →`
                : "Need to adjust? Open Week Rescue →"}
            </button>
          ) : summary.totalShortfallMinutes > 0 || breakdown.missedCount > 0 ? (
            <button
              type="button"
              onClick={onOpenRescue}
              className="mt-2 text-left text-[11px] font-semibold text-amber-900 underline-offset-2 hover:underline cursor-pointer"
            >
              Compare recovery options →
            </button>
          ) : (
            <p className="mt-2 text-[11px] font-medium text-amber-900">
              Mark ended sessions Done or Missed below.
            </p>
          )}
        </div>
      </div>

      {/* Today's Schedule + Coming Up */}
      <div className="grid gap-4 lg:grid-cols-12">
        <section
          aria-label="Today's schedule"
          className="rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] lg:col-span-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#E9F3EC] text-[#14532D]">
                <CalendarIcon className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-[#082D1C]">
                  {isTodayInWeek ? "Today’s schedule" : "First day of this week"}
                </h2>
                <p className="text-[11px] text-[#567565]">
                  {formatDayShort(focusDate, weekStartDate)}
                </p>
              </div>
            </div>
            <span className="rounded-full border border-[#CFE3D6] bg-[#F6FBF7] px-2.5 py-0.5 text-[11px] font-medium text-[#14532D]">
              {focusSessions.length}{" "}
              {focusSessions.length === 1 ? "block" : "blocks"}
            </span>
          </div>

          {focusSessions.length === 0 ? (
            <p className="mt-4 rounded-2xl border border-dashed border-[#CFE3D6] bg-[#F6FBF7] px-4 py-4 text-xs text-[#567565]">
              Nothing scheduled on this day — open room for rest or catching up.
            </p>
          ) : (
            <ul className="mt-3.5 space-y-2">
              {focusSessions.slice(0, 5).map((session) => {
                if (session.sourceType === "fixed_commitment") {
                  return (
                    <li
                      key={session.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-[#082D1C] bg-[#0B3622] px-3.5 py-2.5 text-xs text-white"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <LockIcon className="h-3.5 w-3.5 shrink-0 text-[#86EFAC]" />
                        <span className="truncate font-semibold">
                          {session.title}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-[#CBE5D6]">
                        {minutesToTimeLabel(session.timeRange.startMinute)}–
                        {minutesToTimeLabel(session.timeRange.endMinute)}
                      </span>
                    </li>
                  );
                }

                if (session.sourceType === "protected_break") {
                  return (
                    <li
                      key={session.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-[#B7D3C2] bg-[#F2F8F3] px-3.5 py-2 text-xs text-[#3F5E4E]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <ClockIcon className="h-3.5 w-3.5 shrink-0 text-[#567565]" />
                        <span className="truncate font-medium">
                          {session.title}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-[#567565]">
                        {minutesToTimeLabel(session.timeRange.startMinute)}–
                        {minutesToTimeLabel(session.timeRange.endMinute)}
                      </span>
                    </li>
                  );
                }

                const cat =
                  CATEGORY_META[session.category as ActivityCategory] ??
                  CATEGORY_META.other;
                return (
                  <li
                    key={session.id}
                    className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${cat.cardClass}`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-full ${cat.dotClass}`}
                        aria-hidden="true"
                      />
                      <span className="truncate font-semibold">
                        {session.title}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] opacity-80">
                      {minutesToTimeLabel(session.timeRange.startMinute)}–
                      {minutesToTimeLabel(session.timeRange.endMinute)}
                    </span>
                  </li>
                );
              })}
              {focusSessions.length > 5 && (
                <li className="pt-1 text-[11px] font-medium text-[#567565]">
                  +{focusSessions.length - 5} more in the calendar below
                </li>
              )}
            </ul>
          )}
        </section>

        <section
          aria-label="Upcoming activities"
          className="flex flex-col rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] lg:col-span-5"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#082D1C]">
                Coming up next
              </h2>
              <p className="text-[11px] text-[#567565]">
                Your next scheduled flexible sessions
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenActivities}
              className="rounded-lg border border-[#CFE3D6] bg-[#F6FBF7] px-2.5 py-1 text-[11px] font-semibold text-[#14532D] transition-colors hover:bg-[#E9F3EC] cursor-pointer"
            >
              Manage
            </button>
          </div>

          {upcomingActivities.length === 0 ? (
            <p className="mt-4 rounded-2xl border border-dashed border-[#CFE3D6] bg-[#F6FBF7] px-4 py-4 text-xs text-[#567565]">
              No upcoming flexible sessions left this week. Add a goal or enjoy
              your open time.
            </p>
          ) : (
            <ul className="mt-3.5 space-y-2">
              {upcomingActivities.map((session) => {
                const cat =
                  CATEGORY_META[session.category as ActivityCategory] ??
                  CATEGORY_META.other;
                return (
                  <li
                    key={session.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[#E1EFE6] bg-[#F6FBF7] px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 font-semibold text-[#082D1C]">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${cat.dotClass}`}
                          aria-hidden="true"
                        />
                        <span className="truncate">{session.title}</span>
                      </p>
                      <p className="mt-0.5 text-[11px] text-[#567565]">
                        {formatDayShort(session.date, weekStartDate)} ·{" "}
                        {minutesToTimeLabel(session.timeRange.startMinute)}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full border border-[#CFE3D6] bg-white px-2.5 py-0.5 font-mono text-[10px] font-semibold text-[#14532D]">
                      {formatDuration(session.durationMinutes)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
