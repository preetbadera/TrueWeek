"use client";

import { useState } from "react";
import {
  applyRescueAction,
  generateRescueAction,
} from "@/app/planner/actions";
import { ClockIcon } from "@/components/Icons";
import {
  formatDuration,
  minutesToTimeLabel,
  timeInputToMinutes,
} from "@/lib/planner/format";
import {
  getDefaultBlockedWindow,
  getLocalNowInTimezone,
  getRecoverableMissedSessions,
} from "@/lib/planner/session-status";
import type {
  ApplyRescueResponse,
  DeadlineRiskSummary,
  GenerateRescueResponse,
  PlannerInputsPayload,
  PlannerWorkspaceState,
  ValidationIssue,
  WeekRescueEvent,
} from "@/lib/planner/types";
import type {
  IsoDate,
  RecoveryStrategy,
  RescueTriggerType,
} from "@/lib/scheduler/types";
import WeekRescueModal from "./WeekRescueModal";

const TRIGGER_OPTIONS: {
  value: RescueTriggerType;
  label: string;
  example: string;
}[] = [
  {
    value: "unplanned_commitment",
    label: "Something unexpected came up",
    example: "e.g. A family responsibility or extra work shift came up.",
  },
  {
    value: "missed_session",
    label: "I missed a planned session",
    example: "e.g. Ran out of energy or an earlier task ran late.",
  },
  {
    value: "new_deadline",
    label: "A new assignment or deadline came up",
    example: "e.g. A seminar presentation or essay deadline was added.",
  },
  {
    value: "deadline_moved_earlier",
    label: "A deadline moved earlier",
    example: "e.g. A group project milestone shifted up by two days.",
  },
  {
    value: "reduced_availability",
    label: "I have less free time than expected",
    example: "e.g. An appointment ran late or transit took longer.",
  },
  {
    value: "workload_increased",
    label: "Something is taking longer than planned",
    example: "e.g. Readings or internship work need extra time.",
  },
  {
    value: "manual_rescue",
    label: "Just rebalance the rest of my week",
    example: "e.g. Rearrange my remaining goals around what is left.",
  },
];

const SIMPLE_STRATEGY_LABEL: Record<RecoveryStrategy, string> = {
  shift_within_week: "Moved things around this week",
  balanced: "Made a few small trims",
  defer_to_next_week: "Pushed flexible goals to next week",
  reduce_to_minimum: "Kept only the essentials",
  trim_flexible: "Trimmed flexible goals",
  accept_shortfall: "Kept visible shortfalls",
};

