/**
 * TrueWeek Week Rescue — Pure Browser-Safe Trade-Off Display Helpers
 *
 * Formats existing structured fields returned by `generateRescueAction()` into
 * concise, plain-English indicators for students. Never modifies scoring,
 * ranking, or recovery calculations and never invents trade-offs.
 */

import type {
  GoalAdjustment,
  RecoveryCost,
  RecoveryOption,
  RecoveryStrategy,
  ScheduleDiff,
} from "../scheduler/types";
import { formatDuration } from "./format";
import type { DeadlineRiskSummary } from "./types";

export const SIMPLE_STRATEGY_TITLE: Record<RecoveryStrategy, string> = {
  shift_within_week: "Move things around this week",
  balanced: "Make a few small trims",
  defer_to_next_week: "Push flexible goals to next week",
  reduce_to_minimum: "Keep only the essentials",
  trim_flexible: "Trim flexible goals",
  accept_shortfall: "Keep the plan and see what’s short",
};

export const SEVERITY_IMPACT_LABEL: Record<RecoveryCost["severity"], string> = {
  low: "Low impact",
  moderate: "Moderate impact",
  high: "High impact",
};

export type TradeoffTone = "positive" | "neutral" | "amber" | "rose";

export interface TradeoffIndicator {
  id: string;
  label: string;
  tone: TradeoffTone;
}

export interface DiffCounts {
  added: number;
  moved: number;
  shortened: number;
  removed: number;
}

export function getDiffCounts(diff: ScheduleDiff): DiffCounts {
  return {
    added: diff.addedSessions.length,
    moved: diff.movedSessions.length,
    shortened: diff.shortenedSessions.length,
    removed: diff.removedSessionIds.length,
  };
}

export function isDiffEmpty(diff: ScheduleDiff): boolean {
  const c = getDiffCounts(diff);
  return c.added === 0 && c.moved === 0 && c.shortened === 0 && c.removed === 0;
}

/**
 * Formats meaningful schedule diff counts. Returns "Nothing moved" when all
 * four counts are zero.
 */
export function formatDiffSummary(diff: ScheduleDiff): string {
  const c = getDiffCounts(diff);
  if (c.added === 0 && c.moved === 0 && c.shortened === 0 && c.removed === 0) {
    return "Nothing moved";
  }
  const parts: string[] = [];
  if (c.moved > 0) parts.push(`${c.moved} moved`);
  if (c.shortened > 0) parts.push(`${c.shortened} shortened`);
  if (c.removed > 0) parts.push(`${c.removed} removed`);
  if (c.added > 0) parts.push(`${c.added} added`);
  return parts.join(" · ");
}

/**
 * Returns the accurate plain-English card title. Uses "Keep your current plan"
 * for `shift_within_week` strictly when every `opt.diff` count is zero.
 */
export function getOptionDisplayTitle(option: RecoveryOption): string {
  if (option.strategy === "shift_within_week" && isDiffEmpty(option.diff)) {
    return "Keep your current plan";
  }
  return SIMPLE_STRATEGY_TITLE[option.strategy] ?? option.label;
}

export function getImpactLabel(severity: RecoveryCost["severity"]): string {
  return SEVERITY_IMPACT_LABEL[severity] ?? "Moderate impact";
}

/**
 * Returns the first concise sentence from an engine-generated option summary.
 * Avoids showing unfiltered secondary sentences that can contradict deadline risks.
 */
export function firstSentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const match = /^(.+?[.!?])(\s|$)/.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

/**
 * Picks up to 3 distinct actual options returned by `generateRescueAction()`.
 * Always guarantees `recommendedOptionId` is included when present, keeping
 * the engine's deterministic ranking order for the remaining choices.
 */
export function selectTopThreeOptions(
  options: RecoveryOption[],
  recommendedOptionId: string | null
): RecoveryOption[] {
  if (options.length <= 3) return options;
  const recommended = recommendedOptionId
    ? options.find((o) => o.id === recommendedOptionId)
    : undefined;
  const result: RecoveryOption[] = [];
  if (recommended) result.push(recommended);
  for (const opt of options) {
    if (result.length >= 3) break;
    if (!result.some((existing) => existing.id === opt.id)) {
      result.push(opt);
    }
  }
  return result;
}

export function getOtherShortfallMinutes(option: RecoveryOption): number {
  const c = option.recoveryCost;
  return Math.max(
    0,
    c.unresolvedShortfallMinutes -
      c.minimumTargetShortfallMinutes -
      c.fixedTargetShortfallMinutes
  );
}

export function getTotalDeferredMinutes(option: RecoveryOption): number {
  return option.recoveryCost.goalAdjustments.reduce(
    (sum, adj) => sum + Math.max(0, adj.deferredToNextWeekMinutes),
    0
  );
}

/**
 * Formats a concise adjustment tag for a single goal without implying that
 * deferred minutes are added on top of trimmed minutes.
 */
