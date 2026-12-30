import { ClockIcon, LockIcon } from "@/components/Icons";
import {
  CATEGORY_META,
  formatDuration,
  minutesToTimeLabel,
} from "@/lib/planner/format";
import {
  classifyMissedSessions,
  getActivitySessionDisplayState,
  getLocalNowInTimezone,
  getRemainingFreeSlots,
  isSessionEligibleForCheckin,
} from "@/lib/planner/session-status";
import type {
  ActivityCategory,
  FixedCommitment,
  IsoDate,
  SchedulingCutoff,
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

function formatDayNumber(isoDate: IsoDate): string {
  const [, m, d] = isoDate.split("-").map(Number);
  return `${d} ${MONTH_NAMES[m - 1] ?? ""}`;
}

function getLocalTodayIso(): IsoDate {
  const now = new Date();
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(
    now.getMonth() + 1
  ).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

interface WeeklyCalendarProps {
  weekStartDate: IsoDate;
  schedule: WeeklySchedule | null;
  fixedCommitments: FixedCommitment[];
  restDays: number[];
  cutoff?: SchedulingCutoff;
  rescueEvents?: readonly WeekRescueEvent[];
  isGenerating: boolean;
  checkingInSessionId?: string | null;
  onCheckinSession?: (
    sessionId: string,
    newStatus: "completed" | "missed"
  ) => void;
  onGenerate: () => void;
  onLoadSample?: () => void;
}

export default function WeeklyCalendar({
  weekStartDate,
  schedule,
  fixedCommitments,
  restDays,
  cutoff,
  rescueEvents = [],
  isGenerating,
  checkingInSessionId = null,
  onCheckinSession,
  onGenerate,
  onLoadSample,
}: WeeklyCalendarProps) {
  const restDaySet = new Set(restDays);
  const nowInTz = schedule
    ? getLocalNowInTimezone(schedule.timezone)
    : null;
  const todayIso = nowInTz ? nowInTz.date : getLocalTodayIso();
  const missedRecoveryMap = schedule
    ? classifyMissedSessions(schedule, rescueEvents)
    : new Map();
  const remainingFreeSlots =
    schedule && nowInTz
      ? getRemainingFreeSlots(schedule.freeSlots, nowInTz)
      : [];
  const weekDates = Array.from({ length: 7 }, (_, i) =>
    addIsoDays(weekStartDate, i)
  );

  if (!schedule) {
    const logicalCount = new Set(
      fixedCommitments.map((c) =>
        c.overnightLink ? `overnight:${c.overnightLink.linkedOccurrenceId}` : c.id
      )
    ).size;

    return (
      <div className="rounded-3xl border border-[#CFE3D6] bg-white p-6 shadow-[0_14px_40px_-28px_rgba(8,45,28,0.2)] sm:p-10">
        <div className="mx-auto max-w-lg text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0B3622] text-[#86EFAC] shadow-sm">
            <ClockIcon className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-2xl font-semibold tracking-tight text-[#082D1C]">
            Ready to build your week
          </h2>
          <p className="mt-2 text-sm leading-6 text-[#3F5E4E]">
            You have{" "}
            <span className="font-semibold text-[#082D1C]">
              {logicalCount} fixed {logicalCount === 1 ? "class or shift" : "classes & shifts"}
            </span>{" "}
            loaded. Click below to fill your 7-day calendar around your real
            open hours — nothing gets moved or overbooked.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onGenerate}
              disabled={isGenerating}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#14532D] px-7 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#0B3622] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
            >
              {isGenerating ? "Building your plan..." : "Generate Week Plan"}
            </button>
            {onLoadSample && (
              <button
                type="button"
                onClick={onLoadSample}
                disabled={isGenerating}
                className="inline-flex h-11 items-center justify-center rounded-full border border-[#CFE3D6] bg-[#F6FBF7] px-5 text-sm font-semibold text-[#082D1C] transition-colors hover:bg-[#E9F3EC] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
              >
                Try sample week
              </button>
            )}
          </div>
        </div>

        {/* Clean 7-day preview grid */}
        <div className="mt-8 grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
          {weekDates.map((date, idx) => (
            <div
              key={date}
              className={`rounded-2xl border border-dashed px-3 py-3.5 text-center ${
                restDaySet.has(idx)
                  ? "border-[#86EFAC] bg-[#ECFDF5]"
                  : "border-[#CFE3D6] bg-[#F6FBF7]"
              }`}
            >
              <p className="font-mono text-[11px] font-semibold uppercase text-[#082D1C]">
                {DAY_NAMES[idx]}
              </p>
              <p className="mt-0.5 text-[11px] text-[#567565]">
                {formatDayNumber(date)}
              </p>
              {restDaySet.has(idx) && (
                <span className="mt-2 inline-block rounded-full bg-white px-2 py-0.5 text-[9px] font-semibold text-[#14532D] border border-[#BBF7D0]">
                  Rest day
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-3xl border border-[#CFE3D6] bg-white shadow-[0_14px_44px_-28px_rgba(8,45,28,0.18)]">
      {/* Clean Legend Bar */}
      <div className="flex flex-col gap-3 border-b border-[#DCECE1] bg-[#F6FBF7] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-sm font-semibold text-[#082D1C]">
            7-Day Calendar
          </h2>
          <span className="rounded-full border border-[#CFE3D6] bg-white px-2.5 py-0.5 font-mono text-[10px] font-medium text-[#3F5E4E]">
            {schedule.timezone}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[#3F5E4E]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[#082D1C]">
            <span className="flex h-4 w-4 items-center justify-center rounded bg-[#0B3622] text-[#86EFAC]">
              <LockIcon className="h-2.5 w-2.5" />
            </span>
            Fixed (locked)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm border border-dashed border-[#8FB8A0] bg-[#E9F3EC]" />
            Protected break
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" />
            Flexible activity
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm border border-dashed border-[#B7D3C2] bg-white" />
            Open time
          </span>
        </div>
      </div>

      {/* 7-Day Grid (horizontal scroll on narrow viewports) */}
      <div className="overflow-x-auto p-4 sm:p-5">
        <div className="grid min-w-[840px] grid-cols-7 gap-2.5 2xl:min-w-0">
          {weekDates.map((date, dayIndex) => {
            const sessions = schedule.sessions.filter((s) => s.date === date);
            const freeSlots = remainingFreeSlots.filter((s) => s.date === date);
            const totalFree = freeSlots.reduce(
              (acc, slot) => acc + slot.durationMinutes,
              0
            );
            const isRestDay = restDaySet.has(dayIndex);
            const isToday = date === todayIso;
            const isElapsedDay = Boolean(
              date < todayIso ||
                (cutoff &&
                  (date < cutoff.effectiveDate ||
                    (date === cutoff.effectiveDate &&
                      cutoff.effectiveMinute >= 1440)))
            );

            return (
              <section
                key={date}
                aria-label={`${DAY_NAMES[dayIndex]} ${formatDayNumber(date)}`}
                className={`flex min-h-[340px] min-w-0 flex-col rounded-2xl border p-2.5 transition-colors ${
                  isToday
                    ? "border-[#14532D] bg-[#ECFDF5]/60 ring-1 ring-[#14532D]/15"
                    : isElapsedDay
                      ? "border-[#DCECE1] bg-[#EEF4F0]/80"
                      : isRestDay
                        ? "border-[#BBF7D0] bg-[#F2F8F3]/70"
                        : "border-[#DCECE1] bg-[#F6FBF7]"
                }`}
              >
                {/* Day header */}
                <div className="mb-2.5 flex items-start justify-between gap-1 border-b border-[#DCECE1] pb-2">
                  <div>
                    <p
                      className={`font-mono text-[11px] font-semibold uppercase tracking-wide ${
                        isToday ? "text-[#14532D]" : "text-[#082D1C]"
                      }`}
                    >
                      {DAY_NAMES[dayIndex]}
                    </p>
                    <p className="text-[11px] text-[#567565]">
                      {formatDayNumber(date)}
                    </p>
                  </div>
                  {isToday ? (
                    <span className="rounded-full bg-[#14532D] px-1.5 py-0.5 text-[9px] font-semibold text-white">
                      Today
                    </span>
                  ) : isElapsedDay ? (
                    <span className="rounded-full border border-[#CFE3D6] bg-white px-1.5 py-0.5 text-[9px] font-semibold text-[#567565]">
                      Past
                    </span>
                  ) : isRestDay ? (
                    <span className="rounded-full border border-[#BBF7D0] bg-white px-1.5 py-0.5 text-[9px] font-semibold text-[#14532D]">
                      Rest
                    </span>
                  ) : null}
                </div>

                {/* Sessions list (chronological straight from server response) */}
                <div className="flex flex-1 flex-col gap-2">
                  {sessions.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-[#CFE3D6] bg-white/75 px-2 py-4 text-center text-[11px] text-[#567565]">
                      Open day
                    </p>
                  ) : (
                    sessions.map((session) => {
                      if (session.sourceType === "fixed_commitment") {
                        return (
                          <article
                            key={session.id}
                            className="rounded-xl border border-[#082D1C] bg-[#0B3622] px-2.5 py-2.5 text-white shadow-xs"
                          >
                            <div className="flex min-w-0 items-start gap-1.5">
                              <LockIcon className="mt-0.5 h-3 w-3 shrink-0 text-[#86EFAC]" />
                              <p className="min-w-0 break-words text-[11px] font-semibold leading-tight [overflow-wrap:anywhere]">
                                {session.title}
                              </p>
                            </div>
                            <p className="mt-1.5 font-mono text-[10px] text-[#CBE5D6]">
                              {minutesToTimeLabel(session.timeRange.startMinute)}–
                              {minutesToTimeLabel(session.timeRange.endMinute)}
                            </p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1">
                              <span className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[9px] font-medium text-[#DCFCE7]">
                                {formatDuration(session.durationMinutes)}
                              </span>
                              <span className="text-[9px] font-medium text-[#86EFAC]">
                                Locked
                              </span>
                              {(session.bufferBeforeMinutes > 0 ||
                                session.bufferAfterMinutes > 0) && (
                                <span className="text-[9px] text-[#CBE5D6]">
                                  · buf
                                </span>
                              )}
                            </div>
                          </article>
                        );
                      }

                      if (session.sourceType === "protected_break") {
                        return (
                          <article
                            key={session.id}
                            className="rounded-xl border border-dashed border-[#A8CBB4] bg-[#E9F3EC]/85 px-2.5 py-2 text-[#2F4F3E]"
                          >
                            <div className="flex min-w-0 items-start gap-1.5">
                              <ClockIcon className="mt-0.5 h-3 w-3 shrink-0 text-[#567565]" />
                              <p className="min-w-0 break-words text-[11px] font-medium leading-tight [overflow-wrap:anywhere]">
                                {session.title}
                              </p>
                            </div>
                            <p className="mt-1 font-mono text-[10px] text-[#4E6E5D]">
                              {minutesToTimeLabel(session.timeRange.startMinute)}–
                              {minutesToTimeLabel(session.timeRange.endMinute)}
                            </p>
                            <p className="mt-0.5 font-mono text-[9px] text-[#567565]">
                              {formatDuration(session.durationMinutes)} · Break
                            </p>
                          </article>
                        );
                      }

                      const catMeta =
                        CATEGORY_META[session.category as ActivityCategory] ??
                        CATEGORY_META.other;
                      const displayState = nowInTz
                        ? getActivitySessionDisplayState(
                            session,
                            nowInTz,
                            missedRecoveryMap.get(session.id)
                          )
                        : "upcoming";
                      const canCheckin =
                        Boolean(onCheckinSession && nowInTz) &&
                        isSessionEligibleForCheckin(session, nowInTz!);
                      const isBusy = checkingInSessionId === session.id;

                      const cardTone =
                        displayState === "completed"
                          ? "border-emerald-200 bg-emerald-50/75 text-emerald-950"
                          : displayState === "missed"
                            ? "border-rose-200 bg-rose-50/75 text-rose-950"
                            : displayState === "missed_rescheduled"
                              ? "border-slate-200 bg-slate-50/90 text-slate-700"
                              : displayState === "missed_recovered"
                                ? "border-emerald-200 bg-emerald-50/50 text-emerald-900"
                                : displayState === "cancelled"
                                  ? "border-stone-200 bg-stone-50 text-stone-600"
                                  : displayState === "needs_checkin"
                                    ? "border-amber-300 bg-amber-50/75 text-amber-950"
                                    : catMeta.cardClass;

                      return (
                        <article
                          key={session.id}
                          className={`rounded-xl border px-2.5 py-2.5 shadow-[0_2px_8px_-6px_rgba(8,45,28,0.18)] ${cardTone}`}
                        >
                          <div className="flex min-w-0 items-start gap-1.5">
                            <span
                              className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                                displayState === "completed" ||
                                displayState === "missed_recovered"
                                  ? "bg-emerald-600"
                                  : displayState === "missed"
                                    ? "bg-rose-500"
                                    : displayState === "missed_rescheduled"
                                      ? "bg-slate-400"
                                      : displayState === "cancelled"
                                        ? "bg-stone-400"
                                        : catMeta.dotClass
                              }`}
                              aria-hidden="true"
                            />
                            <p
                              className={`min-w-0 break-words text-[11px] font-semibold leading-tight [overflow-wrap:anywhere] ${
                                displayState === "missed" ||
                                displayState === "missed_rescheduled" ||
                                displayState === "missed_recovered" ||
                                displayState === "cancelled"
                                  ? "line-through opacity-80"
                                  : ""
                              }`}
                            >
                              {session.title}
                            </p>
                          </div>
                          <p className="mt-1.5 font-mono text-[10px] opacity-80">
                            {minutesToTimeLabel(session.timeRange.startMinute)}–
                            {minutesToTimeLabel(session.timeRange.endMinute)}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1">
                            <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[9px] font-semibold">
                              {formatDuration(session.durationMinutes)}
                            </span>
                            {session.plannedUnits !== undefined && (
                              <span className="rounded bg-white/80 px-1.5 py-0.5 text-[9px] font-medium">
                                {session.plannedUnits}{" "}
                                {session.plannedUnits === 1 ? "unit" : "units"}
                              </span>
                            )}
                            {displayState === "completed" && (
                              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-900">
                                Done
                              </span>
                            )}
                            {displayState === "missed" && (
                              <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[9px] font-semibold text-rose-900">
                                Missed
                              </span>
                            )}
                            {displayState === "missed_rescheduled" && (
                              <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[9px] font-semibold text-slate-800">
                                Rescheduled
                              </span>
                            )}
                            {displayState === "missed_recovered" && (
                              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-900">
                                Recovered
                              </span>
                            )}
                            {displayState === "cancelled" && (
                              <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[9px] font-semibold text-stone-700">
                                Skipped
                              </span>
                            )}
                            {displayState === "needs_checkin" && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-semibold text-amber-900">
                                Needs check-in
                              </span>
                            )}
                          </div>
                          {canCheckin && (
                            <div className="mt-2 flex gap-1">
                              <button
                                type="button"
                                disabled={isBusy || checkingInSessionId !== null}
                                onClick={() =>
                                  onCheckinSession?.(session.id, "completed")
                                }
                                className="flex-1 rounded-lg border border-emerald-300 bg-white px-1.5 py-1 text-[10px] font-semibold text-emerald-900 transition-colors hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
                              >
                                {isBusy ? "..." : "Done"}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy || checkingInSessionId !== null}
                                onClick={() =>
                                  onCheckinSession?.(session.id, "missed")
                                }
                                className="flex-1 rounded-lg border border-rose-200 bg-white px-1.5 py-1 text-[10px] font-semibold text-rose-900 transition-colors hover:bg-rose-50 disabled:opacity-50 cursor-pointer"
                              >
                                {isBusy ? "..." : "Missed"}
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    })
                  )}

                  {/* Open time / elapsed summary */}
                  <div className="mt-auto pt-1.5">
                    <div className="rounded-xl border border-dashed border-[#CFE3D6] bg-white px-2.5 py-2">
                      {isElapsedDay && totalFree === 0 ? (
                        <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-0.5">
                          <span className="whitespace-nowrap text-[10px] font-medium text-[#567565]">
                            Status
                          </span>
                          <span className="whitespace-nowrap font-mono text-[10px] font-semibold text-[#567565]">
                            Past
                          </span>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-0.5">
                          <span className="whitespace-nowrap text-[10px] font-medium text-[#567565]">
                            Open
                          </span>
                          <span className="whitespace-nowrap font-mono text-[10px] font-semibold text-[#14532D]">
                            {formatDuration(totalFree)}
                          </span>
                        </div>
                      )}
                      {freeSlots.length > 0 && (
                        <div className="mt-1 space-y-0.5">
                          {freeSlots.slice(0, 2).map((slot, i) => (
                            <p
                              key={`${slot.date}-${slot.timeRange.startMinute}-${i}`}
                              className="font-mono text-[9px] text-[#567565]"
                            >
                              {minutesToTimeLabel(slot.timeRange.startMinute)}–
                              {minutesToTimeLabel(slot.timeRange.endMinute)}
                            </p>
                          ))}
                          {freeSlots.length > 2 && (
                            <p className="font-mono text-[9px] text-[#7A9888]">
                              +{freeSlots.length - 2} more open{" "}
                              {freeSlots.length - 2 === 1 ? "slot" : "slots"}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      </div>

      {/* Plain-English footer note */}
      <div className="border-t border-[#DCECE1] bg-[#F6FBF7] px-4 py-2.5 text-[11px] text-[#3F5E4E] sm:px-6">
        Fixed classes and protected breaks stay locked. Regenerate anytime after
        updating your hours or activities.
      </div>
    </div>
  );
}