function addIsoDays(isoDate: IsoDate, offset: number): IsoDate {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d + offset);
  dt.setUTCHours(0, 0, 0, 0);
  return `${String(dt.getUTCFullYear()).padStart(4, "0")}-${String(
    dt.getUTCMonth() + 1
  ).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function getDefaultRecoveryCutoff(workspace: PlannerWorkspaceState): {
  date: IsoDate;
  timeInput: string;
  endOfDay: boolean;
} {
  const now = getLocalNowInTimezone(workspace.availability.timezone);
  const weekEnd = addIsoDays(workspace.weekStartDate, 6);
  const toInput = (min: number) =>
    min >= 1440
      ? { timeInput: "23:59", endOfDay: true }
      : {
          timeInput: `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(
            min % 60
          ).padStart(2, "0")}`,
          endOfDay: false,
        };

  // Preserve an existing active cutoff if it is already later than local now
  if (workspace.cutoff) {
    const existingIsLater =
      workspace.cutoff.effectiveDate > now.date ||
      (workspace.cutoff.effectiveDate === now.date &&
        workspace.cutoff.effectiveMinute >= now.minute);
    const nowOutsideWeek =
      now.date < workspace.weekStartDate || now.date > weekEnd;
    if (existingIsLater || nowOutsideWeek) {
      return {
        date: workspace.cutoff.effectiveDate,
        ...toInput(workspace.cutoff.effectiveMinute),
      };
    }
  }

  // Current week: default to current local date & time in workspace timezone
  if (now.date >= workspace.weekStartDate && now.date <= weekEnd) {
    return { date: now.date, timeInput: now.timeInput, endOfDay: false };
  }

  // Future week: start recovery at the beginning of that week
  if (now.date < workspace.weekStartDate) {
    return { date: workspace.weekStartDate, timeInput: "00:00", endOfDay: false };
  }

  // Historical past week viewed later: anchor safely to mid-week start-of-day
  return {
    date: addIsoDays(workspace.weekStartDate, 2),
    timeInput: "00:00",
    endOfDay: false,
  };
}

function createId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function buildInputsPayload(workspace: PlannerWorkspaceState): PlannerInputsPayload {
  return {
    weekStartDate: workspace.weekStartDate,
    availability: workspace.availability,
    fixedCommitments: workspace.fixedCommitments,
    activities: workspace.activities,
    progress: workspace.progress,
    priorProgressTotals: workspace.priorProgressTotals,
    cutoff: workspace.cutoff,
    temporaryBlockedIntervals: workspace.temporaryBlockedIntervals,
    rescueEvents: workspace.rescueEvents,
  };
}

function isValidRescueResponse(res: unknown): res is Extract<GenerateRescueResponse, { ok: true }> {
  if (!res || typeof res !== "object") return false;
  const candidate = res as Partial<Extract<GenerateRescueResponse, { ok: true }>>;
  if (candidate.ok !== true) return false;
  if (!candidate.event || !Array.isArray(candidate.event.options)) return false;
  if (candidate.event.options.length === 0) return false;
  return candidate.event.options.every(
    (opt) =>
      opt !== null &&
      typeof opt === "object" &&
      typeof opt.id === "string" &&
      typeof opt.strategy === "string" &&
      typeof opt.summary === "string" &&
      opt.recoveryCost !== null &&
      typeof opt.recoveryCost === "object"
  );
}

function isValidApplyResponse(res: unknown): res is Extract<ApplyRescueResponse, { ok: true }> {
  if (!res || typeof res !== "object") return false;
  const candidate = res as Partial<Extract<ApplyRescueResponse, { ok: true }>>;
  return (
    candidate.ok === true &&
    candidate.schedule !== null &&
    typeof candidate.schedule === "object" &&
    candidate.history !== null &&
    typeof candidate.history === "object" &&
    Array.isArray(candidate.rescueEvents)
  );
}

interface GeneratedState {
  event: WeekRescueEvent;
  recommendedOptionId: string | null;
  deadlinesAtRisk: DeadlineRiskSummary[];
  hasFullyFeasibleOption: boolean;
}

interface WeekRescuePanelProps {
  workspace: PlannerWorkspaceState;
  onApplied: (result: Extract<ApplyRescueResponse, { ok: true }>) => void;
  onGoToPlan: () => void;
}

export default function WeekRescuePanel({
  workspace,
  onApplied,
  onGoToPlan,
}: WeekRescuePanelProps) {
  const [initialNow] = useState(() =>
    getLocalNowInTimezone(workspace.availability.timezone)
  );
  const [initialCutoff] = useState(() => getDefaultRecoveryCutoff(workspace));
  const [initialBlocked] = useState(() =>
    getDefaultBlockedWindow(workspace.weekStartDate, initialNow)
  );
  const [initialRecoverable] = useState(() =>
    workspace.schedule
      ? getRecoverableMissedSessions(
          workspace.schedule,
          initialNow,
          workspace.rescueEvents
        )
      : { unresolvedMissed: [], unconfirmedEnded: [] }
  );

  const [triggerType, setTriggerType] = useState<RescueTriggerType>(() =>
    initialRecoverable.unresolvedMissed.length > 0
      ? "missed_session"
      : "unplanned_commitment"
  );
  const [triggerSummary, setTriggerSummary] = useState("");
  const [effectiveDate, setEffectiveDate] = useState<string>(initialCutoff.date);
  const [effectiveTime, setEffectiveTime] = useState(initialCutoff.timeInput);
  const [effectiveEndOfDay, setEffectiveEndOfDay] = useState(
    initialCutoff.endOfDay
  );

  // Blocked time starts UNTICKED by default and uses a future default slot.
  const [hasBlockedWindow, setHasBlockedWindow] = useState(false);
  const [blockedDate, setBlockedDate] = useState<string>(initialBlocked.date);
  const [blockedStart, setBlockedStart] = useState(initialBlocked.startTime);
  const [blockedEnd, setBlockedEnd] = useState(initialBlocked.endTime);
  const [blockedEndOfDay, setBlockedEndOfDay] = useState(
    initialBlocked.endOfDay
  );
  const [blockedReason, setBlockedReason] = useState("");

  const [affectedActivityIds, setAffectedActivityIds] = useState<string[]>([]);
  // Preselect only unresolved directly missed sessions (unconfirmed ended remain unchecked).
  const [selectedMissedSessionIds, setSelectedMissedSessionIds] = useState<
    string[]
  >(() => initialRecoverable.unresolvedMissed.map((s) => s.id));
  const [showMoreOptions, setShowMoreOptions] = useState(false);

  const [isGenerating, setIsGenerating] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<ValidationIssue[]>([]);
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalValidationErrors, setModalValidationErrors] = useState<
    ValidationIssue[]
  >([]);
  const [generated, setGenerated] = useState<GeneratedState | null>(null);

  const activeActivities = workspace.activities.filter(
    (a) => a.status === "active"
  );
  const appliedRescues = workspace.rescueEvents.filter(
    (e) => e.status === "applied"
  );
  const recoverableMissed = workspace.schedule
    ? getRecoverableMissedSessions(
        workspace.schedule,
        getLocalNowInTimezone(workspace.availability.timezone),
        workspace.rescueEvents
      )
    : { unresolvedMissed: [], unconfirmedEnded: [] };
  const eligibleMissedSessions = [
    ...recoverableMissed.unresolvedMissed,
    ...recoverableMissed.unconfirmedEnded,
  ];
  const unresolvedMissedIdSet = new Set(
    recoverableMissed.unresolvedMissed.map((s) => s.id)
  );

  function toggleMissedSession(id: string) {
    setSelectedMissedSessionIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  const currentTriggerMeta =
    TRIGGER_OPTIONS.find((t) => t.value === triggerType) ?? TRIGGER_OPTIONS[0];

  function toggleAffectedActivity(id: string) {
    setAffectedActivityIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    if (!workspace.schedule || isGenerating || isApplying) return;

    const localErrors: ValidationIssue[] = [];
    const summaryTrimmed = triggerSummary.trim();
    if (summaryTrimmed.length === 0) {
      localErrors.push({
        severity: "error",
        code: "MISSING_SUMMARY",
        field: "triggerSummary",
        message: "Tell us briefly what changed in your week.",
      });
    }

    const effMin = effectiveEndOfDay ? 1440 : timeInputToMinutes(effectiveTime);
    if (effMin === null) {
      localErrors.push({
        severity: "error",
        code: "INVALID_EFFECTIVE_MINUTE",
        field: "effectiveMinute",
        message: "Enter a valid start time for recovery.",
      });
    }

    let blockedWindow: WeekRescueEvent["blockedWindow"];
    if (hasBlockedWindow) {
      const bStart = timeInputToMinutes(blockedStart);
      const bEnd = blockedEndOfDay ? 1440 : timeInputToMinutes(blockedEnd);
      if (bStart === null || bEnd === null) {
        localErrors.push({
          severity: "error",
          code: "INVALID_TIME_RANGE",
          field: "blockedWindow.timeRange",
          message: "Enter valid start and end times for the unavailable window.",
        });
      } else if (bEnd <= bStart) {
        localErrors.push({
          severity: "error",
          code: "NON_POSITIVE_DURATION",
          field: "blockedWindow.timeRange",
          message: "End time must be after start time.",
        });
      } else {
        blockedWindow = {
          date: blockedDate.trim(),
          timeRange: { startMinute: bStart, endMinute: bEnd },
          reason: blockedReason.trim() || summaryTrimmed,
        };
      }
    }

    if (
      triggerType === "missed_session" &&
      selectedMissedSessionIds.length === 0 &&
      !hasBlockedWindow
    ) {
      localErrors.push({
        severity: "error",
        code: "MISSING_MISSED_SELECTION",
        field: "missedSessionIds",
        message:
          "Select at least one missed session (or block a time window) so TrueWeek knows what to recover.",
      });
    }

    if (localErrors.length > 0 || effMin === null) {
      setValidationErrors(localErrors);
      setErrorMessage(localErrors[0]?.message ?? "Please check your inputs.");
      return;
    }

    const selectedActivityIds = new Set(affectedActivityIds);
    if (triggerType === "missed_session" && workspace.schedule) {
      const sessMap = new Map(workspace.schedule.sessions.map((s) => [s.id, s]));
      for (const sid of selectedMissedSessionIds) {
        const s = sessMap.get(sid);
        if (s && s.sourceType === "activity") {
          selectedActivityIds.add(s.sourceId);
        }
      }
    }

    const pendingEvent: WeekRescueEvent = {
      id: createId("rsc"),
      weekStartDate: workspace.weekStartDate,
      triggerType,
      triggerSummary: summaryTrimmed,
      effectiveDate: effectiveDate.trim(),
      effectiveMinute: effMin,
      affectedActivityIds: [...selectedActivityIds],
      ...(blockedWindow ? { blockedWindow } : {}),
      sourceScheduleVersion: workspace.schedule.version,
      options: [],
      status: "pending",
      createdAt: new Date().toISOString(),
    };

    setIsGenerating(true);
    setErrorMessage(null);
    setValidationErrors([]);
    setModalError(null);
    setModalValidationErrors([]);

    try {
      const response = await generateRescueAction({
        currentSchedule: workspace.schedule,
        inputs: buildInputsPayload(workspace),
        event: pendingEvent,
        existingRescueEvents: workspace.rescueEvents,
        ...(triggerType === "missed_session" &&
        selectedMissedSessionIds.length > 0
          ? { missedSessionIds: [...selectedMissedSessionIds] }
          : {}),
      });

      if (!response || typeof response !== "object" || typeof response.ok !== "boolean") {
        setGenerated(null);
        setErrorMessage(
          "Received an unexpected response while finding options. Your current plan was not changed."
        );
        return;
      }

      if (!response.ok) {
        setGenerated(null);
        setErrorMessage(response.message);
        setValidationErrors(response.validation?.errors ?? []);
        return;
      }

      if (!isValidRescueResponse(response)) {
        setGenerated(null);
        setErrorMessage(
          "No valid recovery options were returned. Your current plan was not changed."
        );
        return;
      }

      setGenerated({
        event: response.event,
        recommendedOptionId: response.recommendedOptionId,
        deadlinesAtRisk: response.deadlinesAtRisk,
        hasFullyFeasibleOption: response.hasFullyFeasibleOption,
      });
    } catch {
      setGenerated(null);
      setErrorMessage(
        "Couldn’t reach the planner right now. Your current week was not changed."
      );
    } finally {
      setIsGenerating(false);
    }
  }

  async function handleApplySelectedOption(optionId: string) {
    if (!generated || !workspace.schedule || !workspace.history || isApplying) {
      setModalError(
        "A saved schedule is required before applying a new plan. Generate your week plan first."
      );
      return;
    }

    setIsApplying(true);
    setModalError(null);
    setModalValidationErrors([]);

    try {
      const response = await applyRescueAction({
        currentSchedule: workspace.schedule,
        history: workspace.history,
        inputs: buildInputsPayload(workspace),
        event: generated.event,
        selectedOptionId: optionId,
      });

      if (!response || typeof response !== "object" || typeof response.ok !== "boolean") {
        setModalError(
          "Received an unexpected response while saving your new plan. Nothing was changed."
        );
        return;
      }

      if (!response.ok) {
        setModalError(response.message);
        setModalValidationErrors(response.validation?.errors ?? []);
        return;
      }

      if (!isValidApplyResponse(response)) {
        setModalError(
          "The updated plan came back incomplete. Your previous plan was kept safely."
        );
        return;
      }

      setGenerated(null);
      setModalError(null);
      setModalValidationErrors([]);
      setTriggerSummary("");
      setBlockedReason("");
      setAffectedActivityIds([]);
      setSelectedMissedSessionIds([]);
      onApplied(response);
    } catch {
      setModalError(
        "Couldn’t apply this plan right now. Your previous schedule was kept safely."
      );
    } finally {
      setIsApplying(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Forest-Green Hero Banner */}
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#082D1C] via-[#0D3E27] to-[#14532D] p-6 text-white shadow-[0_18px_50px_-28px_rgba(8,45,28,0.55)] sm:p-7">
        <div
          className="pointer-events-none absolute -top-16 -right-12 h-56 w-56 rounded-full bg-[#4ADE80]/20 blur-3xl"
          aria-hidden="true"
        />
        <div className="relative">
          <p className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-[#86EFAC]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#86EFAC]" />
            Week Rescue
          </p>
          <h2 className="mt-3 text-2xl font-semibold leading-tight tracking-tight text-white sm:text-3xl">
            Your week just broke.{" "}
            <span className="text-[#86EFAC]">Let&apos;s fix it calmly.</span>
          </h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-[#D1E7DA]">
            Tell us what changed and we&apos;ll give you three simple ways to
            recover. Your fixed classes never move, and you can undo anytime.
          </p>
        </div>
      </section>

      {/* No active schedule guard */}
      {!workspace.schedule ? (
        <section className="rounded-3xl border border-amber-200 bg-amber-50/75 p-6 text-center">
          <h3 className="text-base font-semibold text-amber-950">
            Build your weekly plan first
          </h3>
          <p className="mx-auto mt-1.5 max-w-lg text-xs leading-6 text-amber-900 sm:text-sm">
            Week Rescue adjusts an existing plan. Go back to Plan and generate
            your week first.
          </p>
          <button
            type="button"
            onClick={onGoToPlan}
            className="mt-4 inline-flex h-10 items-center justify-center rounded-full bg-[#14532D] px-6 text-xs font-semibold text-white hover:bg-[#0B3622] cursor-pointer"
          >
            Go to Plan
          </button>
        </section>
      ) : (
        <>
          {/* Error Banner */}
          {errorMessage && (
            <div
              role="alert"
              className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-xs text-rose-950 sm:text-sm"
            >
              <p className="font-semibold">Couldn&apos;t find a new plan</p>
              <p className="mt-1 text-xs leading-relaxed text-rose-900">
                {errorMessage}
              </p>
              {validationErrors.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-rose-900">
                  {validationErrors.map((err, idx) => (
                    <li key={`${err.code}-${err.field}-${idx}`}>
                      {err.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Clean, Simple Trigger Form */}
          <form
            onSubmit={handleGenerate}
            noValidate
            className="rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-[#082D1C]">
                What changed in your week?
              </h3>
              <span className="rounded-full border border-[#CFE3D6] bg-[#F6FBF7] px-2.5 py-0.5 font-mono text-[10px] font-medium text-[#3F5E4E]">
                Plan v{workspace.schedule.version}
              </span>
            </div>

            <div className="mt-4 space-y-4">
              <div className="grid gap-4 lg:grid-cols-2">
                <div>
                  <label
                    htmlFor="rescue-summary"
                    className="block text-xs font-semibold text-[#082D1C]"
                  >
                    Describe what happened
                  </label>
                  <input
                    id="rescue-summary"
                    type="text"
                    value={triggerSummary}
                    onChange={(e) => setTriggerSummary(e.target.value)}
                    placeholder={currentTriggerMeta.example}
                    className="mt-1.5 h-11 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3.5 text-sm text-[#082D1C] focus:border-[#14532D] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="rescue-trigger-type"
                    className="block text-xs font-semibold text-[#082D1C]"
                  >
                    What kind of change was it?
                  </label>
                  <select
                    id="rescue-trigger-type"
                    value={triggerType}
                    onChange={(e) => {
                      const next = e.target.value as RescueTriggerType;
                      setTriggerType(next);
                      if (next === "missed_session") {
                        setSelectedMissedSessionIds((prev) => {
                          const merged = new Set(prev);
                          for (const s of recoverableMissed.unresolvedMissed) {
                            merged.add(s.id);
                          }
                          return [...merged];
                        });
                      }
                    }}
                    className="mt-1.5 h-11 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C] focus:border-[#14532D] focus:bg-white focus:outline-none"
                  >
                    {TRIGGER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Explicit missed-session picker (never auto-selected) */}
              {triggerType === "missed_session" && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50/75 p-4">
                  <p className="text-xs font-semibold text-amber-950">
                    Which planned session(s) did you miss?
                  </p>
                  <p className="mt-0.5 text-[11px] text-amber-900">
                    Sessions already marked Missed are preselected. Unchecked
                    sessions stay untouched.
                  </p>
                  {eligibleMissedSessions.length === 0 ? (
                    <p className="mt-2 rounded-xl border border-dashed border-amber-300 bg-white px-3 py-2 text-xs text-amber-900">
                      No missed or ended unconfirmed activity sessions yet in
                      your configured timezone ({workspace.availability.timezone}).
                      You can still block unavailable time below.
                    </p>
                  ) : (
                    <ul className="mt-2.5 space-y-1.5">
                      {eligibleMissedSessions.map((sess) => {
                        const checked = selectedMissedSessionIds.includes(
                          sess.id
                        );
                        const isDirectMissed = unresolvedMissedIdSet.has(
                          sess.id
                        );
                        return (
                          <li key={sess.id}>
                            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-amber-200 bg-white px-3 py-2 text-xs text-[#082D1C] hover:border-amber-400">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleMissedSession(sess.id)}
                                className="accent-[#14532D]"
                              />
                              <span className="min-w-0 flex-1 font-semibold">
                                {sess.title}
                                {isDirectMissed && (
                                  <span className="ml-2 inline-flex rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-900">
                                    Marked missed
                                  </span>
                                )}
                              </span>
                              <span className="shrink-0 font-mono text-[11px] text-[#3F5E4E]">
                                {sess.date}{" "}
                                {minutesToTimeLabel(sess.timeRange.startMinute)}
                                –{minutesToTimeLabel(sess.timeRange.endMinute)} (
                                {formatDuration(sess.durationMinutes)})
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}

              {/* Optional lost time window */}
              <div className="rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-4">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#082D1C] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hasBlockedWindow}
                    onChange={(e) => setHasBlockedWindow(e.target.checked)}
                    className="accent-[#14532D]"
                  />
                  Block a time when you&apos;re unavailable
                </label>

                {hasBlockedWindow && (
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    <div>
                      <label
                        htmlFor="rescue-blk-date"
                        className="block text-[11px] font-semibold text-[#3F5E4E]"
                      >
                        Date
                      </label>
                      <input
                        id="rescue-blk-date"
                        type="date"
                        value={blockedDate}
                        onChange={(e) => setBlockedDate(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="rescue-blk-start"
                        className="block text-[11px] font-semibold text-[#3F5E4E]"
                      >
                        From
                      </label>
                      <input
                        id="rescue-blk-start"
                        type="time"
                        value={blockedStart}
                        onChange={(e) => setBlockedStart(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="rescue-blk-end"
                        className="block text-[11px] font-semibold text-[#3F5E4E]"
                      >
                        Until
                      </label>
                      <input
                        id="rescue-blk-end"
                        type="time"
                        value={blockedEnd}
                        disabled={blockedEndOfDay}
                        onChange={(e) => setBlockedEnd(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C] disabled:opacity-60"
                      />
                      <label className="mt-1 inline-flex items-center gap-1 text-[10px] text-[#567565]">
                        <input
                          type="checkbox"
                          checked={blockedEndOfDay}
                          onChange={(e) => setBlockedEndOfDay(e.target.checked)}
                          className="accent-[#14532D]"
                        />
                        End of day (24:00)
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {/* Visible recovery cutoff summary (never silently hidden or reset) */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#DCECE1] bg-[#ECFDF5]/60 px-3.5 py-2.5 text-xs text-[#14532D]">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <ClockIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Recovery starts{" "}
                    <strong className="font-semibold text-[#082D1C]">
                      {effectiveDate}
                    </strong>{" "}
                    at{" "}
                    <strong className="font-semibold text-[#082D1C]">
                      {effectiveEndOfDay
                        ? "12:00 AM (end of day)"
                        : minutesToTimeLabel(
                            timeInputToMinutes(effectiveTime) ?? 0
                          )}
                    </strong>{" "}
                    ({workspace.availability.timezone}) — earlier sessions stay
                    locked.
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setShowMoreOptions((prev) => !prev)}
                  className="font-semibold underline underline-offset-2 hover:text-[#082D1C] cursor-pointer"
                >
                  {showMoreOptions ? "Hide options" : "Adjust time"}
                </button>
              </div>

              {/* Collapsible extra controls */}
              <button
                type="button"
                onClick={() => setShowMoreOptions((prev) => !prev)}
                className="flex w-full items-center justify-between rounded-xl border border-[#DCECE1] bg-[#F6FBF7] px-3.5 py-2 text-xs font-semibold text-[#14532D] transition-colors hover:bg-[#E9F3EC] cursor-pointer"
              >
                <span>More options</span>
                <span className="text-[11px] font-medium text-[#567565]">
                  {showMoreOptions
                    ? "Hide"
                    : "Recovery cutoff · Blocked label · Affected goals"}
                </span>
              </button>

              {showMoreOptions && (
                <div className="space-y-4 rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="rescue-eff-date"
                        className="block text-[11px] font-semibold text-[#3F5E4E]"
                      >
                        Start recovery on
                      </label>
                      <input
                        id="rescue-eff-date"
                        type="date"
                        value={effectiveDate}
                        onChange={(e) => setEffectiveDate(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="rescue-eff-time"
                        className="block text-[11px] font-semibold text-[#3F5E4E]"
                      >
                        Starting from time
                      </label>
                      <input
                        id="rescue-eff-time"
                        type="time"
                        value={effectiveTime}
                        disabled={effectiveEndOfDay}
                        onChange={(e) => setEffectiveTime(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C] disabled:opacity-60"
                      />
                      <label className="mt-1 inline-flex items-center gap-1 text-[10px] text-[#567565]">
                        <input
                          type="checkbox"
                          checked={effectiveEndOfDay}
                          onChange={(e) =>
                            setEffectiveEndOfDay(e.target.checked)
                          }
                          className="accent-[#14532D]"
                        />
                        End of day (24:00)
                      </label>
                    </div>
                  </div>

                  {hasBlockedWindow && (
                    <div>
                      <label
                        htmlFor="rescue-blk-reason"
                        className="block text-[11px] font-semibold text-[#3F5E4E]"
                      >
                        Blocked time label (optional)
                      </label>
                      <input
                        id="rescue-blk-reason"
                        type="text"
                        value={blockedReason}
                        onChange={(e) => setBlockedReason(e.target.value)}
                        placeholder="e.g. Clinic visit, extra work shift"
                        className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C]"
                      />
                    </div>
                  )}

                  {activeActivities.length > 0 && (
                    <div>
                      <p className="text-[11px] font-semibold text-[#3F5E4E]">
                        Affected activities (optional)
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {activeActivities.map((act) => {
                          const selected = affectedActivityIds.includes(act.id);
                          return (
                            <button
                              key={act.id}
                              type="button"
                              onClick={() => toggleAffectedActivity(act.id)}
                              className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                                selected
                                  ? "bg-[#14532D] text-white"
                                  : "border border-[#CFE3D6] bg-white text-[#3F5E4E] hover:bg-[#E9F3EC]"
                              }`}
                            >
                              {act.title}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#DCECE1] pt-4">
              <p className="text-xs text-[#567565]">
                Nothing changes until you pick an option and click Apply.
              </p>
              <button
                type="submit"
                disabled={isGenerating || isApplying}
                className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#14532D] px-7 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#0B3622] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
              >
                {isGenerating ? (
                  <>
                    <span
                      className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
                      aria-hidden="true"
                    />
                    Finding options...
                  </>
                ) : (
                  "Find a new plan"
                )}
              </button>
            </div>
          </form>

          {/* Applied Rescue Events */}
          {appliedRescues.length > 0 && (
            <section className="rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.12)] sm:p-6">
              <h3 className="text-base font-semibold text-[#082D1C]">
                Recent rescue changes ({appliedRescues.length})
              </h3>
              <ul className="mt-3 space-y-2.5">
                {appliedRescues.map((evt) => {
                  const chosen = evt.options.find(
                    (o) => o.id === evt.appliedOptionId
                  );
                  return (
                    <li
                      key={evt.id}
                      className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-950"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold">{evt.triggerSummary}</p>
                        <span className="rounded-full border border-amber-300 bg-white px-2.5 py-0.5 text-[10px] font-semibold">
                          Applied
                          {chosen
                            ? ` · ${SIMPLE_STRATEGY_LABEL[chosen.strategy]}`
                            : ""}
                        </span>
                      </div>
                      <p className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-amber-900">
                        <ClockIcon className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          Updated from {evt.effectiveDate} at{" "}
                          {minutesToTimeLabel(evt.effectiveMinute)}
                        </span>
                        {evt.blockedWindow && (
                          <span className="font-mono">
                            · Blocked: {evt.blockedWindow.date}{" "}
                            {minutesToTimeLabel(
                              evt.blockedWindow.timeRange.startMinute
                            )}
                            –
                            {minutesToTimeLabel(
                              evt.blockedWindow.timeRange.endMinute
                            )}
                          </span>
                        )}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Centered Modal with 3 Simple Choices */}
          {generated && (
            <WeekRescueModal
              event={generated.event}
              recommendedOptionId={generated.recommendedOptionId}
              hasFullyFeasibleOption={generated.hasFullyFeasibleOption}
              deadlinesAtRisk={generated.deadlinesAtRisk}
              isApplying={isApplying}
              errorMessage={modalError}
              validationErrors={modalValidationErrors}
              onApply={handleApplySelectedOption}
              onClose={() => {
                if (!isApplying) {
                  setGenerated(null);
                  setModalError(null);
                  setModalValidationErrors([]);
                }
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