export function formatGoalAdjustmentBadge(adj: GoalAdjustment): string | null {
  const deferred = Math.max(0, adj.deferredToNextWeekMinutes);
  const absDelta = Math.abs(adj.deltaMinutes);

  if (deferred > 0 && deferred >= absDelta) {
    return `${formatDuration(deferred)} pushed to next week`;
  }
  if (deferred > 0 && absDelta > deferred) {
    return `${formatDuration(deferred)} deferred · ${formatDuration(absDelta - deferred)} adjusted`;
  }
  if (adj.deltaMinutes < 0) {
    return `${formatDuration(absDelta)} adjusted`;
  }
  if (adj.deltaMinutes > 0) {
    return `+${formatDuration(adj.deltaMinutes)}`;
  }
  return null;
}

/**
 * Builds prioritized plain-English indicators for the main option card strictly
 * from existing structured fields:
 * 1. Deadline risks (never hidden)
 * 2. Fixed & minimum target shortfalls (never hidden)
 * 3. Flexible work deferred or adjusted (no double-counting)
 * 4. Open time & timing changes (late evening, rest day, diff)
 */
export function buildOptionTradeoffIndicators(
  option: RecoveryOption,
  optionDeadlineRisks: readonly DeadlineRiskSummary[]
): {
  criticalWarnings: TradeoffIndicator[];
  chips: TradeoffIndicator[];
} {
  const c = option.recoveryCost;
  const criticalWarnings: TradeoffIndicator[] = [];

  // 1. Deadline risks (always visible)
  for (const risk of optionDeadlineRisks) {
    criticalWarnings.push({
      id: `deadline-${risk.activityId}`,
      label: `Deadline affected: ${risk.activityTitle} — ${formatDuration(risk.shortfallMinutes)} short`,
      tone: risk.targetMode === "fixed" ? "rose" : "amber",
    });
  }

  // 2. Fixed & minimum target shortfalls (always visible)
  if (c.fixedTargetShortfallMinutes > 0) {
    criticalWarnings.push({
      id: "fixed-shortfall",
      label: `Fixed target short by ${formatDuration(c.fixedTargetShortfallMinutes)}`,
      tone: "rose",
    });
  }
  if (c.minimumTargetShortfallMinutes > 0) {
    criticalWarnings.push({
      id: "min-shortfall",
      label: `Minimum target short by ${formatDuration(c.minimumTargetShortfallMinutes)}`,
      tone: "amber",
    });
  }

  // 3. Regular compact chips (non-zero only, capped so cards stay compact)
  const regular: TradeoffIndicator[] = [];
  const deferredMinutes = getTotalDeferredMinutes(option);
  const flexTrimmed = Math.max(0, c.flexibleMinutesTrimmed);

  // Split deferred vs remaining adjusted flexible time so they are never double-counted
  if (deferredMinutes > 0 && deferredMinutes >= flexTrimmed) {
    regular.push({
      id: "deferred",
      label: `${formatDuration(deferredMinutes)} pushed to next week`,
      tone: "neutral",
    });
  } else {
    if (deferredMinutes > 0) {
      regular.push({
        id: "deferred",
        label: `${formatDuration(deferredMinutes)} pushed to next week`,
        tone: "neutral",
      });
    }
    const extraAdjusted = Math.max(0, flexTrimmed - deferredMinutes);
    if (extraAdjusted > 0) {
      regular.push({
        id: "flex-adjusted",
        label: `${formatDuration(extraAdjusted)} flexible time adjusted`,
        tone: "neutral",
      });
    }
  }

  const otherShortfall = getOtherShortfallMinutes(option);
  if (otherShortfall > 0) {
    regular.push({
      id: "other-shortfall",
      label: `${formatDuration(otherShortfall)} left unscheduled`,
      tone: "amber",
    });
  }

  // 4. Open time impact & timing changes
  if (c.lateEveningMinutesAdded > 0) {
    regular.push({
      id: "late-evening",
      label: `${formatDuration(c.lateEveningMinutesAdded)} added in late evenings`,
      tone: "amber",
    });
  }
  if (c.restDayMinutesAdded > 0) {
    regular.push({
      id: "rest-day",
      label: `${formatDuration(c.restDayMinutesAdded)} added on rest days`,
      tone: "amber",
    });
  }
  if (c.freeTimeReducedMinutes > 0) {
    regular.push({
      id: "open-time",
      label: `${formatDuration(c.freeTimeReducedMinutes)} less open time`,
      tone: "neutral",
    });
  }

  if (isDiffEmpty(option.diff)) {
    regular.push({
      id: "diff",
      label: "Nothing moved",
      tone: "positive",
    });
  } else {
    regular.push({
      id: "diff",
      label: formatDiffSummary(option.diff),
      tone: "neutral",
    });
  }

  const maxChips = criticalWarnings.length > 0 ? 3 : 4;
  return {
    criticalWarnings,
    chips: regular.slice(0, maxChips),
  };
}
