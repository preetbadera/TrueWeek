"use client";

import { useEffect, useState, type FormEvent } from "react";
import { CheckCircleIcon, ClockIcon, LockIcon } from "@/components/Icons";
import { formatDuration, minutesToTimeLabel } from "@/lib/planner/format";
import {
  getDefaultBlockedWindow,
  getLocalNowInTimezone,
} from "@/lib/planner/session-status";
import type {
  FixedCommitmentType,
  IsoDate,
  ValidationIssue,
} from "@/lib/planner/types";
import {
  dedupeValidationErrors,
  type CommitmentVerdict,
  type ProposedCommitment,
  type SimulationConflict,
  type SimulationSuccess,
} from "@/lib/scheduler/what-if";

const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTH_LABELS = [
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

const COMMITMENT_TYPE_OPTIONS: { value: FixedCommitmentType; label: string }[] = [
  { value: "other", label: "Other" },
  { value: "work_shift", label: "Work shift" },
  { value: "lecture", label: "Lecture" },
  { value: "lab", label: "Lab" },
  { value: "seminar", label: "Seminar" },
  { value: "exam", label: "Exam" },
  { value: "appointment", label: "Appointment" },
  { value: "commute", label: "Commute" },
];

const VERDICT_STYLE: Record<
  CommitmentVerdict,
  { container: string; badge: string; heading: string }
> = {
  fits: {
    container: "border-[#BBF7D0] bg-[#ECFDF5] text-[#082D1C]",
    badge: "bg-[#14532D] text-white",
    heading: "text-[#14532D]",
  },
  fits_with_tradeoffs: {
    container: "border-amber-200 bg-amber-50 text-amber-950",
    badge: "bg-amber-700 text-white",
    heading: "text-amber-950",
  },
  cant_fit: {
    container: "border-rose-200 bg-rose-50 text-rose-950",
    badge: "bg-rose-700 text-white",
    heading: "text-rose-950",
  },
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

const FULL_DAY_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

function formatWeekdayName(isoDate: IsoDate): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  return FULL_DAY_LABELS[dt.getUTCDay()] ?? isoDate;
}

function formatDayOption(isoDate: IsoDate, dayIndex: number): string {
  const [, m, d] = isoDate.split("-").map(Number);
  return `${DAY_LABELS[dayIndex] ?? ""}, ${MONTH_LABELS[m - 1] ?? ""} ${d}`;
}

function parseTimeInput(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function parseOptionalBuffer(
  value: string,
  label: string
): { ok: true; value: number | undefined } | { ok: false; message: string } {
  const trimmed = value.trim();
  if (trimmed === "") return { ok: true, value: undefined };
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      message: `${label} must be a whole number of minutes (0 or more).`,
    };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return {
      ok: false,
      message: `${label} must be a whole number of minutes (0 or more).`,
    };
  }
  return { ok: true, value: parsed };
}

function conflictKindLabel(kind: SimulationConflict["kind"]): string {
  switch (kind) {
    case "fixed_commitment":
      return "Fixed commitment";
    case "protected_break":
      return "Protected break";
    case "blocked_window":
      return "Blocked time";
    case "outside_availability":
      return "Outside hours";
  }
}

interface WhatIfModalProps {
  weekStartDate: IsoDate;
  timezone: string;
  needsRecalculation: boolean;
  isChecking: boolean;
  result: SimulationSuccess | null;
  errorMessage: string | null;
  validationErrors: ValidationIssue[];
  onCheck: (proposed: ProposedCommitment) => void;
  onClearResult: () => void;
  onClose: () => void;
}

