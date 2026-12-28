"use client";

import { useEffect, useState } from "react";
import { CheckCircleIcon, LockIcon } from "@/components/Icons";
import { formatDuration, minutesToTimeLabel } from "@/lib/planner/format";
import {
  buildOptionTradeoffIndicators,
  firstSentence,
  formatDiffSummary,
  formatGoalAdjustmentBadge,
  getDiffCounts,
  getImpactLabel,
  getOptionDisplayTitle,
  getOtherShortfallMinutes,
  getTotalDeferredMinutes,
  selectTopThreeOptions,
  type TradeoffTone,
} from "@/lib/planner/rescue-display";
import type {
  DeadlineRiskSummary,
  ValidationIssue,
  WeekRescueEvent,
} from "@/lib/planner/types";
import type { RecoveryCost } from "@/lib/scheduler/types";

export { selectTopThreeOptions };

const OPTION_ACCENT_CLASS: Record<number, string> = {
  0: "bg-[#DCFCE7] text-[#0B3622]",
  1: "bg-amber-100 text-amber-900",
  2: "bg-sky-100 text-sky-900",
};

const CHIP_TONE_CLASS: Record<TradeoffTone, string> = {
  positive: "border-[#BBF7D0] bg-[#ECFDF5] text-[#14532D]",
  neutral: "border-[#DCECE1] bg-[#F6FBF7] text-[#2F4F3E]",
  amber: "border-amber-200 bg-amber-50 text-amber-950",
  rose: "border-rose-200 bg-rose-50 text-rose-950",
};

const SEVERITY_BADGE_CLASS: Record<RecoveryCost["severity"], string> = {
  low: "border-[#BBF7D0] bg-[#ECFDF5] text-[#14532D]",
  moderate: "border-amber-200 bg-amber-50 text-amber-950",
  high: "border-rose-200 bg-rose-50 text-rose-950",
};

interface WeekRescueModalProps {
  event: WeekRescueEvent;
  recommendedOptionId: string | null;
  hasFullyFeasibleOption: boolean;
  deadlinesAtRisk: DeadlineRiskSummary[];
  isApplying: boolean;
  errorMessage: string | null;
  validationErrors: ValidationIssue[];
  onApply: (optionId: string) => void;
  onClose: () => void;
}

