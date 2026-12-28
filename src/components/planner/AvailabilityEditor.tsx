"use client";

import { useState } from "react";
import { ClockIcon } from "@/components/Icons";
import {
  formatDuration,
  minutesToTimeLabel,
  timeInputToMinutes,
} from "@/lib/planner/format";
import type {
  AvailabilitySettings,
  DayOfWeek,
  IsoDate,
  ProtectedBreak,
  RecurrenceRule,
  TimeRange,
  ValidationIssue,
} from "@/lib/scheduler/types";
import {
  isValidIsoDate,
  validateAvailabilitySettings,
  validateRecurrenceRule,
  validateTimeRange,
} from "@/lib/scheduler/validate";

const DAY_LABELS: { day: DayOfWeek; short: string; full: string }[] = [
  { day: 0, short: "Mon", full: "Monday" },
  { day: 1, short: "Tue", full: "Tuesday" },
  { day: 2, short: "Wed", full: "Wednesday" },
  { day: 3, short: "Thu", full: "Thursday" },
  { day: 4, short: "Fri", full: "Friday" },
  { day: 5, short: "Sat", full: "Saturday" },
  { day: 6, short: "Sun", full: "Sunday" },
];

const COMMON_TIMEZONES = [
  "Asia/Kolkata",
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Asia/Singapore",
  "Australia/Sydney",
];

interface DraftWindow {
  start: string;
  end: string;
  endOfDay: boolean;
}

interface DraftDay {
  dayOfWeek: DayOfWeek;
  isPreferredRestDay: boolean;
  maxActivityMinutes: string;
  windows: DraftWindow[];
}

interface DraftBreak {
  id: string;
  label: string;
  pattern: "once" | "weekly";
  startDate: string;
  endDate: string;
  daysOfWeek: DayOfWeek[];
  excludedDates: string;
  start: string;
  end: string;
  endOfDay: boolean;
}

function toDraftWindow(range: TimeRange): DraftWindow {
  return {
    start: minutesToTimeLabel(range.startMinute, "24h"),
    end: range.endMinute === 1440 ? "23:59" : minutesToTimeLabel(range.endMinute, "24h"),
    endOfDay: range.endMinute === 1440,
  };
}

function toDraftBreak(brk: ProtectedBreak): DraftBreak {
  const rec = brk.recurrence;
  return {
    id: brk.id,
    label: brk.label,
    pattern: rec.pattern,
    startDate: rec.startDate,
    endDate: rec.pattern === "weekly" ? rec.endDate ?? "" : "",
    daysOfWeek: rec.pattern === "weekly" ? [...rec.daysOfWeek] : [0, 1, 2, 3, 4],
    excludedDates: (rec.excludedDates ?? []).join(", "),
    start: minutesToTimeLabel(brk.timeRange.startMinute, "24h"),
    end: brk.timeRange.endMinute === 1440 ? "23:59" : minutesToTimeLabel(brk.timeRange.endMinute, "24h"),
    endOfDay: brk.timeRange.endMinute === 1440,
  };
}

function parseExcludedDates(raw: string): IsoDate[] | undefined {
  const tokens = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return tokens.length > 0 ? tokens : undefined;
}