export default function WhatIfModal({
  weekStartDate,
  timezone,
  needsRecalculation,
  isChecking,
  result,
  errorMessage,
  validationErrors,
  onCheck,
  onClearResult,
  onClose,
}: WhatIfModalProps) {
  const [defaults] = useState(() => {
    const nowInTz = getLocalNowInTimezone(timezone);
    return getDefaultBlockedWindow(weekStartDate, nowInTz, 60);
  });

  const [title, setTitle] = useState("");
  const [date, setDate] = useState<IsoDate>(defaults.date);
  const [startTime, setStartTime] = useState(defaults.startTime);
  const [endTime, setEndTime] = useState(defaults.endTime);
  const [type, setType] = useState<FixedCommitmentType>("other");
  const [showBuffers, setShowBuffers] = useState(false);
  const [bufferBefore, setBufferBefore] = useState("");
  const [bufferAfter, setBufferAfter] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const weekDates = Array.from({ length: 7 }, (_, i) => ({
    iso: addIsoDays(weekStartDate, i),
    label: formatDayOption(addIsoDays(weekStartDate, i), i),
  }));

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !isChecking) {
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isChecking, onClose]);

  function clearFeedback() {
    setFormError(null);
    if (result || errorMessage || validationErrors.length > 0) {
      onClearResult();
    }
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isChecking || needsRecalculation) return;

    const startMinute = parseTimeInput(startTime);
    const endMinute = parseTimeInput(endTime);
    if (startMinute === null || endMinute === null) {
      setFormError("Please enter valid start and end times.");
      return;
    }
    if (endMinute <= startMinute) {
      setFormError("End time must be after start time on the same day.");
      return;
    }

    const beforeRes = parseOptionalBuffer(bufferBefore, "Before buffer");
    if (!beforeRes.ok) {
      setFormError(beforeRes.message);
      return;
    }
    const afterRes = parseOptionalBuffer(bufferAfter, "After buffer");
    if (!afterRes.ok) {
      setFormError(afterRes.message);
      return;
    }

    setFormError(null);
    const trimmedTitle = title.trim();
    const proposed: ProposedCommitment = {
      ...(trimmedTitle ? { title: trimmedTitle } : {}),
      type,
      date,
      timeRange: { startMinute, endMinute },
      ...(beforeRes.value !== undefined
        ? { bufferBeforeMinutes: beforeRes.value }
        : {}),
      ...(afterRes.value !== undefined
        ? { bufferAfterMinutes: afterRes.value }
        : {}),
    };
    onCheck(proposed);
  }

  const rawDisplayError = formError ?? errorMessage;
  const activeValidationErrors = formError ? [] : validationErrors;
  const dedupedError = rawDisplayError
    ? dedupeValidationErrors(rawDisplayError, activeValidationErrors)
    : null;

  const hardConflicts = result
    ? result.conflicts.filter((c) => c.kind !== "outside_availability")
    : [];
  const outsideAvailabilityConflicts = result
    ? result.conflicts.filter((c) => c.kind === "outside_availability")
    : [];

  const tradeoffChips: {
    key: string;
    label: string;
    tone: "positive" | "neutral" | "amber" | "rose";
  }[] = [];

  if (result) {
    if (result.fixedShortfallAddedMinutes > 0) {
      tradeoffChips.push({
        key: "fixed-short",
        label: `${formatDuration(result.fixedShortfallAddedMinutes)} fixed work unscheduled`,
        tone: "rose",
      });
    }
    if (result.minimumShortfallAddedMinutes > 0) {
      tradeoffChips.push({
        key: "min-short",
        label: `${formatDuration(result.minimumShortfallAddedMinutes)} below minimum targets`,
        tone: "rose",
      });
    }
    if (result.deadlineRisks.length > 0) {
      tradeoffChips.push({
        key: "deadline",
        label: `${result.deadlineRisks.length} ${
          result.deadlineRisks.length === 1 ? "deadline" : "deadlines"
        } at risk`,
        tone: "rose",
      });
    }
    if (result.outsideAvailabilityMinutes > 0) {
      tradeoffChips.push({
        key: "outside-hours",
        label: `${formatDuration(result.outsideAvailabilityMinutes)} beyond usual hours`,
        tone: "amber",
      });
    }
    if (result.flexibleMinutesReduced > 0) {
      tradeoffChips.push({
        key: "flex-cut",
        label: `${formatDuration(result.flexibleMinutesReduced)} flexible work trimmed`,
        tone: "amber",
      });
    }
    if (result.diff.movedSessions.length === 0) {
      tradeoffChips.push({
        key: "moves-nothing",
        label: "Moves nothing",
        tone: result.verdict === "fits" ? "positive" : "neutral",
      });
    }
    if (result.diff.shortenedSessions.length > 0) {
      tradeoffChips.push({
        key: "shortened",
        label: `Shortens ${result.diff.shortenedSessions.length} ${
          result.diff.shortenedSessions.length === 1 ? "session" : "sessions"
        }`,
        tone: "amber",
      });
    }
    if (result.lateEveningMinutesAdded > 0) {
      tradeoffChips.push({
        key: "late",
        label: `+${formatDuration(result.lateEveningMinutesAdded)} late evening`,
        tone: "amber",
      });
    }
    if (result.restDayMinutesAdded > 0) {
      tradeoffChips.push({
        key: "rest",
        label: `+${formatDuration(result.restDayMinutesAdded)} on rest day`,
        tone: "amber",
      });
    }
    if (result.freeTimeReducedMinutes > 0) {
      tradeoffChips.push({
        key: "free",
        label: `Uses ${formatDuration(result.freeTimeReducedMinutes)} open time`,
        tone: result.verdict === "fits" ? "positive" : "neutral",
      });
    }
  }

  const chipToneClass = {
    positive: "border-[#BBF7D0] bg-white text-[#14532D]",
    neutral: "border-[#DCECE1] bg-[#F6FBF7] text-[#2F4F3E]",
    amber: "border-amber-200 bg-white text-amber-950",
    rose: "border-rose-200 bg-white text-rose-950",
  } as const;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#062215]/60 p-4 backdrop-blur-xs"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isChecking) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="whatif-modal-title"
        aria-describedby="whatif-modal-description"
        className="relative flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-[#CFE3D6] bg-white shadow-[0_32px_80px_-24px_rgba(6,34,21,0.55)]"
      >
        {/* Header */}
        <div className="bg-gradient-to-br from-[#082D1C] via-[#0D3E27] to-[#14532D] px-6 py-5 text-white sm:px-7">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#86EFAC]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#86EFAC]" />
                What-if check
              </p>
              <h2
                id="whatif-modal-title"
                className="mt-2.5 text-2xl font-semibold tracking-tight text-white"
              >
                Can I say yes?
              </h2>
              <p
                id="whatif-modal-description"
                className="mt-1.5 text-sm leading-6 text-[#D1E7DA]"
              >
                Test a new commitment before committing. Nothing is saved or
                changed on your week.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={isChecking}
              aria-label="Close modal"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/20 bg-white/10 text-sm text-white transition-colors hover:bg-white/20 disabled:opacity-40 cursor-pointer"
            >
              ×
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <form
          onSubmit={handleSubmit}
          className="flex flex-1 flex-col overflow-hidden"
        >
          <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5 sm:px-7">
            {needsRecalculation && (
              <div
                role="status"
                className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-950"
              >
                You changed your planner inputs. Regenerate your week first so
                this check reflects your latest plan.
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label
                  htmlFor="whatif-title"
                  className="block text-xs font-semibold text-[#082D1C]"
                >
                  Title <span className="font-normal text-[#567565]">(optional)</span>
                </label>
                <input
                  id="whatif-title"
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    clearFeedback();
                  }}
                  placeholder="e.g. Library shift"
                  className="mt-1 h-10 w-full rounded-xl border border-[#CFE3D6] bg-white px-3 text-sm text-[#082D1C] placeholder:text-[#7D9B8B] focus:border-[#14532D] focus:outline-none focus:ring-2 focus:ring-[#14532D]/15"
                />
              </div>

              <div>
                <label
                  htmlFor="whatif-day"
                  className="block text-xs font-semibold text-[#082D1C]"
                >
                  Day
                </label>
                <select
                  id="whatif-day"
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    clearFeedback();
                  }}
                  className="mt-1 h-10 w-full rounded-xl border border-[#CFE3D6] bg-white px-3 text-sm text-[#082D1C] focus:border-[#14532D] focus:outline-none focus:ring-2 focus:ring-[#14532D]/15"
                >
                  {weekDates.map((d) => (
                    <option key={d.iso} value={d.iso}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="whatif-type"
                  className="block text-xs font-semibold text-[#082D1C]"
                >
                  Type
                </label>
                <select
                  id="whatif-type"
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value as FixedCommitmentType);
                    clearFeedback();
                  }}
                  className="mt-1 h-10 w-full rounded-xl border border-[#CFE3D6] bg-white px-3 text-sm text-[#082D1C] focus:border-[#14532D] focus:outline-none focus:ring-2 focus:ring-[#14532D]/15"
                >
                  {COMMITMENT_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="whatif-start"
                  className="block text-xs font-semibold text-[#082D1C]"
                >
                  Start time
                </label>
                <input
                  id="whatif-start"
                  type="time"
                  required
                  value={startTime}
                  onChange={(e) => {
                    setStartTime(e.target.value);
                    clearFeedback();
                  }}
                  className="mt-1 h-10 w-full rounded-xl border border-[#CFE3D6] bg-white px-3 text-sm text-[#082D1C] focus:border-[#14532D] focus:outline-none focus:ring-2 focus:ring-[#14532D]/15"
                />
              </div>

              <div>
                <label
                  htmlFor="whatif-end"
                  className="block text-xs font-semibold text-[#082D1C]"
                >
                  End time
                </label>
                <input
                  id="whatif-end"
                  type="time"
                  required
                  value={endTime}
                  onChange={(e) => {
                    setEndTime(e.target.value);
                    clearFeedback();
                  }}
                  className="mt-1 h-10 w-full rounded-xl border border-[#CFE3D6] bg-white px-3 text-sm text-[#082D1C] focus:border-[#14532D] focus:outline-none focus:ring-2 focus:ring-[#14532D]/15"
                />
              </div>
            </div>

            {/* Collapsible Optional Travel / Buffer Time */}
            <div className="rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] px-3.5 py-2.5">
              <button
                type="button"
                aria-expanded={showBuffers}
                onClick={() => setShowBuffers((prev) => !prev)}
                className="flex w-full items-center justify-between text-left text-xs font-semibold text-[#2F4F3E] cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <ClockIcon className="h-3.5 w-3.5 text-[#567565]" />
                  Travel / buffer time{" "}
                  <span className="font-normal text-[#567565]">(optional)</span>
                </span>
                <span className="text-[11px] font-medium text-[#14532D]">
                  {showBuffers ? "Hide" : "Add"}
                </span>
              </button>

              {showBuffers && (
                <div className="mt-3 grid grid-cols-2 gap-3 border-t border-[#DCECE1] pt-3">
                  <div>
                    <label
                      htmlFor="whatif-buf-before"
                      className="block text-[11px] font-medium text-[#2F4F3E]"
                    >
                      Before (min)
                    </label>
                    <input
                      id="whatif-buf-before"
                      type="number"
                      min={0}
                      step={1}
                      inputMode="numeric"
                      value={bufferBefore}
                      onChange={(e) => {
                        setBufferBefore(e.target.value);
                        clearFeedback();
                      }}
                      placeholder="0"
                      className="mt-1 h-9 w-full rounded-xl border border-[#CFE3D6] bg-white px-2.5 text-sm text-[#082D1C] placeholder:text-[#7D9B8B] focus:border-[#14532D] focus:outline-none focus:ring-2 focus:ring-[#14532D]/15"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="whatif-buf-after"
                      className="block text-[11px] font-medium text-[#2F4F3E]"
                    >
                      After (min)
                    </label>
                    <input
                      id="whatif-buf-after"
                      type="number"
                      min={0}
                      step={1}
                      inputMode="numeric"
                      value={bufferAfter}
                      onChange={(e) => {
                        setBufferAfter(e.target.value);
                        clearFeedback();
                      }}
                      placeholder="0"
                      className="mt-1 h-9 w-full rounded-xl border border-[#CFE3D6] bg-white px-2.5 text-sm text-[#082D1C] placeholder:text-[#7D9B8B] focus:border-[#14532D] focus:outline-none focus:ring-2 focus:ring-[#14532D]/15"
                    />
                  </div>
                </div>
              )}
            </div>

            {dedupedError && (
              <div
                role="alert"
                className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-950"
              >
                <p className="font-semibold">Couldn&apos;t check this time</p>
                <p className="mt-0.5 text-rose-900">{dedupedError.message}</p>
                {dedupedError.extras.length > 0 && (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-rose-900">
                    {dedupedError.extras.map((err, idx) => (
                      <li key={`${err.code}-${idx}`}>{err.message}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {result && (
              <div
                aria-live="polite"
                className={`space-y-3 rounded-2xl border p-4 ${VERDICT_STYLE[result.verdict].container}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${VERDICT_STYLE[result.verdict].badge}`}
                  >
                    {result.verdict === "fits" ? (
                      <CheckCircleIcon className="h-3.5 w-3.5" />
                    ) : result.verdict === "cant_fit" ? (
                      <LockIcon className="h-3.5 w-3.5" />
                    ) : (
                      <ClockIcon className="h-3.5 w-3.5" />
                    )}
                    {result.verdictLabel}
                  </span>
                  <span className="text-[11px] font-medium opacity-80">
                    {formatDuration(result.proposed.durationMinutes)} ·{" "}
                    {minutesToTimeLabel(result.proposed.timeRange.startMinute)}–
                    {minutesToTimeLabel(result.proposed.timeRange.endMinute)}
                  </span>
                </div>

                <p
                  className={`text-sm font-medium leading-relaxed ${VERDICT_STYLE[result.verdict].heading}`}
                >
                  {result.summary}
                </p>

                {tradeoffChips.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {tradeoffChips.map((chip) => (
                      <span
                        key={chip.key}
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${chipToneClass[chip.tone]}`}
                      >
                        {chip.label}
                      </span>
                    ))}
                  </div>
                )}

                {result.diff.movedSessions.length > 0 && (
                  <div className="space-y-1.5 border-t border-current/15 pt-2.5 text-xs">
                    <p className="font-semibold">What moves</p>
                    <ul className="space-y-1 opacity-90">
                      {result.diff.movedSessions.map((m) => (
                        <li
                          key={`${m.sessionId}-${m.fromDate}-${m.fromRange.startMinute}-${m.toDate}-${m.toRange.startMinute}`}
                        >
                          <span className="font-medium">{m.title}:</span>{" "}
                          {formatWeekdayName(m.fromDate)}{" "}
                          {minutesToTimeLabel(m.fromRange.startMinute)} →{" "}
                          {formatWeekdayName(m.toDate)}{" "}
                          {minutesToTimeLabel(m.toRange.startMinute)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {hardConflicts.length > 0 && (
                  <div className="space-y-1.5 border-t border-rose-200/70 pt-2.5 text-xs">
                    <p className="font-semibold text-rose-950">Conflicts</p>
                    <ul className="space-y-1 text-rose-900">
                      {hardConflicts.map((c) => (
                        <li key={`${c.kind}-${c.id}-${c.date}-${c.timeRange.startMinute}`}>
                          <span className="font-medium">
                            {conflictKindLabel(c.kind)}:
                          </span>{" "}
                          {c.title} ({minutesToTimeLabel(c.timeRange.startMinute)}
                          –{minutesToTimeLabel(c.timeRange.endMinute)})
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {outsideAvailabilityConflicts.length > 0 && (
                  <div className="space-y-1.5 border-t border-amber-200/80 pt-2.5 text-xs">
                    <p className="font-semibold">Beyond usual hours</p>
                    <ul className="space-y-1 opacity-90">
                      {outsideAvailabilityConflicts.map((c) => (
                        <li key={`${c.kind}-${c.id}-${c.date}-${c.timeRange.startMinute}`}>
                          {formatWeekdayName(c.date)}{" "}
                          {minutesToTimeLabel(c.timeRange.startMinute)}–
                          {minutesToTimeLabel(c.timeRange.endMinute)} (
                          {formatDuration(
                            c.timeRange.endMinute - c.timeRange.startMinute
                          )}{" "}
                          outside usual hours)
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {result.deadlineRisks.length > 0 && (
                  <div className="space-y-1.5 border-t border-rose-200/70 pt-2.5 text-xs">
                    <p className="font-semibold text-rose-950">Deadline risk</p>
                    <ul className="space-y-1 text-rose-900">
                      {result.deadlineRisks.map((d) => (
                        <li key={d.activityId}>
                          {d.activityTitle} (due {d.dueDate}) —{" "}
                          {formatDuration(d.addedShortfallMinutes)} more short
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {result.suggestedAlternative && (
                  <div className="rounded-xl border border-[#BBF7D0] bg-[#ECFDF5] px-3 py-2.5 text-xs text-[#082D1C]">
                    <p className="font-semibold text-[#14532D]">
                      Better time:{" "}
                      {formatWeekdayName(result.suggestedAlternative.date)}{" "}
                      {minutesToTimeLabel(
                        result.suggestedAlternative.timeRange.startMinute
                      )}
                      –
                      {minutesToTimeLabel(
                        result.suggestedAlternative.timeRange.endMinute
                      )}
                    </p>
                    <p className="mt-0.5 text-[#14532D]/90">
                      {result.suggestedAlternative.movedSessionCount === 0
                        ? "Moves nothing"
                        : `Moves ${result.suggestedAlternative.movedSessionCount} ${
                            result.suggestedAlternative.movedSessionCount === 1
                              ? "session"
                              : "sessions"
                          }`}{" "}
                      · Suggestion only — not added or saved
                    </p>
                  </div>
                )}
              </div>
            )}

            <p className="text-[11px] text-[#567565]">
              Preview only — nothing is added to your week or saved. Your undo
              history stays untouched.
            </p>
          </div>

          {/* Footer */}
          <div className="flex flex-col-reverse gap-2 border-t border-[#DCECE1] bg-[#F6FBF7] px-6 py-4 sm:flex-row sm:items-center sm:justify-end sm:px-7">
            <button
              type="button"
              onClick={onClose}
              disabled={isChecking}
              className="inline-flex h-10 items-center justify-center rounded-full border border-[#CFE3D6] bg-white px-5 text-xs font-semibold text-[#082D1C] transition-colors hover:bg-[#E9F3EC] disabled:opacity-40 cursor-pointer"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={isChecking || needsRecalculation}
              className="inline-flex h-10 items-center justify-center rounded-full bg-[#0B3622] px-5 text-xs font-semibold text-white transition-colors hover:bg-[#14532D] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
            >
              {isChecking ? "Checking..." : "Check fit"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