export default function WeekRescueModal({
  event,
  recommendedOptionId,
  hasFullyFeasibleOption,
  deadlinesAtRisk,
  isApplying,
  errorMessage,
  validationErrors,
  onApply,
  onClose,
}: WeekRescueModalProps) {
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);

  const visibleOptions = selectTopThreeOptions(
    event.options,
    recommendedOptionId
  );
  const extraOptionCount = Math.max(
    0,
    event.options.length - visibleOptions.length
  );

  // Close safely on Escape unless an apply request is currently in flight
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !isApplying) {
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isApplying, onClose]);

  const canApply =
    selectedOptionId !== null &&
    visibleOptions.some((o) => o.id === selectedOptionId) &&
    !isApplying;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#062215]/60 p-4 backdrop-blur-xs"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isApplying) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rescue-modal-title"
        aria-describedby="rescue-modal-description"
        className="relative flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border border-[#CFE3D6] bg-white shadow-[0_32px_80px_-24px_rgba(6,34,21,0.55)]"
      >
        {/* Header */}
        <div className="bg-gradient-to-br from-[#082D1C] via-[#0D3E27] to-[#14532D] px-6 py-5 text-white sm:px-7">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#86EFAC]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#86EFAC]" />
                Week Rescue
              </p>
              <h2
                id="rescue-modal-title"
                className="mt-2.5 text-2xl font-semibold tracking-tight text-white"
              >
                Let&apos;s fix your week.
              </h2>
              <p
                id="rescue-modal-description"
                className="mt-1.5 text-sm leading-6 text-[#D1E7DA]"
              >
                {event.triggerSummary}
                {event.blockedWindow
                  ? ` · ${event.blockedWindow.date} from ${minutesToTimeLabel(
                      event.blockedWindow.timeRange.startMinute
                    )} to ${minutesToTimeLabel(
                      event.blockedWindow.timeRange.endMinute
                    )}`
                  : ""}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={isApplying}
              aria-label="Close modal"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/20 bg-white/10 text-sm text-white transition-colors hover:bg-white/20 disabled:opacity-40 cursor-pointer"
            >
              ×
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5 sm:px-7">
          {!hasFullyFeasibleOption && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-950">
              Everything won&apos;t fit this week. Pick the option that feels
              easiest to manage — your fixed classes stay locked.
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-950"
            >
              <p className="font-semibold">Couldn&apos;t apply this plan</p>
              <p className="mt-0.5 text-rose-900">{errorMessage}</p>
              {validationErrors.length > 0 && (
                <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-rose-900">
                  {validationErrors.map((err, idx) => (
                    <li key={`${err.code}-${idx}`}>{err.message}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div>
            <p className="text-xs font-medium text-[#3F5E4E]">
              Choose one option to update your week. You can undo anytime.
            </p>

            {/* Single-select list with checkbox-style visual indicators */}
            <div
              role="radiogroup"
              aria-label="Recovery plan choices"
              className="mt-3 space-y-2.5"
            >
              {visibleOptions.map((opt, idx) => {
                const isSelected = selectedOptionId === opt.id;
                const isRecommended = opt.id === recommendedOptionId;
                const sentence = firstSentence(opt.summary);
                const title = getOptionDisplayTitle(opt);
                const optionRisks = deadlinesAtRisk.filter(
                  (r) => r.optionId === opt.id
                );
                const { criticalWarnings, chips } =
                  buildOptionTradeoffIndicators(opt, optionRisks);
                const chipClass =
                  OPTION_ACCENT_CLASS[idx] ?? "bg-[#E9F3EC] text-[#0B3622]";

                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    disabled={isApplying}
                    onClick={() => setSelectedOptionId(opt.id)}
                    className={`flex w-full items-start gap-3.5 rounded-2xl border p-4 text-left transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 ${
                      isSelected
                        ? "border-[#14532D] bg-[#ECFDF5]/75 ring-2 ring-[#86EFAC]/60 shadow-xs"
                        : "border-[#CFE3D6] bg-white hover:border-[#86EFAC] hover:bg-[#F6FBF7]"
                    }`}
                  >
                    {/* Checkbox-style square indicator */}
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 transition-colors ${
                        isSelected
                          ? "border-[#14532D] bg-[#14532D] text-white"
                          : "border-[#A8CBB4] bg-white"
                      }`}
                    >
                      {isSelected && (
                        <svg
                          viewBox="0 0 12 10"
                          className="h-3 w-3"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M1.5 5.2 4.5 8.2 10.5 1.8" />
                        </svg>
                      )}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${chipClass}`}
                          aria-hidden="true"
                        >
                          {idx + 1}
                        </span>
                        <span className="text-sm font-semibold text-[#082D1C]">
                          {title}
                        </span>
                        {isRecommended && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#DCFCE7] px-2.5 py-0.5 text-[10px] font-semibold text-[#14532D]">
                            <CheckCircleIcon className="h-3 w-3" />
                            Recommended
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-xs leading-5 text-[#3F5E4E] sm:text-[13px]">
                        {sentence}
                      </p>

                      {criticalWarnings.length > 0 && (
                        <ul className="mt-2.5 space-y-1">
                          {criticalWarnings.map((warn) => (
                            <li
                              key={warn.id}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold leading-snug break-words ${CHIP_TONE_CLASS[warn.tone]}`}
                            >
                              {warn.label}
                            </li>
                          ))}
                        </ul>
                      )}

                      {chips.length > 0 && (
                        <ul className="mt-2.5 flex flex-wrap gap-1.5">
                          {chips.map((chip) => (
                            <li
                              key={chip.id}
                              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-tight ${CHIP_TONE_CLASS[chip.tone]}`}
                            >
                              {chip.label}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Optional expandable detailed trade-offs (technical details stay tucked away) */}
          <div className="rounded-2xl border border-[#DCECE1] bg-[#F6FBF7]">
            <button
              type="button"
              onClick={() => setShowDetails((prev) => !prev)}
              aria-expanded={showDetails}
              className="flex w-full items-center justify-between px-4 py-3 text-xs font-semibold text-[#14532D] transition-colors hover:bg-[#E9F3EC]/60 rounded-2xl cursor-pointer"
            >
              <span>See detailed trade-offs</span>
              <span className="text-[11px] font-medium text-[#567565]">
                {showDetails ? "Hide ▲" : "Show ▼"}
              </span>
            </button>

            {showDetails && (
              <div className="space-y-3 border-t border-[#DCECE1] px-4 py-3.5 text-xs">
                {visibleOptions.map((opt) => {
                  const risks = deadlinesAtRisk.filter(
                    (r) => r.optionId === opt.id
                  );
                  const otherShortfall = getOtherShortfallMinutes(opt);
                  const deferredMinutes = getTotalDeferredMinutes(opt);
                  const remainingFlexAdjusted = Math.max(
                    0,
                    opt.recoveryCost.flexibleMinutesTrimmed - deferredMinutes
                  );
                  const diffCounts = getDiffCounts(opt.diff);
                  const impactLabel = getImpactLabel(opt.recoveryCost.severity);
                  const impactBadgeClass =
                    SEVERITY_BADGE_CLASS[opt.recoveryCost.severity] ??
                    SEVERITY_BADGE_CLASS.moderate;

                  return (
                    <div
                      key={`detail-${opt.id}`}
                      className="rounded-xl border border-[#CFE3D6] bg-white p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold text-[#082D1C]">
                          {getOptionDisplayTitle(opt)}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${impactBadgeClass}`}
                          >
                            {impactLabel}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#F2F8F3] px-2 py-0.5 font-mono text-[10px] font-medium text-[#3F5E4E]">
                            <LockIcon className="h-3 w-3 text-[#14532D]" />
                            {opt.recoveryCost.fixedCommitmentsTouched} fixed moved
                          </span>
                        </div>
                      </div>

                      <dl className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-3">
                        <div className="rounded-lg bg-[#F6FBF7] px-2.5 py-1.5">
                          <dt className="text-[#567565]">Open time reduced</dt>
                          <dd className="font-mono font-semibold text-[#082D1C]">
                            {formatDuration(
                              opt.recoveryCost.freeTimeReducedMinutes
                            )}
                          </dd>
                        </div>
                        <div className="rounded-lg bg-[#F6FBF7] px-2.5 py-1.5">
                          <dt className="text-[#567565]">Impact level</dt>
                          <dd className="font-semibold text-[#082D1C]">
                            {impactLabel}
                          </dd>
                        </div>
                        <div className="rounded-lg bg-[#F6FBF7] px-2.5 py-1.5">
                          <dt className="text-[#567565]">
                            {deferredMinutes > 0 && remainingFlexAdjusted === 0
                              ? "Pushed to next week"
                              : "Flexible time adjusted"}
                          </dt>
                          <dd className="font-mono font-semibold text-[#082D1C]">
                            {deferredMinutes > 0 && remainingFlexAdjusted === 0
                              ? formatDuration(deferredMinutes)
                              : formatDuration(remainingFlexAdjusted)}
                          </dd>
                        </div>
                        {deferredMinutes > 0 && remainingFlexAdjusted > 0 && (
                          <div className="rounded-lg bg-[#F6FBF7] px-2.5 py-1.5">
                            <dt className="text-[#567565]">
                              Pushed to next week
                            </dt>
                            <dd className="font-mono font-semibold text-[#082D1C]">
                              {formatDuration(deferredMinutes)}
                            </dd>
                          </div>
                        )}
                        <div className="rounded-lg bg-[#F6FBF7] px-2.5 py-1.5">
                          <dt className="text-[#567565]">Late evening added</dt>
                          <dd className="font-mono font-semibold text-[#082D1C]">
                            {formatDuration(
                              opt.recoveryCost.lateEveningMinutesAdded
                            )}
                          </dd>
                        </div>
                        <div className="rounded-lg bg-[#F6FBF7] px-2.5 py-1.5">
                          <dt className="text-[#567565]">Rest-day time added</dt>
                          <dd className="font-mono font-semibold text-[#082D1C]">
                            {formatDuration(
                              opt.recoveryCost.restDayMinutesAdded
                            )}
                          </dd>
                        </div>
                        <div className="rounded-lg bg-[#F6FBF7] px-2.5 py-1.5">
                          <dt className="text-[#567565]">Minimum shortfall</dt>
                          <dd className="font-mono font-semibold text-[#082D1C]">
                            {formatDuration(
                              opt.recoveryCost.minimumTargetShortfallMinutes
                            )}
                          </dd>
                        </div>
                        <div className="rounded-lg bg-[#F6FBF7] px-2.5 py-1.5">
                          <dt className="text-[#567565]">Fixed shortfall</dt>
                          <dd className="font-mono font-semibold text-[#082D1C]">
                            {formatDuration(
                              opt.recoveryCost.fixedTargetShortfallMinutes
                            )}
                          </dd>
                        </div>
                        <div className="rounded-lg bg-[#F6FBF7] px-2.5 py-1.5">
                          <dt className="text-[#567565]">Other unscheduled</dt>
                          <dd className="font-mono font-semibold text-[#082D1C]">
                            {formatDuration(otherShortfall)}
                          </dd>
                        </div>
                      </dl>

                      <p className="mt-2 rounded-lg border border-[#DCECE1] bg-[#F6FBF7] px-2.5 py-1.5 text-[11px] text-[#3F5E4E]">
                        <span className="font-semibold text-[#082D1C]">
                          Schedule changes:
                        </span>{" "}
                        {formatDiffSummary(opt.diff)} (Added: {diffCounts.added}
                        , Moved: {diffCounts.moved}, Shortened:{" "}
                        {diffCounts.shortened}, Removed: {diffCounts.removed})
                      </p>

                      {risks.length > 0 && (
                        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-950">
                          <strong>Deadlines at risk:</strong>{" "}
                          {risks
                            .map(
                              (r) =>
                                `${r.activityTitle} (${formatDuration(
                                  r.shortfallMinutes
                                )} short)`
                            )
                            .join(", ")}
                        </p>
                      )}

                      {opt.recoveryCost.goalAdjustments.length > 0 && (
                        <ul className="mt-2 space-y-1 text-[11px] text-[#3F5E4E]">
                          {opt.recoveryCost.goalAdjustments.map((adj) => {
                            const badge = formatGoalAdjustmentBadge(adj);
                            return (
                              <li key={adj.activityId} className="break-words">
                                <span className="font-medium text-[#082D1C]">
                                  {adj.activityTitle}
                                </span>
                                {badge ? (
                                  <span className="ml-1.5 inline-flex rounded bg-[#E9F3EC] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#14532D]">
                                    {badge}
                                  </span>
                                ) : null}
                                <span className="ml-1">{adj.explanation}</span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  );
                })}

                {extraOptionCount > 0 && (
                  <p className="text-[11px] text-[#567565]">
                    Showing the top 3 recovery options (including the
                    recommended choice). {extraOptionCount} lower-ranked{" "}
                    {extraOptionCount === 1 ? "option was" : "options were"}{" "}
                    omitted to keep this decision simple.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="flex flex-col-reverse gap-2.5 border-t border-[#DCECE1] bg-[#F6FBF7] px-6 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-7">
          <button
            type="button"
            onClick={onClose}
            disabled={isApplying}
            className="inline-flex h-10 items-center justify-center rounded-full border border-[#CFE3D6] bg-white px-5 text-xs font-semibold text-[#3F5E4E] transition-colors hover:bg-[#E9F3EC] hover:text-[#082D1C] disabled:opacity-50 cursor-pointer"
          >
            Cancel
          </button>

          <button
            type="button"
            disabled={!canApply}
            onClick={() => {
              if (selectedOptionId) {
                onApply(selectedOptionId);
              }
            }}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#14532D] px-7 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#0B3622] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            {isApplying ? (
              <>
                <span
                  className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
                  aria-hidden="true"
                />
                Applying your plan...
              </>
            ) : (
              "Apply my new plan"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