function parseOptionalNonNegInt(raw: string): number | undefined | null {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

function createId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

interface AvailabilityEditorProps {
  availability: AvailabilitySettings;
  weekStartDate: IsoDate;
  onSave: (next: AvailabilitySettings) => void;
}

export default function AvailabilityEditor({
  availability,
  weekStartDate,
  onSave,
}: AvailabilityEditorProps) {
  const [timezone, setTimezone] = useState(availability.timezone);
  const [defaultBreakMinutes, setDefaultBreakMinutes] = useState(
    String(availability.defaultBreakMinutes)
  );
  const [maxWeeklyActivityMinutes, setMaxWeeklyActivityMinutes] = useState(
    String(availability.maxWeeklyActivityMinutes)
  );
  const [lateEveningStart, setLateEveningStart] = useState(
    availability.lateEveningStartMinute === 1440
      ? "23:59"
      : minutesToTimeLabel(availability.lateEveningStartMinute, "24h")
  );
  const [lateEveningEndOfDay, setLateEveningEndOfDay] = useState(
    availability.lateEveningStartMinute === 1440
  );

  const [days, setDays] = useState<DraftDay[]>(() => {
    const byDow = new Map(availability.dailyWindows.map((d) => [d.dayOfWeek, d]));
    return DAY_LABELS.map(({ day }) => {
      const existing = byDow.get(day);
      return {
        dayOfWeek: day,
        isPreferredRestDay: existing?.isPreferredRestDay ?? false,
        maxActivityMinutes:
          existing?.maxActivityMinutes !== undefined
            ? String(existing.maxActivityMinutes)
            : "",
        windows: existing ? existing.usableWindows.map(toDraftWindow) : [],
      };
    });
  });

  const [breaks, setBreaks] = useState<DraftBreak[]>(() =>
    availability.protectedBreaks.map(toDraftBreak)
  );
  const [errors, setErrors] = useState<ValidationIssue[]>([]);
  const [warnings, setWarnings] = useState<ValidationIssue[]>([]);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  function markDirty() {
    setIsDirty(true);
    setSavedNotice(null);
  }

  function updateDay(day: DayOfWeek, updater: (prev: DraftDay) => DraftDay) {
    markDirty();
    setDays((prev) => prev.map((d) => (d.dayOfWeek === day ? updater(d) : d)));
  }

  function addWindow(day: DayOfWeek) {
    updateDay(day, (d) => ({
      ...d,
      windows: [...d.windows, { start: "09:00", end: "17:00", endOfDay: false }],
    }));
  }

  function updateWindow(day: DayOfWeek, idx: number, patch: Partial<DraftWindow>) {
    updateDay(day, (d) => ({
      ...d,
      windows: d.windows.map((w, i) => (i === idx ? { ...w, ...patch } : w)),
    }));
  }

  function removeWindow(day: DayOfWeek, idx: number) {
    updateDay(day, (d) => ({
      ...d,
      windows: d.windows.filter((_, i) => i !== idx),
    }));
  }

  function addBreak() {
    markDirty();
    setBreaks((prev) => [
      ...prev,
      {
        id: createId("brk"),
        label: "",
        pattern: "weekly",
        startDate: weekStartDate,
        endDate: "",
        daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
        excludedDates: "",
        start: "13:00",
        end: "14:00",
        endOfDay: false,
      },
    ]);
  }

  function updateBreak(id: string, patch: Partial<DraftBreak>) {
    markDirty();
    setBreaks((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  }

  function toggleBreakDay(id: string, day: DayOfWeek) {
    markDirty();
    setBreaks((prev) =>
      prev.map((b) => {
        if (b.id !== id) return b;
        const exists = b.daysOfWeek.includes(day);
        const next = exists
          ? b.daysOfWeek.filter((d) => d !== day)
          : [...b.daysOfWeek, day].sort((a, c) => a - c);
        return { ...b, daysOfWeek: next };
      })
    );
  }

  function removeBreak(id: string) {
    markDirty();
    setBreaks((prev) => prev.filter((b) => b.id !== id));
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const parseErrors: ValidationIssue[] = [];

    const breakMins = parseOptionalNonNegInt(defaultBreakMinutes);
    if (breakMins === undefined || breakMins === null) {
      parseErrors.push({
        severity: "error",
        code: "INVALID_BREAK_MINUTES",
        field: "availability.defaultBreakMinutes",
        message: "Default break duration must be a non-negative integer.",
      });
    }

    const weeklyCap = parseOptionalNonNegInt(maxWeeklyActivityMinutes);
    if (weeklyCap === undefined || weeklyCap === null) {
      parseErrors.push({
        severity: "error",
        code: "INVALID_MAX_WEEKLY_MINUTES",
        field: "availability.maxWeeklyActivityMinutes",
        message: "Max weekly activity minutes must be an integer between 0 and 10080.",
      });
    }

    const lateMin = lateEveningEndOfDay ? 1440 : timeInputToMinutes(lateEveningStart);
    if (lateMin === null) {
      parseErrors.push({
        severity: "error",
        code: "INVALID_LATE_EVENING_MINUTE",
        field: "availability.lateEveningStartMinute",
        message: "Enter a valid late-evening start time (HH:MM).",
      });
    }

    const builtDays = days.map((d) => {
      const cap = parseOptionalNonNegInt(d.maxActivityMinutes);
      if (cap === null) {
        parseErrors.push({
          severity: "error",
          code: "INVALID_DURATION",
          field: `availability.dailyWindows[${d.dayOfWeek}].maxActivityMinutes`,
          message: `${DAY_LABELS[d.dayOfWeek].full} daily cap must be a non-negative integer or blank.`,
        });
      }

      const usableWindows: TimeRange[] = [];
      d.windows.forEach((w, idx) => {
        const startMin = timeInputToMinutes(w.start);
        const endMin = w.endOfDay ? 1440 : timeInputToMinutes(w.end);
        const field = `availability.dailyWindows[${d.dayOfWeek}].usableWindows[${idx}]`;
        if (startMin === null || endMin === null) {
          parseErrors.push({
            severity: "error",
            code: "INVALID_TIME_RANGE",
            field,
            message: `${DAY_LABELS[d.dayOfWeek].full} window #${idx + 1} needs valid start and end times.`,
          });
          return;
        }
        const range = { startMinute: startMin, endMinute: endMin };
        const rangeCheck = validateTimeRange(range, field);
        parseErrors.push(...rangeCheck.errors);
        usableWindows.push(range);
      });

      return {
        dayOfWeek: d.dayOfWeek,
        usableWindows,
        ...(typeof cap === "number" ? { maxActivityMinutes: cap } : {}),
        isPreferredRestDay: d.isPreferredRestDay,
      };
    });

    const builtBreaks: ProtectedBreak[] = [];
    breaks.forEach((b, idx) => {
      const brkField = `availability.protectedBreaks[${idx}]`;
      const startMin = timeInputToMinutes(b.start);
      const endMin = b.endOfDay ? 1440 : timeInputToMinutes(b.end);
      if (startMin === null || endMin === null) {
        parseErrors.push({
          severity: "error",
          code: "INVALID_TIME_RANGE",
          field: `${brkField}.timeRange`,
          message: `Protected break "${b.label || `#${idx + 1}`}" needs valid start and end times.`,
        });
      }

      const excludedDates = parseExcludedDates(b.excludedDates);
      const recurrence: RecurrenceRule =
        b.pattern === "once"
          ? {
              pattern: "once",
              startDate: b.startDate.trim(),
              ...(excludedDates ? { excludedDates } : {}),
            }
          : {
              pattern: "weekly",
              daysOfWeek: [...b.daysOfWeek],
              startDate: b.startDate.trim(),
              ...(b.endDate.trim() ? { endDate: b.endDate.trim() } : {}),
              ...(excludedDates ? { excludedDates } : {}),
            };

      if (!isValidIsoDate(b.startDate.trim())) {
        parseErrors.push({
          severity: "error",
          code: "INVALID_DATE",
          field: `${brkField}.recurrence.startDate`,
          message: `Protected break "${b.label || `#${idx + 1}`}" needs a valid YYYY-MM-DD start date.`,
        });
      } else {
        const recCheck = validateRecurrenceRule(recurrence, `${brkField}.recurrence`);
        parseErrors.push(...recCheck.errors);
      }

      if (startMin !== null && endMin !== null) {
        const timeRange = { startMinute: startMin, endMinute: endMin };
        const trCheck = validateTimeRange(timeRange, `${brkField}.timeRange`);
        parseErrors.push(...trCheck.errors);
        builtBreaks.push({
          id: b.id,
          label: b.label.trim(),
          recurrence,
          timeRange,
        });
      }
    });

    const candidate: AvailabilitySettings = {
      timezone: timezone.trim(),
      defaultBreakMinutes: typeof breakMins === "number" ? breakMins : -1,
      maxWeeklyActivityMinutes: typeof weeklyCap === "number" ? weeklyCap : -1,
      lateEveningStartMinute: lateMin ?? -1,
      dailyWindows: builtDays,
      protectedBreaks: builtBreaks,
      updatedAt: new Date().toISOString(),
    };

    // Deduplicate parse errors before running full model validator
    const validation = validateAvailabilitySettings(candidate);
    const mergedMap = new Map<string, ValidationIssue>();
    for (const err of [...parseErrors, ...validation.errors]) {
      mergedMap.set(`${err.code}::${err.field}::${err.message}`, err);
    }
    const mergedErrors = [...mergedMap.values()];

    setWarnings(validation.warnings);
    if (mergedErrors.length > 0) {
      setErrors(mergedErrors);
      setSavedNotice(null);
      return;
    }

    setErrors([]);
    setIsDirty(false);
    setSavedNotice(
      "Availability saved. Any previous schedule was cleared — click Generate Week Plan to calculate a fresh schedule."
    );
    onSave(candidate);
  }

  function fieldErrors(prefix: string): ValidationIssue[] {
    return errors.filter((e) => e.field === prefix || e.field.startsWith(`${prefix}.`));
  }

  const parsedWeeklyCap = parseOptionalNonNegInt(maxWeeklyActivityMinutes);

  return (
    <form onSubmit={handleSave} className="space-y-6" noValidate>
      {/* Honest capacity reminder */}
      <div className="rounded-2xl border border-[#BBF7D0] bg-[#ECFDF5] px-4 py-3 text-xs leading-relaxed text-[#14532D] sm:text-sm">
        <p className="font-semibold">
          Only free hours get scheduled
        </p>
        <p className="mt-0.5 text-xs leading-5 text-[#14532D]/90">
          Fixed classes, buffers, and meal breaks are removed from these windows
          automatically so TrueWeek never overbooks your day.
        </p>
      </div>

      {/* Error Summary */}
      {errors.length > 0 && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-950"
        >
          <p className="text-sm font-semibold">
            Please fix {errors.length}{" "}
            {errors.length === 1 ? "issue" : "issues"} before saving availability
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-4 leading-relaxed">
            {errors.map((err, idx) => (
              <li key={`${err.code}-${err.field}-${idx}`}>
                <span className="font-mono text-[11px] font-semibold">
                  {err.field}
                </span>
                : {err.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950">
          <p className="font-semibold">Notes ({warnings.length})</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4">
            {warnings.map((w, idx) => (
              <li key={`${w.code}-${w.field}-${idx}`}>{w.message}</li>
            ))}
          </ul>
        </div>
      )}

      {savedNotice && (
        <div
          role="status"
          className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-[#14532D]"
        >
          {savedNotice}
        </div>
      )}

      {/* Collapsible General Settings */}
      <section className="rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#082D1C]">
              More settings
            </h2>
            <p className="mt-0.5 text-xs text-[#567565]">
              {timezone || "UTC"} · {defaultBreakMinutes || 0}m breaks ·{" "}
              {typeof parsedWeeklyCap === "number"
                ? `${formatDuration(parsedWeeklyCap)} max/week`
                : "weekly cap"}{" "}
              · Late evening{" "}
              {lateEveningEndOfDay ? "24:00" : lateEveningStart}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAdvanced((prev) => !prev)}
            className="rounded-full border border-[#CFE3D6] bg-[#F6FBF7] px-3.5 py-1.5 text-xs font-semibold text-[#14532D] transition-colors hover:bg-[#E9F3EC] cursor-pointer"
          >
            {showAdvanced ? "Hide settings" : "Edit settings"}
          </button>
        </div>

        {(showAdvanced ||
          fieldErrors("availability.timezone").length > 0 ||
          fieldErrors("availability.defaultBreakMinutes").length > 0 ||
          fieldErrors("availability.maxWeeklyActivityMinutes").length > 0 ||
          fieldErrors("availability.lateEveningStartMinute").length > 0) && (
        <div className="mt-5 grid gap-4 border-t border-[#DCECE1] pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label
              htmlFor="avail-timezone"
              className="block text-xs font-semibold text-[#18181B]"
            >
              Timezone (IANA)
            </label>
            <input
              id="avail-timezone"
              list="trueweek-timezones"
              type="text"
              value={timezone}
              onChange={(e) => {
                markDirty();
                setTimezone(e.target.value);
              }}
              placeholder="e.g. Asia/Kolkata"
              className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#18181B] focus:border-[#14532D] focus:bg-white focus:outline-none"
            />
            <datalist id="trueweek-timezones">
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz} />
              ))}
            </datalist>
            {fieldErrors("availability.timezone").map((err, i) => (
              <p key={i} className="mt-1 text-[11px] text-rose-700">
                {err.message}
              </p>
            ))}
          </div>

          <div>
            <label
              htmlFor="avail-default-break"
              className="block text-xs font-semibold text-[#18181B]"
            >
              Default break between sessions (min)
            </label>
            <input
              id="avail-default-break"
              type="number"
              min={0}
              step={1}
              value={defaultBreakMinutes}
              onChange={(e) => {
                markDirty();
                setDefaultBreakMinutes(e.target.value);
              }}
              className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#18181B] focus:border-[#14532D] focus:bg-white focus:outline-none"
            />
            {fieldErrors("availability.defaultBreakMinutes").map((err, i) => (
              <p key={i} className="mt-1 text-[11px] text-rose-700">
                {err.message}
              </p>
            ))}
          </div>

          <div>
            <label
              htmlFor="avail-max-weekly"
              className="block text-xs font-semibold text-[#18181B]"
            >
              Max weekly activity minutes
            </label>
            <input
              id="avail-max-weekly"
              type="number"
              min={0}
              max={10080}
              step={1}
              value={maxWeeklyActivityMinutes}
              onChange={(e) => {
                markDirty();
                setMaxWeeklyActivityMinutes(e.target.value);
              }}
              className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#18181B] focus:border-[#14532D] focus:bg-white focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-[#78716C]">
              {typeof parsedWeeklyCap === "number"
                ? `${formatDuration(parsedWeeklyCap)} max planned activities / week`
                : "Enter 0–10080 minutes"}
            </p>
            {fieldErrors("availability.maxWeeklyActivityMinutes").map((err, i) => (
              <p key={i} className="mt-1 text-[11px] text-rose-700">
                {err.message}
              </p>
            ))}
          </div>

          <div>
            <label
              htmlFor="avail-late-evening"
              className="block text-xs font-semibold text-[#18181B]"
            >
              Late-evening start time
            </label>
            <input
              id="avail-late-evening"
              type="time"
              value={lateEveningStart}
              disabled={lateEveningEndOfDay}
              onChange={(e) => {
                markDirty();
                setLateEveningStart(e.target.value);
              }}
              className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#18181B] disabled:opacity-60 focus:border-[#14532D] focus:bg-white focus:outline-none"
            />
            <label className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-[#57534E]">
              <input
                type="checkbox"
                checked={lateEveningEndOfDay}
                onChange={(e) => {
                  markDirty();
                  setLateEveningEndOfDay(e.target.checked);
                }}
                className="accent-[#14532D]"
              />
              End of day (24:00)
            </label>
            {fieldErrors("availability.lateEveningStartMinute").map((err, i) => (
              <p key={i} className="mt-1 text-[11px] text-rose-700">
                {err.message}
              </p>
            ))}
          </div>
        </div>
        )}
      </section>

      {/* Daily Windows (Mon–Sun) */}
      <section className="rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[#082D1C]">
              Weekly hours
            </h2>
            <p className="mt-0.5 text-xs text-[#567565]">
              Pick when you are open to study or work each day. Leave a day
              empty if you are completely unavailable.
            </p>
          </div>
          {isDirty && (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[10px] font-semibold text-amber-900">
              Unsaved changes
            </span>
          )}
        </div>

        <div className="mt-5 space-y-2.5">
          {days.map((day) => {
            const label = DAY_LABELS[day.dayOfWeek];
            const dayErrs = errors.filter((e) =>
              e.field.startsWith(`availability.dailyWindows[${day.dayOfWeek}]`)
            );

            return (
              <div
                key={day.dayOfWeek}
                className={`rounded-2xl border p-3.5 sm:p-4 ${
                  day.isPreferredRestDay
                    ? "border-[#BBF7D0] bg-[#ECFDF5]/60"
                    : "border-[#DCECE1] bg-[#F6FBF7]"
                }`}
              >
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="w-24 text-sm font-semibold text-[#082D1C]">
                      {label.full}
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-xs text-[#3F5E4E]">
                      <input
                        type="checkbox"
                        checked={day.isPreferredRestDay}
                        onChange={(e) =>
                          updateDay(day.dayOfWeek, (d) => ({
                            ...d,
                            isPreferredRestDay: e.target.checked,
                          }))
                        }
                        className="accent-[#14532D]"
                      />
                      Rest day
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-xs text-[#567565]">
                      <span>Max/day (min)</span>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        placeholder="No cap"
                        value={day.maxActivityMinutes}
                        onChange={(e) =>
                          updateDay(day.dayOfWeek, (d) => ({
                            ...d,
                            maxActivityMinutes: e.target.value,
                          }))
                        }
                        className="h-8 w-20 rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#082D1C] focus:border-[#14532D] focus:outline-none"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => addWindow(day.dayOfWeek)}
                      className="rounded-full border border-[#CFE3D6] bg-white px-3 py-1 text-xs font-semibold text-[#14532D] transition-colors hover:bg-[#E9F3EC] cursor-pointer"
                    >
                      + Add time
                    </button>
                  </div>
                </div>

                {day.windows.length === 0 ? (
                  <p className="mt-2.5 rounded-xl border border-dashed border-[#CFE3D6] bg-white/80 px-3 py-2 text-xs text-[#567565]">
                    Unavailable on {label.full}.
                  </p>
                ) : (
                  <div className="mt-2.5 space-y-2">
                    {day.windows.map((w, idx) => (
                      <div
                        key={`${day.dayOfWeek}-${idx}`}
                        className="flex flex-wrap items-center gap-2 rounded-xl border border-[#DCECE1] bg-white px-3 py-2"
                      >
                        <input
                          type="time"
                          aria-label={`${label.full} window ${idx + 1} start`}
                          value={w.start}
                          onChange={(e) =>
                            updateWindow(day.dayOfWeek, idx, {
                              start: e.target.value,
                            })
                          }
                          className="h-8 rounded-lg border border-[#CFE3D6] bg-[#F6FBF7] px-2 text-xs text-[#082D1C]"
                        />
                        <span className="text-xs text-[#567565]">to</span>
                        <input
                          type="time"
                          aria-label={`${label.full} window ${idx + 1} end`}
                          value={w.end}
                          disabled={w.endOfDay}
                          onChange={(e) =>
                            updateWindow(day.dayOfWeek, idx, {
                              end: e.target.value,
                            })
                          }
                          className="h-8 rounded-lg border border-[#CFE3D6] bg-[#F6FBF7] px-2 text-xs text-[#082D1C] disabled:opacity-60"
                        />
                        <label className="inline-flex items-center gap-1 text-[11px] text-[#567565]">
                          <input
                            type="checkbox"
                            checked={w.endOfDay}
                            onChange={(e) =>
                              updateWindow(day.dayOfWeek, idx, {
                                endOfDay: e.target.checked,
                              })
                            }
                            className="accent-[#14532D]"
                          />
                          24:00
                        </label>
                        <button
                          type="button"
                          onClick={() => removeWindow(day.dayOfWeek, idx)}
                          className="ml-auto rounded-lg px-2 py-1 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-50 cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {dayErrs.length > 0 && (
                  <ul className="mt-2 space-y-0.5 text-[11px] text-rose-700">
                    {dayErrs.map((err, i) => (
                      <li key={i}>{err.message}</li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Protected Breaks */}
      <section className="rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-[#082D1C]">
              <ClockIcon className="h-4 w-4 text-[#14532D]" />
              Protected breaks
            </h2>
            <p className="mt-0.5 text-xs text-[#567565]">
              Daily meals, rest, or family time that TrueWeek keeps clear.
            </p>
          </div>
          <button
            type="button"
            onClick={addBreak}
            className="rounded-full border border-[#CFE3D6] bg-[#F6FBF7] px-3.5 py-1.5 text-xs font-semibold text-[#14532D] transition-colors hover:bg-[#E9F3EC] cursor-pointer"
          >
            + Add break
          </button>
        </div>

        {breaks.length === 0 ? (
          <p className="mt-4 rounded-2xl border border-dashed border-[#CFE3D6] bg-[#F6FBF7] px-4 py-4 text-xs text-[#567565]">
            No protected breaks added yet.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {breaks.map((brk, idx) => {
              const brkErrs = errors.filter((e) =>
                e.field.startsWith(`availability.protectedBreaks[${idx}]`)
              );
              return (
                <div
                  key={brk.id}
                  className="rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-4"
                >
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <label className="block text-[11px] font-semibold text-[#3F5E4E]">
                        Break name
                      </label>
                      <input
                        type="text"
                        value={brk.label}
                        placeholder="e.g. Dinner & unwind"
                        onChange={(e) =>
                          updateBreak(brk.id, { label: e.target.value })
                        }
                        className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C] focus:border-[#14532D] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-[#3F5E4E]">
                        Repeats
                      </label>
                      <select
                        value={brk.pattern}
                        onChange={(e) =>
                          updateBreak(brk.id, {
                            pattern: e.target.value as "once" | "weekly",
                          })
                        }
                        className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#082D1C] focus:border-[#14532D] focus:outline-none"
                      >
                        <option value="weekly">Every week</option>
                        <option value="once">Just once</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-[#3F5E4E]">
                        {brk.pattern === "once" ? "Date" : "Start date"}
                      </label>
                      <input
                        type="date"
                        value={brk.startDate}
                        onChange={(e) =>
                          updateBreak(brk.id, { startDate: e.target.value })
                        }
                        className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#082D1C] focus:border-[#14532D] focus:outline-none"
                      />
                    </div>

                    <div className="flex items-end gap-2">
                      <div className="flex-1">
                        <label className="block text-[11px] font-semibold text-[#3F5E4E]">
                          Time
                        </label>
                        <div className="mt-1 flex items-center gap-1">
                          <input
                            type="time"
                            value={brk.start}
                            onChange={(e) =>
                              updateBreak(brk.id, { start: e.target.value })
                            }
                            className="h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-1.5 text-xs text-[#082D1C]"
                          />
                          <span className="text-[10px] text-[#567565]">–</span>
                          <input
                            type="time"
                            value={brk.end}
                            disabled={brk.endOfDay}
                            onChange={(e) =>
                              updateBreak(brk.id, { end: e.target.value })
                            }
                            className="h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-1.5 text-xs text-[#082D1C] disabled:opacity-60"
                          />
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeBreak(brk.id)}
                        className="h-9 shrink-0 rounded-lg px-2 text-xs font-medium text-rose-700 hover:bg-rose-50 cursor-pointer"
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-1 text-[11px] text-[#567565]">
                      <input
                        type="checkbox"
                        checked={brk.endOfDay}
                        onChange={(e) =>
                          updateBreak(brk.id, { endOfDay: e.target.checked })
                        }
                        className="accent-[#14532D]"
                      />
                      Ends at 24:00
                    </label>

                    {brk.pattern === "weekly" && (
                      <>
                        <div className="flex flex-wrap items-center gap-1">
                          {DAY_LABELS.map(({ day, short }) => {
                            const active = brk.daysOfWeek.includes(day);
                            return (
                              <button
                                key={day}
                                type="button"
                                onClick={() => toggleBreakDay(brk.id, day)}
                                className={`rounded-md px-2 py-1 text-[10px] font-semibold transition-colors cursor-pointer ${
                                  active
                                    ? "bg-[#14532D] text-white"
                                    : "border border-[#CFE3D6] bg-white text-[#3F5E4E] hover:bg-[#E9F3EC]"
                                }`}
                              >
                                {short}
                              </button>
                            );
                          })}
                        </div>
                        <label className="flex items-center gap-1.5 text-[11px] text-[#567565]">
                          <span>End date (opt)</span>
                          <input
                            type="date"
                            value={brk.endDate}
                            onChange={(e) =>
                              updateBreak(brk.id, { endDate: e.target.value })
                            }
                            className="h-7 rounded-md border border-[#CFE3D6] bg-white px-1.5 text-[11px] text-[#082D1C]"
                          />
                        </label>
                      </>
                    )}

                    <label className="flex items-center gap-1.5 text-[11px] text-[#567565]">
                      <span>Skip dates (opt)</span>
                      <input
                        type="text"
                        value={brk.excludedDates}
                        placeholder="YYYY-MM-DD, ..."
                        onChange={(e) =>
                          updateBreak(brk.id, { excludedDates: e.target.value })
                        }
                        className="h-7 w-40 rounded-md border border-[#CFE3D6] bg-white px-2 text-[11px] text-[#082D1C]"
                      />
                    </label>
                  </div>

                  {brkErrs.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-[11px] text-rose-700">
                      {brkErrs.map((err, i) => (
                        <li key={i}>{err.message}</li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Sticky Save Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#CFE3D6] bg-white px-5 py-4 shadow-[0_6px_24px_-18px_rgba(8,45,28,0.18)]">
        <p className="text-xs text-[#567565]">
          Save when you finish, then regenerate your plan to apply the new hours.
        </p>
        <button
          type="submit"
          className="inline-flex h-10 items-center justify-center rounded-full bg-[#14532D] px-6 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#0B3622] cursor-pointer"
        >
          Save Availability
        </button>
      </div>
    </form>
  );
}
