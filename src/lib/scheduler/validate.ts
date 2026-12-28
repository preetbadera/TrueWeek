/**
 * TrueWeek Scheduling Engine — Pure Input Validation
 *
 * Strictly separated from scheduling logic. Never mutates or silently repairs
 * invalid inputs; returns structured ValidationResult with errors and warnings.
 * Defensively guards all objects and arrays so malformed runtime input never throws.
 */

import type {
  Activity,
  ActivityProgress,
  AvailabilitySettings,
  DayOfWeek,
  FixedCommitment,
  IsoDate,
  PriorProgressTotals,
  RecurrenceRule,
  SchedulerInput,
  SchedulingCutoff,
  TemporaryBlockedInterval,
  TimeRange,
  ValidationIssue,
  ValidationResult,
} from "./types";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PROGRESS_SUM_EPSILON = 1e-9;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function createCollector() {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  return {
    error(code: string, field: string, message: string) {
      errors.push({ severity: "error", code, field, message });
    },
    warn(code: string, field: string, message: string) {
      warnings.push({ severity: "warning", code, field, message });
    },
    merge(result: ValidationResult) {
      errors.push(...result.errors);
      warnings.push(...result.warnings);
    },
    toResult(): ValidationResult {
      return { valid: errors.length === 0, errors, warnings };
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Creates a UTC midnight Date without Date.UTC's legacy 0..99 -> 1900..1999 quirk.
 */
function makeUtcDate(year: number, monthIndex: number, day: number): Date {
  const dt = new Date(0);
  dt.setUTCFullYear(year, monthIndex, day);
  dt.setUTCHours(0, 0, 0, 0);
  return dt;
}

// ---------------------------------------------------------------------------
// Pure date / time helpers
// ---------------------------------------------------------------------------

/**
 * Validates a strict YYYY-MM-DD calendar date (years 0001..9999).
 * Rejects impossible dates like "2026-02-30", "2025-02-29", or "0000-01-01".
 */
export function isValidIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (y < 1) return false;
  const dt = makeUtcDate(y, m - 1, d);
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/** Returns 0 = Monday ... 6 = Sunday in UTC calendar math (safe for years 0001..9999). */
export function getDayOfWeek(date: IsoDate): DayOfWeek {
  const [y, m, d] = date.split("-").map(Number);
  const utcDay = makeUtcDate(y, m - 1, d).getUTCDay(); // 0 = Sun
  return ((utcDay + 6) % 7) as DayOfWeek;
}

/** Adds an integer number of calendar days to a valid YYYY-MM-DD date (safe for years 0001..9999). */
export function addDaysToIsoDate(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = date.split("-").map(Number);
  const dt = makeUtcDate(y, m - 1, d + days);
  const year = String(dt.getUTCFullYear()).padStart(4, "0");
  const month = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const day = String(dt.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Validates an IANA timezone identifier via Intl.DateTimeFormat. */
export function isValidTimeZone(timezone: unknown): boolean {
  if (typeof timezone !== "string" || timezone.trim().length === 0) {
    return false;
  }
  try {
    Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function doTimeRangesOverlap(a: TimeRange, b: TimeRange): boolean {
  return a.startMinute < b.endMinute && b.startMinute < a.endMinute;
}

function isValidDayOfWeek(value: unknown): value is DayOfWeek {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 6;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidTimeRangeValues(range: unknown): range is TimeRange {
  return (
    isRecord(range) &&
    typeof range.startMinute === "number" &&
    typeof range.endMinute === "number" &&
    Number.isInteger(range.startMinute) &&
    Number.isInteger(range.endMinute) &&
    range.startMinute >= 0 &&
    range.startMinute <= 1439 &&
    range.endMinute >= 1 &&
    range.endMinute <= 1440 &&
    range.endMinute > range.startMinute
  );
}

function isValidDaysOfWeekArray(value: unknown): value is DayOfWeek[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  const seen = new Set<number>();
  for (const d of value) {
    if (!isValidDayOfWeek(d) || seen.has(d)) return false;
    seen.add(d);
  }
  return true;
}

function isValidExcludedDatesArray(value: unknown): value is IsoDate[] | undefined {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  return value.every((d) => isValidIsoDate(d));
}

function sortedUniqueDays(days: DayOfWeek[]): DayOfWeek[] {
  return [...new Set(days)].sort((a, b) => a - b);
}

function sortedUniqueDates(dates: IsoDate[] | undefined): IsoDate[] {
  if (!dates) return [];
  return [...new Set(dates)].sort();
}

function doesRecurrenceMatchDate(rule: RecurrenceRule, date: IsoDate): boolean {
  if (Array.isArray(rule.excludedDates) && rule.excludedDates.includes(date)) {
    return false;
  }
  if (rule.pattern === "once") return date === rule.startDate;
  if (date < rule.startDate) return false;
  if (rule.endDate && date > rule.endDate) return false;
  return Array.isArray(rule.daysOfWeek) && rule.daysOfWeek.includes(getDayOfWeek(date));
}

function hasAnyMatchingDate(rule: RecurrenceRule): boolean {
  if (rule.pattern === "once") {
    return !(Array.isArray(rule.excludedDates) && rule.excludedDates.includes(rule.startDate));
  }
  if (!rule.endDate) return true;
  let cursor = rule.startDate;
  while (cursor <= rule.endDate) {
    if (doesRecurrenceMatchDate(rule, cursor)) return true;
    cursor = addDaysToIsoDate(cursor, 1);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Component Validators
// ---------------------------------------------------------------------------

export function validateTimeRange(range: TimeRange, field = "timeRange"): ValidationResult {
  const c = createCollector();

  if (!isRecord(range)) {
    c.error("INVALID_TIME_RANGE", field, "Time range must be an object with startMinute and endMinute.");
    return c.toResult();
  }

  const startValid =
    typeof range.startMinute === "number" &&
    Number.isInteger(range.startMinute) &&
    range.startMinute >= 0 &&
    range.startMinute <= 1439;
  const endValid =
    typeof range.endMinute === "number" &&
    Number.isInteger(range.endMinute) &&
    range.endMinute >= 1 &&
    range.endMinute <= 1440;

  if (!startValid) {
    c.error(
      "INVALID_START_MINUTE",
      `${field}.startMinute`,
      "startMinute must be an integer between 0 and 1439."
    );
  }
  if (!endValid) {
    c.error(
      "INVALID_END_MINUTE",
      `${field}.endMinute`,
      "endMinute must be an integer between 1 and 1440."
    );
  }
  if (startValid && endValid && range.endMinute <= range.startMinute) {
    c.error(
      "NON_POSITIVE_DURATION",
      field,
      "endMinute must be strictly greater than startMinute (duration must be positive)."
    );
  }

  return c.toResult();
}

export function validateRecurrenceRule(
  rule: RecurrenceRule,
  field = "recurrence"
): ValidationResult {
  const c = createCollector();

  if (!isRecord(rule)) {
    c.error("INVALID_RECURRENCE", field, "Recurrence rule must be an object.");
    return c.toResult();
  }

  if (rule.pattern !== "once" && rule.pattern !== "weekly") {
    c.error(
      "INVALID_RECURRENCE_PATTERN",
      `${field}.pattern`,
      'Recurrence pattern must be "once" or "weekly".'
    );
    return c.toResult();
  }

  const startOk = isValidIsoDate(rule.startDate);
  if (!startOk) {
    c.error(
      "INVALID_DATE",
      `${field}.startDate`,
      `Invalid calendar date "${String(rule.startDate)}". Expected YYYY-MM-DD.`
    );
  }

  let excludedOk = true;
  if (rule.excludedDates !== undefined) {
    if (!Array.isArray(rule.excludedDates)) {
      excludedOk = false;
      c.error(
        "INVALID_EXCLUDED_DATES",
        `${field}.excludedDates`,
        "excludedDates must be an array of YYYY-MM-DD strings."
      );
    } else {
      rule.excludedDates.forEach((d, idx) => {
        if (!isValidIsoDate(d)) {
          excludedOk = false;
          c.error(
            "INVALID_DATE",
            `${field}.excludedDates[${idx}]`,
            `Invalid excluded date "${String(d)}". Expected YYYY-MM-DD.`
          );
        }
      });
    }
  }

  if (rule.pattern === "weekly") {
    let daysOk = true;
    if (!Array.isArray(rule.daysOfWeek) || rule.daysOfWeek.length === 0) {
      daysOk = false;
      c.error(
        "MISSING_WEEKDAYS",
        `${field}.daysOfWeek`,
        'Weekly recurrence requires a non-empty "daysOfWeek" array.'
      );
    } else {
      const seen = new Set<number>();
      rule.daysOfWeek.forEach((d, idx) => {
        if (!isValidDayOfWeek(d)) {
          daysOk = false;
          c.error(
            "INVALID_WEEKDAY",
            `${field}.daysOfWeek[${idx}]`,
            "Weekday must be an integer between 0 (Monday) and 6 (Sunday)."
          );
        } else if (seen.has(d)) {
          daysOk = false;
          c.error(
            "DUPLICATE_WEEKDAY",
            `${field}.daysOfWeek[${idx}]`,
            `Duplicate weekday ${d} in daysOfWeek.`
          );
        } else {
          seen.add(d);
        }
      });
    }

    let endOk = true;
    if (rule.endDate !== undefined) {
      if (!isValidIsoDate(rule.endDate)) {
        endOk = false;
        c.error(
          "INVALID_DATE",
          `${field}.endDate`,
          `Invalid end date "${String(rule.endDate)}". Expected YYYY-MM-DD.`
        );
      } else if (startOk && rule.endDate < rule.startDate) {
        endOk = false;
        c.error(
          "INVALID_DATE_ORDER",
          `${field}.endDate`,
          "recurrence.endDate cannot be earlier than recurrence.startDate."
        );
      }
    }

    if (
      startOk &&
      endOk &&
      daysOk &&
      excludedOk &&
      typeof rule.endDate === "string" &&
      !hasAnyMatchingDate(rule as unknown as RecurrenceRule)
    ) {
      c.warn(
        "EMPTY_RECURRENCE_WINDOW",
        field,
        "No occurrence dates match this weekly recurrence between startDate and endDate."
      );
    }
  } else if (startOk && excludedOk && !hasAnyMatchingDate(rule as unknown as RecurrenceRule)) {
    c.warn(
      "EMPTY_RECURRENCE_WINDOW",
      field,
      "This one-off occurrence is excluded by excludedDates and will never fire."
    );
  }

  return c.toResult();
}

export function validateAvailabilitySettings(
  settings: AvailabilitySettings,
  field = "availability"
): ValidationResult {
  const c = createCollector();

  if (!isRecord(settings)) {
    c.error("INVALID_AVAILABILITY", field, "AvailabilitySettings must be an object.");
    return c.toResult();
  }

  if (!isValidTimeZone(settings.timezone)) {
    c.error(
      "INVALID_TIMEZONE",
      `${field}.timezone`,
      `Invalid IANA timezone "${String(settings.timezone)}".`
    );
  }

  if (!isNonNegativeInteger(settings.defaultBreakMinutes)) {
    c.error(
      "INVALID_BREAK_MINUTES",
      `${field}.defaultBreakMinutes`,
      "defaultBreakMinutes must be a non-negative integer."
    );
  }

  if (
    typeof settings.maxWeeklyActivityMinutes !== "number" ||
    !Number.isInteger(settings.maxWeeklyActivityMinutes) ||
    settings.maxWeeklyActivityMinutes < 0 ||
    settings.maxWeeklyActivityMinutes > 10080
  ) {
    c.error(
      "INVALID_MAX_WEEKLY_MINUTES",
      `${field}.maxWeeklyActivityMinutes`,
      "maxWeeklyActivityMinutes must be an integer between 0 and 10080."
    );
  }

  if (
    typeof settings.lateEveningStartMinute !== "number" ||
    !Number.isInteger(settings.lateEveningStartMinute) ||
    settings.lateEveningStartMinute < 0 ||
    settings.lateEveningStartMinute > 1440
  ) {
    c.error(
      "INVALID_LATE_EVENING_MINUTE",
      `${field}.lateEveningStartMinute`,
      "lateEveningStartMinute must be an integer between 0 and 1440."
    );
  }

  // Must contain each weekday 0..6 exactly once
  const seenDays = new Set<number>();
  if (!Array.isArray(settings.dailyWindows)) {
    c.error(
      "INVALID_DAILY_WINDOWS",
      `${field}.dailyWindows`,
      "dailyWindows must be an array of 7 entries."
    );
  } else {
    settings.dailyWindows.forEach((win, idx) => {
      const winField = `${field}.dailyWindows[${idx}]`;
      if (!isRecord(win)) {
        c.error("INVALID_DAILY_WINDOW", winField, "DailyAvailabilityWindow must be an object.");
        return;
      }

      if (!isValidDayOfWeek(win.dayOfWeek)) {
        c.error(
          "INVALID_WEEKDAY",
          `${winField}.dayOfWeek`,
          "dayOfWeek must be an integer between 0 and 6."
        );
      } else if (seenDays.has(win.dayOfWeek)) {
        c.error(
          "DUPLICATE_WEEKDAY",
          `${winField}.dayOfWeek`,
          `Duplicate availability entry for weekday ${win.dayOfWeek}.`
        );
      } else {
        seenDays.add(win.dayOfWeek);
      }

      if (win.maxActivityMinutes !== undefined && !isNonNegativeInteger(win.maxActivityMinutes)) {
        c.error(
          "INVALID_DURATION",
          `${winField}.maxActivityMinutes`,
          "maxActivityMinutes must be a non-negative integer."
        );
      }

      if (!Array.isArray(win.usableWindows)) {
        c.error("INVALID_USABLE_WINDOWS", `${winField}.usableWindows`, "usableWindows must be an array.");
      } else {
        const validRanges: { range: TimeRange; idx: number }[] = [];
        win.usableWindows.forEach((range, rIdx) => {
          const res = validateTimeRange(range as TimeRange, `${winField}.usableWindows[${rIdx}]`);
          c.merge(res);
          if (res.valid) validRanges.push({ range: range as TimeRange, idx: rIdx });
        });

        for (let i = 0; i < validRanges.length; i++) {
          for (let j = i + 1; j < validRanges.length; j++) {
            if (doTimeRangesOverlap(validRanges[i].range, validRanges[j].range)) {
              c.error(
                "OVERLAPPING_USABLE_WINDOWS",
                `${winField}.usableWindows[${validRanges[j].idx}]`,
                `usableWindows[${validRanges[i].idx}] and usableWindows[${validRanges[j].idx}] overlap on weekday ${String(win.dayOfWeek)}.`
              );
            }
          }
        }
      }
    });

    for (let day = 0; day <= 6; day++) {
      if (!seenDays.has(day)) {
        c.error(
          "MISSING_WEEKDAY",
          `${field}.dailyWindows`,
          `Missing availability entry for weekday ${day} (0 = Monday ... 6 = Sunday).`
        );
      }
    }
  }

  // Protected breaks
  if (!Array.isArray(settings.protectedBreaks)) {
    c.error(
      "INVALID_PROTECTED_BREAKS",
      `${field}.protectedBreaks`,
      "protectedBreaks must be an array."
    );
  } else {
    const breakIds = new Set<string>();
    settings.protectedBreaks.forEach((brk, idx) => {
      const brkField = `${field}.protectedBreaks[${idx}]`;
      if (!isRecord(brk)) {
        c.error("INVALID_PROTECTED_BREAK", brkField, "ProtectedBreak must be an object.");
        return;
      }

      if (!isNonEmptyString(brk.id)) {
        c.error("INVALID_ID", `${brkField}.id`, "ProtectedBreak id must be a non-empty string.");
      } else if (breakIds.has(brk.id)) {
        c.error("DUPLICATE_ID", `${brkField}.id`, `Duplicate ProtectedBreak id "${brk.id}".`);
      } else {
        breakIds.add(brk.id);
      }

      if (!isNonEmptyString(brk.label)) {
        c.error("INVALID_LABEL", `${brkField}.label`, "ProtectedBreak label must be a non-empty string.");
      }

      c.merge(validateRecurrenceRule(brk.recurrence as RecurrenceRule, `${brkField}.recurrence`));
      c.merge(validateTimeRange(brk.timeRange as TimeRange, `${brkField}.timeRange`));
    });
  }

  return c.toResult();
}

export function validateFixedCommitments(
  commitments: FixedCommitment[],
  weekStartDate?: IsoDate,
  field = "fixedCommitments"
): ValidationResult {
  const c = createCollector();

  if (!Array.isArray(commitments)) {
    c.error("INVALID_COMMITMENTS", field, "fixedCommitments must be an array.");
    return c.toResult();
  }

  const ids = new Set<string>();
  const validItems: FixedCommitment[] = [];
  const overnightGroups = new Map<string, { item: FixedCommitment; idx: number }[]>();

  commitments.forEach((item, idx) => {
    const itemField = `${field}[${idx}]`;

    if (!isRecord(item)) {
      c.error("INVALID_COMMITMENT", itemField, "FixedCommitment must be an object.");
      return;
    }

    if (!isNonEmptyString(item.id)) {
      c.error("INVALID_ID", `${itemField}.id`, "FixedCommitment id must be a non-empty string.");
    } else if (ids.has(item.id)) {
      c.error("DUPLICATE_ID", `${itemField}.id`, `Duplicate FixedCommitment id "${item.id}".`);
    } else {
      ids.add(item.id);
    }

    if (!isNonEmptyString(item.title)) {
      c.error("INVALID_TITLE", `${itemField}.title`, "FixedCommitment title must be a non-empty string.");
    }

    if (item.isLocked !== true) {
      c.error(
        "COMMITMENT_NOT_LOCKED",
        `${itemField}.isLocked`,
        "FixedCommitment must always have isLocked === true."
      );
    }

    if (!item.confirmed) {
      c.warn(
        "UNCONFIRMED_COMMITMENT",
        `${itemField}.confirmed`,
        `FixedCommitment "${isNonEmptyString(item.title) ? item.title : itemField}" is unconfirmed and will be excluded until reviewed.`
      );
    }

    if (item.bufferBeforeMinutes !== undefined && !isNonNegativeInteger(item.bufferBeforeMinutes)) {
      c.error(
        "INVALID_BUFFER",
        `${itemField}.bufferBeforeMinutes`,
        "bufferBeforeMinutes must be a non-negative integer."
      );
    }
    if (item.bufferAfterMinutes !== undefined && !isNonNegativeInteger(item.bufferAfterMinutes)) {
      c.error(
        "INVALID_BUFFER",
        `${itemField}.bufferAfterMinutes`,
        "bufferAfterMinutes must be a non-negative integer."
      );
    }

    const timeRes = validateTimeRange(item.timeRange as TimeRange, `${itemField}.timeRange`);
    const recRes = validateRecurrenceRule(item.recurrence as RecurrenceRule, `${itemField}.recurrence`);
    c.merge(timeRes);
    c.merge(recRes);

    if (timeRes.valid && recRes.valid) {
      validItems.push(item as unknown as FixedCommitment);
    }

    if (item.overnightLink !== undefined) {
      if (!isRecord(item.overnightLink)) {
        c.error(
          "INVALID_OVERNIGHT_LINK",
          `${itemField}.overnightLink`,
          "overnightLink must be an object with linkedOccurrenceId and segment."
        );
      } else {
        const { linkedOccurrenceId, segment } = item.overnightLink;
        if (!isNonEmptyString(linkedOccurrenceId)) {
          c.error(
            "INVALID_OVERNIGHT_LINK",
            `${itemField}.overnightLink.linkedOccurrenceId`,
            "linkedOccurrenceId must be a non-empty string."
          );
        } else {
          const list = overnightGroups.get(linkedOccurrenceId) ?? [];
          list.push({ item: item as unknown as FixedCommitment, idx });
          overnightGroups.set(linkedOccurrenceId, list);
        }

        if (segment !== 1 && segment !== 2) {
          c.error(
            "INVALID_OVERNIGHT_SEGMENT",
            `${itemField}.overnightLink.segment`,
            "Overnight segment identifier must be 1 or 2."
          );
        }
      }
    }
  });

  // Validate overnight commitment pairs (defensive against malformed recurrence/timeRange)
  for (const [linkedId, group] of overnightGroups.entries()) {
    const seg1Entry = group.find((g) => g.item.overnightLink?.segment === 1);
    const seg2Entry = group.find((g) => g.item.overnightLink?.segment === 2);

    if (group.length !== 2 || !seg1Entry || !seg2Entry) {
      c.error(
        "INCOMPLETE_OVERNIGHT_PAIR",
        field,
        `Overnight commitment "${linkedId}" must have exactly 2 linked records (segment 1 and segment 2).`
      );
      continue;
    }

    const seg1 = seg1Entry.item;
    const seg2 = seg2Entry.item;
    const pairField = `${field}[overnight:${linkedId}]`;

    if (isValidTimeRangeValues(seg1.timeRange) && seg1.timeRange.endMinute !== 1440) {
      c.error(
        "INVALID_OVERNIGHT_BOUNDARY",
        `${field}[${seg1Entry.idx}].timeRange.endMinute`,
        `Segment 1 of overnight commitment "${linkedId}" must end at 1440 (24:00).`
      );
    }
    if (isValidTimeRangeValues(seg2.timeRange) && seg2.timeRange.startMinute !== 0) {
      c.error(
        "INVALID_OVERNIGHT_BOUNDARY",
        `${field}[${seg2Entry.idx}].timeRange.startMinute`,
        `Segment 2 of overnight commitment "${linkedId}" must start at 0 (00:00).`
      );
    }

    if (seg1.confirmed !== seg2.confirmed) {
      c.error(
        "MISMATCHED_OVERNIGHT_CONFIRMATION",
        pairField,
        `Both segments of overnight commitment "${linkedId}" must share the same confirmed state.`
      );
    }

    // Only inspect recurrence fields after confirming both are objects with valid patterns
    if (!isRecord(seg1.recurrence) || !isRecord(seg2.recurrence)) {
      continue;
    }

    const pat1 = seg1.recurrence.pattern;
    const pat2 = seg2.recurrence.pattern;
    if ((pat1 !== "once" && pat1 !== "weekly") || (pat2 !== "once" && pat2 !== "weekly")) {
      continue;
    }

    if (pat1 !== pat2) {
      c.error(
        "MISMATCHED_OVERNIGHT_RECURRENCE",
        pairField,
        `Both segments of overnight commitment "${linkedId}" must use the same recurrence pattern.`
      );
      continue;
    }

    if (!isValidIsoDate(seg1.recurrence.startDate) || !isValidIsoDate(seg2.recurrence.startDate)) {
      continue;
    }

    const expectedSeg2Start = addDaysToIsoDate(seg1.recurrence.startDate, 1);
    if (seg2.recurrence.startDate !== expectedSeg2Start) {
      c.error(
        "MISMATCHED_OVERNIGHT_DATE",
        `${field}[${seg2Entry.idx}].recurrence.startDate`,
        `Segment 2 startDate must be ${expectedSeg2Start} (+1 calendar day after segment 1).`
      );
    }

    // Only compare excludedDates when both sides are structurally valid arrays (or omitted)
    if (
      isValidExcludedDatesArray(seg1.recurrence.excludedDates) &&
      isValidExcludedDatesArray(seg2.recurrence.excludedDates)
    ) {
      const expectedExcluded = sortedUniqueDates(
        seg1.recurrence.excludedDates?.map((d) => addDaysToIsoDate(d, 1))
      );
      const actualExcluded = sortedUniqueDates(seg2.recurrence.excludedDates);
      if (
        expectedExcluded.length !== actualExcluded.length ||
        expectedExcluded.some((d, i) => d !== actualExcluded[i])
      ) {
        c.error(
          "MISMATCHED_OVERNIGHT_EXCLUDED_DATES",
          `${field}[${seg2Entry.idx}].recurrence.excludedDates`,
          "Segment 2 excludedDates must match segment 1 excludedDates shifted forward by +1 calendar day."
        );
      }
    }

    if (pat1 === "weekly" && pat2 === "weekly") {
      // Only compare weekday arrays after both pass structural checks
      if (
        isValidDaysOfWeekArray(seg1.recurrence.daysOfWeek) &&
        isValidDaysOfWeekArray(seg2.recurrence.daysOfWeek)
      ) {
        const expectedDays = sortedUniqueDays(
          seg1.recurrence.daysOfWeek.map((d) => ((d + 1) % 7) as DayOfWeek)
        );
        const actualDays = sortedUniqueDays(seg2.recurrence.daysOfWeek);

        if (
          expectedDays.length !== actualDays.length ||
          expectedDays.some((d, i) => d !== actualDays[i])
        ) {
          c.error(
            "MISMATCHED_OVERNIGHT_WEEKDAYS",
            `${field}[${seg2Entry.idx}].recurrence.daysOfWeek`,
            "Segment 2 daysOfWeek must equal segment 1 daysOfWeek shifted by (day + 1) % 7 (including Sunday -> Monday rollover)."
          );
        }
      }

      const hasEnd1 = seg1.recurrence.endDate !== undefined;
      const hasEnd2 = seg2.recurrence.endDate !== undefined;
      if (hasEnd1 !== hasEnd2) {
        c.error(
          "MISMATCHED_OVERNIGHT_END_DATE",
          pairField,
          `Both segments of recurring overnight commitment "${linkedId}" must either both specify endDate or both omit it.`
        );
      } else if (
        hasEnd1 &&
        hasEnd2 &&
        isValidIsoDate(seg1.recurrence.endDate) &&
        isValidIsoDate(seg2.recurrence.endDate)
      ) {
        const expectedEnd = addDaysToIsoDate(seg1.recurrence.endDate, 1);
        if (seg2.recurrence.endDate !== expectedEnd) {
          c.error(
            "MISMATCHED_OVERNIGHT_END_DATE",
            `${field}[${seg2Entry.idx}].recurrence.endDate`,
            `Segment 2 endDate must be ${expectedEnd} (+1 calendar day after segment 1 endDate).`
          );
        }
      }
    }
  }

  // Warn (never block) on overlapping confirmed fixed commitments
  const confirmed = validItems.filter((item) => item.confirmed);

  if (weekStartDate && isValidIsoDate(weekStartDate)) {
    const warnedPairs = new Set<string>();
    for (let offset = 0; offset < 7; offset++) {
      const date = addDaysToIsoDate(weekStartDate, offset);
      const activeToday = confirmed.filter((item) => doesRecurrenceMatchDate(item.recurrence, date));
      for (let i = 0; i < activeToday.length; i++) {
        for (let j = i + 1; j < activeToday.length; j++) {
          const a = activeToday[i];
          const b = activeToday[j];
          const pairKey = [a.id, b.id].sort().join("::");
          if (!warnedPairs.has(pairKey) && doTimeRangesOverlap(a.timeRange, b.timeRange)) {
            warnedPairs.add(pairKey);
            c.warn(
              "FIXED_COMMITMENT_OVERLAP",
              field,
              `Confirmed commitments "${a.title}" and "${b.title}" overlap on ${date}. Review which commitment to keep.`
            );
          }
        }
      }
    }
  } else {
    for (let i = 0; i < confirmed.length; i++) {
      for (let j = i + 1; j < confirmed.length; j++) {
        const a = confirmed[i];
        const b = confirmed[j];
        if (
          a.recurrence.pattern === "once" &&
          b.recurrence.pattern === "once" &&
          a.recurrence.startDate === b.recurrence.startDate &&
          doTimeRangesOverlap(a.timeRange, b.timeRange)
        ) {
          c.warn(
            "FIXED_COMMITMENT_OVERLAP",
            field,
            `Confirmed commitments "${a.title}" and "${b.title}" overlap on ${a.recurrence.startDate}. Review which commitment to keep.`
          );
        }
      }
    }
  }

  return c.toResult();
}

export function validateActivity(activity: Activity, field = "activity"): ValidationResult {
  const c = createCollector();

  if (!isRecord(activity)) {
    c.error("INVALID_ACTIVITY", field, "Activity must be an object.");
    return c.toResult();
  }

  if (!isNonEmptyString(activity.id)) {
    c.error("INVALID_ID", `${field}.id`, "Activity id must be a non-empty string.");
  }
  if (!isNonEmptyString(activity.title)) {
    c.error("INVALID_TITLE", `${field}.title`, "Activity title must be a non-empty string.");
  }

  if (
    typeof activity.priority !== "number" ||
    !Number.isInteger(activity.priority) ||
    activity.priority < 1 ||
    activity.priority > 5
  ) {
    c.error("INVALID_PRIORITY", `${field}.priority`, "priority must be an integer between 1 and 5.");
  }

  const startOk = isValidIsoDate(activity.startDate);
  if (!startOk) {
    c.error(
      "INVALID_DATE",
      `${field}.startDate`,
      `Invalid startDate "${String(activity.startDate)}". Expected YYYY-MM-DD.`
    );
  }

  if (activity.isDeadlineBased && activity.dueDate === undefined) {
    c.error(
      "MISSING_DUE_DATE",
      `${field}.dueDate`,
      "Deadline-based activities must specify a dueDate."
    );
  }

  if (activity.dueDate !== undefined) {
    if (!isValidIsoDate(activity.dueDate)) {
      c.error(
        "INVALID_DATE",
        `${field}.dueDate`,
        `Invalid dueDate "${String(activity.dueDate)}". Expected YYYY-MM-DD.`
      );
    } else if (startOk && activity.dueDate < activity.startDate) {
      c.error(
        "INVALID_DATE_ORDER",
        `${field}.dueDate`,
        "dueDate cannot be earlier than startDate."
      );
    }
  }

  if (activity.dueMinute !== undefined) {
    if (
      typeof activity.dueMinute !== "number" ||
      !Number.isInteger(activity.dueMinute) ||
      activity.dueMinute < 0 ||
      activity.dueMinute > 1440
    ) {
      c.error(
        "INVALID_DUE_MINUTE",
        `${field}.dueMinute`,
        "dueMinute must be an integer between 0 and 1440."
      );
    }
  }

  // Target validation
  const t = activity.target;
  if (!isRecord(t)) {
    c.error("INVALID_TARGET", `${field}.target`, "Activity target is required.");
  } else {
    if (!isPositiveFiniteNumber(t.targetValue)) {
      c.error("INVALID_TARGET_VALUE", `${field}.target.targetValue`, "targetValue must be greater than 0.");
    } else if (t.unit === "minutes" && !Number.isInteger(t.targetValue)) {
      c.error(
        "INVALID_TARGET_VALUE",
        `${field}.target.targetValue`,
        "Minutes targetValue must be a positive integer."
      );
    }

    if (t.mode === "minimum") {
      if (!isPositiveFiniteNumber(t.minimumValue)) {
        c.error(
          "INVALID_MINIMUM_VALUE",
          `${field}.target.minimumValue`,
          'mode "minimum" requires minimumValue > 0.'
        );
      } else {
        if (t.unit === "minutes" && !Number.isInteger(t.minimumValue)) {
          c.error(
            "INVALID_MINIMUM_VALUE",
            `${field}.target.minimumValue`,
            "Minutes minimumValue must be a positive integer."
          );
        }
        if (isPositiveFiniteNumber(t.targetValue) && t.minimumValue > t.targetValue) {
          c.error(
            "INVALID_MINIMUM_VALUE",
            `${field}.target.minimumValue`,
            "minimumValue cannot exceed targetValue."
          );
        }
      }
    }

    if (t.unit === "count") {
      if (
        typeof t.estimatedMinutesPerUnit !== "number" ||
        !Number.isInteger(t.estimatedMinutesPerUnit) ||
        t.estimatedMinutesPerUnit < 5
      ) {
        c.error(
          "INVALID_MINUTES_PER_UNIT",
          `${field}.target.estimatedMinutesPerUnit`,
          "Count targets require an integer estimatedMinutesPerUnit >= 5."
        );
      }
    }

    if (t.activeDays !== undefined) {
      if (!Array.isArray(t.activeDays) || t.activeDays.length === 0) {
        c.error(
          "INVALID_ACTIVE_DAYS",
          `${field}.target.activeDays`,
          "activeDays must be a non-empty array if provided."
        );
      } else {
        const seen = new Set<number>();
        t.activeDays.forEach((d, idx) => {
          if (!isValidDayOfWeek(d)) {
            c.error(
              "INVALID_WEEKDAY",
              `${field}.target.activeDays[${idx}]`,
              "Weekday must be an integer between 0 and 6."
            );
          } else if (seen.has(d)) {
            c.error(
              "DUPLICATE_WEEKDAY",
              `${field}.target.activeDays[${idx}]`,
              `Duplicate weekday ${d} in activeDays.`
            );
          } else {
            seen.add(d);
          }
        });
      }
    }
  }

  // Scheduling preferences validation
  const p = activity.preferences;
  if (!isRecord(p)) {
    c.error("INVALID_PREFERENCES", `${field}.preferences`, "SchedulingPreferences are required.");
  } else {
    if (
      typeof p.minSessionMinutes !== "number" ||
      !Number.isInteger(p.minSessionMinutes) ||
      p.minSessionMinutes < 15
    ) {
      c.error(
        "INVALID_MIN_SESSION",
        `${field}.preferences.minSessionMinutes`,
        "minSessionMinutes must be an integer >= 15."
      );
    }
    if (
      typeof p.maxSessionMinutes !== "number" ||
      !Number.isInteger(p.maxSessionMinutes) ||
      p.maxSessionMinutes > 240
    ) {
      c.error(
        "INVALID_MAX_SESSION",
        `${field}.preferences.maxSessionMinutes`,
        "maxSessionMinutes must be an integer <= 240."
      );
    }
    if (
      typeof p.minSessionMinutes === "number" &&
      typeof p.maxSessionMinutes === "number" &&
      Number.isInteger(p.minSessionMinutes) &&
      Number.isInteger(p.maxSessionMinutes) &&
      p.maxSessionMinutes < p.minSessionMinutes
    ) {
      c.error(
        "INVALID_SESSION_RANGE",
        `${field}.preferences`,
        "maxSessionMinutes must be greater than or equal to minSessionMinutes."
      );
    }
  }

  return c.toResult();
}

export function validateActivityProgress(
  progress: ActivityProgress,
  activitiesById: ReadonlyMap<string, Activity>,
  field = "progress"
): ValidationResult {
  const c = createCollector();

  if (!isRecord(progress)) {
    c.error("INVALID_PROGRESS_RECORD", field, "ActivityProgress must be an object.");
    return c.toResult();
  }

  const weekStartOk = isValidIsoDate(progress.weekStartDate);
  if (!weekStartOk) {
    c.error(
      "INVALID_DATE",
      `${field}.weekStartDate`,
      `Invalid weekStartDate "${String(progress.weekStartDate)}". Expected YYYY-MM-DD.`
    );
  } else if (getDayOfWeek(progress.weekStartDate) !== 0) {
    c.error(
      "WEEK_START_NOT_MONDAY",
      `${field}.weekStartDate`,
      `weekStartDate "${progress.weekStartDate}" must be a Monday (dayOfWeek 0).`
    );
  }

  const activity =
    activitiesById instanceof Map && typeof progress.activityId === "string"
      ? activitiesById.get(progress.activityId)
      : undefined;
  if (!activity) {
    c.error(
      "UNKNOWN_ACTIVITY_ID",
      `${field}.activityId`,
      `ActivityProgress references unknown activityId "${String(progress.activityId)}".`
    );
  }

  if (!isNonNegativeInteger(progress.completedMinutes)) {
    c.error(
      "INVALID_PROGRESS",
      `${field}.completedMinutes`,
      "completedMinutes must be a non-negative integer."
    );
  }
  if (!isNonNegativeFiniteNumber(progress.completedUnits)) {
    c.error(
      "INVALID_PROGRESS",
      `${field}.completedUnits`,
      "completedUnits must be a non-negative number."
    );
  }
  if (!isNonNegativeInteger(progress.missedMinutes)) {
    c.error(
      "INVALID_PROGRESS",
      `${field}.missedMinutes`,
      "missedMinutes must be a non-negative integer."
    );
  }

  if (activity && isRecord(activity.target) && activity.target.unit === "minutes" && progress.completedUnits !== 0) {
    c.error(
      "INCONSISTENT_PROGRESS_UNIT",
      `${field}.completedUnits`,
      `Activity "${activity.title}" uses unit "minutes", so completedUnits must be 0.`
    );
  }

  const weekEnd = weekStartOk ? addDaysToIsoDate(progress.weekStartDate, 6) : undefined;
  let sumMinutes = 0;
  let sumUnits = 0;

  if (!isRecord(progress.completedByDate)) {
    c.error(
      "INVALID_PROGRESS_MAP",
      `${field}.completedByDate`,
      "completedByDate must be a plain object keyed by YYYY-MM-DD."
    );
  } else {
    for (const [dateKey, entry] of Object.entries(progress.completedByDate)) {
      const entryField = `${field}.completedByDate["${dateKey}"]`;
      if (!isValidIsoDate(dateKey)) {
        c.error("INVALID_DATE", entryField, `Invalid date key "${dateKey}" in completedByDate.`);
      } else if (weekStartOk && weekEnd && (dateKey < progress.weekStartDate || dateKey > weekEnd)) {
        c.error(
          "PROGRESS_DATE_OUT_OF_WEEK",
          entryField,
          `Date "${dateKey}" falls outside the week ${progress.weekStartDate}..${weekEnd}.`
        );
      }

      if (!isRecord(entry)) {
        c.error("INVALID_PROGRESS_ENTRY", entryField, "DailyProgressEntry must be an object.");
        continue;
      }

      if (!isNonNegativeInteger(entry.completedMinutes)) {
        c.error(
          "INVALID_PROGRESS",
          `${entryField}.completedMinutes`,
          "Daily completedMinutes must be a non-negative integer."
        );
      } else {
        sumMinutes += entry.completedMinutes;
      }

      if (!isNonNegativeFiniteNumber(entry.completedUnits)) {
        c.error(
          "INVALID_PROGRESS",
          `${entryField}.completedUnits`,
          "Daily completedUnits must be a non-negative number."
        );
      } else {
        if (
          activity &&
          isRecord(activity.target) &&
          activity.target.unit === "minutes" &&
          entry.completedUnits !== 0
        ) {
          c.error(
            "INCONSISTENT_PROGRESS_UNIT",
            `${entryField}.completedUnits`,
            `Activity "${activity.title}" uses unit "minutes", so daily completedUnits must be 0.`
          );
        }
        sumUnits += entry.completedUnits;
      }
    }

    if (isNonNegativeInteger(progress.completedMinutes) && progress.completedMinutes !== sumMinutes) {
      c.error(
        "INCONSISTENT_PROGRESS_TOTAL",
        `${field}.completedMinutes`,
        `completedMinutes (${progress.completedMinutes}) does not match sum of completedByDate (${sumMinutes}).`
      );
    }

    if (
      isNonNegativeFiniteNumber(progress.completedUnits) &&
      Math.abs(progress.completedUnits - sumUnits) > PROGRESS_SUM_EPSILON
    ) {
      c.error(
        "INCONSISTENT_PROGRESS_TOTAL",
        `${field}.completedUnits`,
        `completedUnits (${progress.completedUnits}) does not match sum of completedByDate (${sumUnits}).`
      );
    }
  }

  return c.toResult();
}

export function validatePriorProgressTotals(
  prior: PriorProgressTotals,
  activitiesById: ReadonlyMap<string, Activity>,
  field = "priorProgressTotals"
): ValidationResult {
  const c = createCollector();

  if (!isRecord(prior)) {
    c.error("INVALID_PRIOR_PROGRESS", field, "PriorProgressTotals must be an object.");
    return c.toResult();
  }

  const activity =
    activitiesById instanceof Map && typeof prior.activityId === "string"
      ? activitiesById.get(prior.activityId)
      : undefined;
  if (!activity) {
    c.error(
      "UNKNOWN_ACTIVITY_ID",
      `${field}.activityId`,
      `PriorProgressTotals references unknown activityId "${String(prior.activityId)}".`
    );
  }
  if (!isNonNegativeInteger(prior.priorCompletedMinutes)) {
    c.error(
      "INVALID_PROGRESS",
      `${field}.priorCompletedMinutes`,
      "priorCompletedMinutes must be a non-negative integer."
    );
  }
  if (!isNonNegativeFiniteNumber(prior.priorCompletedUnits)) {
    c.error(
      "INVALID_PROGRESS",
      `${field}.priorCompletedUnits`,
      "priorCompletedUnits must be a non-negative number."
    );
  }
  if (
    activity &&
    isRecord(activity.target) &&
    activity.target.unit === "minutes" &&
    prior.priorCompletedUnits !== 0
  ) {
    c.error(
      "INCONSISTENT_PROGRESS_UNIT",
      `${field}.priorCompletedUnits`,
      `Activity "${activity.title}" uses unit "minutes", so priorCompletedUnits must be 0.`
    );
  }
  return c.toResult();
}

export function validateTemporaryBlockedInterval(
  interval: TemporaryBlockedInterval,
  field = "temporaryBlockedInterval"
): ValidationResult {
  const c = createCollector();

  if (!isRecord(interval)) {
    c.error("INVALID_BLOCKED_INTERVAL", field, "TemporaryBlockedInterval must be an object.");
    return c.toResult();
  }

  if (!isValidIsoDate(interval.date)) {
    c.error(
      "INVALID_DATE",
      `${field}.date`,
      `Invalid blocked interval date "${String(interval.date)}". Expected YYYY-MM-DD.`
    );
  }
  c.merge(validateTimeRange(interval.timeRange as TimeRange, `${field}.timeRange`));
  if (typeof interval.active !== "boolean") {
    c.error("INVALID_BLOCKED_STATE", `${field}.active`, "active must be a boolean.");
  }
  return c.toResult();
}

export function validateSchedulingCutoff(
  cutoff: SchedulingCutoff,
  field = "cutoff"
): ValidationResult {
  const c = createCollector();

  if (!isRecord(cutoff)) {
    c.error("INVALID_CUTOFF", field, "SchedulingCutoff must be an object.");
    return c.toResult();
  }

  if (!isValidIsoDate(cutoff.effectiveDate)) {
    c.error(
      "INVALID_DATE",
      `${field}.effectiveDate`,
      `Invalid effectiveDate "${String(cutoff.effectiveDate)}". Expected YYYY-MM-DD.`
    );
  }
  if (
    typeof cutoff.effectiveMinute !== "number" ||
    !Number.isInteger(cutoff.effectiveMinute) ||
    cutoff.effectiveMinute < 0 ||
    cutoff.effectiveMinute > 1440
  ) {
    c.error(
      "INVALID_EFFECTIVE_MINUTE",
      `${field}.effectiveMinute`,
      "effectiveMinute must be an integer between 0 and 1440."
    );
  }
  return c.toResult();
}

// ---------------------------------------------------------------------------
// Top-level Scheduler Input Validator
// ---------------------------------------------------------------------------

export function validateSchedulerInput(input: SchedulerInput): ValidationResult {
  const c = createCollector();

  if (!isRecord(input)) {
    c.error("INVALID_INPUT", "input", "SchedulerInput must be an object.");
    return c.toResult();
  }

  const weekStartOk = isValidIsoDate(input.weekStartDate);
  if (!weekStartOk) {
    c.error(
      "INVALID_DATE",
      "weekStartDate",
      `Invalid weekStartDate "${String(input.weekStartDate)}". Expected YYYY-MM-DD.`
    );
  } else if (getDayOfWeek(input.weekStartDate) !== 0) {
    c.error(
      "WEEK_START_NOT_MONDAY",
      "weekStartDate",
      `weekStartDate "${input.weekStartDate}" must be a Monday (dayOfWeek 0).`
    );
  }

  c.merge(validateAvailabilitySettings(input.availability as AvailabilitySettings));
  c.merge(
    validateFixedCommitments(
      input.fixedCommitments as FixedCommitment[],
      weekStartOk ? input.weekStartDate : undefined
    )
  );

  // Activities + duplicate ID map
  const activitiesById = new Map<string, Activity>();
  if (!Array.isArray(input.activities)) {
    c.error("INVALID_ACTIVITIES", "activities", "activities must be an array.");
  } else {
    input.activities.forEach((activity, idx) => {
      c.merge(validateActivity(activity, `activities[${idx}]`));
      if (isRecord(activity) && isNonEmptyString(activity.id)) {
        if (activitiesById.has(activity.id)) {
          c.error(
            "DUPLICATE_ID",
            `activities[${idx}].id`,
            `Duplicate Activity id "${activity.id}".`
          );
        } else {
          activitiesById.set(activity.id, activity as unknown as Activity);
        }
      }
    });
  }

  // Progress records (at most one per activityId + weekStartDate)
  if (input.progress !== undefined) {
    if (!Array.isArray(input.progress)) {
      c.error("INVALID_PROGRESS_LIST", "progress", "progress must be an array.");
    } else {
      const progressKeys = new Set<string>();
      input.progress.forEach((prog, idx) => {
        c.merge(validateActivityProgress(prog, activitiesById, `progress[${idx}]`));
        if (isRecord(prog) && typeof prog.activityId === "string" && typeof prog.weekStartDate === "string") {
          const key = `${prog.activityId}::${prog.weekStartDate}`;
          if (progressKeys.has(key)) {
            c.error(
              "DUPLICATE_PROGRESS_RECORD",
              `progress[${idx}]`,
              `Duplicate ActivityProgress record for activity "${prog.activityId}" in week ${prog.weekStartDate}.`
            );
          } else {
            progressKeys.add(key);
          }
        }
      });
    }
  }

  if (input.priorProgressTotals !== undefined) {
    if (!Array.isArray(input.priorProgressTotals)) {
      c.error(
        "INVALID_PRIOR_PROGRESS_LIST",
        "priorProgressTotals",
        "priorProgressTotals must be an array."
      );
    } else {
      const priorIds = new Set<string>();
      input.priorProgressTotals.forEach((prior, idx) => {
        c.merge(validatePriorProgressTotals(prior, activitiesById, `priorProgressTotals[${idx}]`));
        if (isRecord(prior) && typeof prior.activityId === "string") {
          if (priorIds.has(prior.activityId)) {
            c.error(
              "DUPLICATE_PRIOR_PROGRESS",
              `priorProgressTotals[${idx}].activityId`,
              `Duplicate PriorProgressTotals for activity "${prior.activityId}".`
            );
          } else {
            priorIds.add(prior.activityId);
          }
        }
      });
    }
  }

  if (input.cutoff !== undefined) {
    c.merge(validateSchedulingCutoff(input.cutoff));
  }

  if (input.temporaryBlockedIntervals !== undefined) {
    if (!Array.isArray(input.temporaryBlockedIntervals)) {
      c.error(
        "INVALID_BLOCKED_INTERVALS",
        "temporaryBlockedIntervals",
        "temporaryBlockedIntervals must be an array."
      );
    } else {
      input.temporaryBlockedIntervals.forEach((interval, idx) => {
        c.merge(
          validateTemporaryBlockedInterval(interval, `temporaryBlockedIntervals[${idx}]`)
        );
      });
    }
  }

  return c.toResult();
}
