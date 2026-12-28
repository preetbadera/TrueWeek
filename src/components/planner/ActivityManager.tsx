"use client";

import { useState } from "react";
import { CATEGORY_META, formatDuration, minutesToTimeLabel, timeInputToMinutes } from "@/lib/planner/format";
import type {
  Activity,
  ActivityCategory,
  ActivityProgress,
  ActivityTarget,
  DayOfWeek,
  IsoDate,
  PriorProgressTotals,
  TargetMode,
  TargetPeriod,
  TargetUnit,
  TimeOfDayPreference,
  ValidationIssue,
} from "@/lib/scheduler/types";
import {
  validateActivity,
  validateActivityProgress,
  validatePriorProgressTotals,
} from "@/lib/scheduler/validate";

const DAY_LABELS: { day: DayOfWeek; short: string }[] = [
  { day: 0, short: "Mon" },
  { day: 1, short: "Tue" },
  { day: 2, short: "Wed" },
  { day: 3, short: "Thu" },
  { day: 4, short: "Fri" },
  { day: 5, short: "Sat" },
  { day: 6, short: "Sun" },
];

const ACTIVITY_CATEGORIES: ActivityCategory[] = [
  "coursework",
  "assignment",
  "project",
  "internship",
  "club",
  "sport",
  "hobby",
  "personal",
  "other",
];

const TARGET_MODE_COPY: Record<TargetMode, { label: string; help: string }> = {
  fixed: {
    label: "Fixed",
    help: "Keep the full target. If time runs out, TrueWeek shows a shortfall.",
  },
  minimum: {
    label: "Minimum",
    help: "Protect your minimum floor first; extra effort up to the full target fills remaining time.",
  },
  flexible: {
    label: "Flexible",
    help: "Can be trimmed, shifted, or deferred first when your week gets tight.",
  },
};

const TARGET_PERIOD_LABEL: Record<TargetPeriod, string> = {
  daily: "Daily",
  weekly: "Weekly",
  total: "Total (before deadline)",
};

const STATUS_META: Record<
  Activity["status"],
  { label: string; badgeClass: string }
> = {
  active: {
    label: "Active",
    badgeClass: "border-emerald-200 bg-emerald-50 text-[#14532D]",
  },
  paused: {
    label: "Paused",
    badgeClass: "border-amber-200 bg-amber-50 text-amber-900",
  },
  completed: {
    label: "Completed",
    badgeClass: "border-slate-200 bg-slate-100 text-slate-700",
  },
  archived: {
    label: "Archived",
    badgeClass: "border-stone-200 bg-stone-100 text-stone-600",
  },
};

interface ActivityDraft {
  editingId: string | null;
  createdAt: string;
  title: string;
  category: ActivityCategory;
  description: string;
  priority: 1 | 2 | 3 | 4 | 5;
  isDeadlineBased: boolean;
  startDate: string;
  dueDate: string;
  dueTime: string;
  dueEndOfDay: boolean;
  targetMode: TargetMode;
  targetUnit: TargetUnit;
  targetPeriod: TargetPeriod;
  targetValue: string;
  minimumValue: string;
  estimatedMinutesPerUnit: string;
  useCustomActiveDays: boolean;
  activeDays: DayOfWeek[];
  minSessionMinutes: string;
  maxSessionMinutes: string;
  canSplit: boolean;
  preferredTimeOfDay: TimeOfDayPreference;
  avoidRestDays: boolean;
  status: Activity["status"];
}

function createId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function makeEmptyDraft(weekStartDate: IsoDate): ActivityDraft {
  return {
    editingId: null,
    createdAt: "",
    title: "",
    category: "coursework",
    description: "",
    priority: 2,
    isDeadlineBased: false,
    startDate: weekStartDate,
    dueDate: "",
    dueTime: "18:00",
    dueEndOfDay: false,
    targetMode: "flexible",
    targetUnit: "minutes",
    targetPeriod: "weekly",
    targetValue: "180",
    minimumValue: "60",
    estimatedMinutesPerUnit: "45",
    useCustomActiveDays: false,
    activeDays: [0, 1, 2, 3, 4],
    minSessionMinutes: "30",
    maxSessionMinutes: "90",
    canSplit: true,
    preferredTimeOfDay: "any",
    avoidRestDays: false,
    status: "active",
  };
}

function draftFromActivity(activity: Activity): ActivityDraft {
  const t = activity.target;
  const hasCustomDays = t.activeDays !== undefined && t.activeDays.length > 0;
  return {
    editingId: activity.id,
    createdAt: activity.createdAt,
    title: activity.title,
    category: activity.category,
    description: activity.description ?? "",
    priority: activity.priority,
    isDeadlineBased: activity.isDeadlineBased,
    startDate: activity.startDate,
    dueDate: activity.dueDate ?? "",
    dueTime:
      activity.dueMinute !== undefined
        ? activity.dueMinute === 1440
          ? "23:59"
          : minutesToTimeLabel(activity.dueMinute, "24h")
        : "",
    dueEndOfDay: activity.dueMinute === 1440,
    targetMode: t.mode,
    targetUnit: t.unit,
    targetPeriod: t.period,
    targetValue: String(t.targetValue),
    minimumValue: t.mode === "minimum" ? String(t.minimumValue) : "",
    estimatedMinutesPerUnit:
      t.unit === "count" ? String(t.estimatedMinutesPerUnit) : "45",
    useCustomActiveDays: t.period === "daily" && hasCustomDays,
    activeDays: hasCustomDays ? [...(t.activeDays ?? [])] : [0, 1, 2, 3, 4, 5, 6],
    minSessionMinutes: String(activity.preferences.minSessionMinutes),
    maxSessionMinutes: String(activity.preferences.maxSessionMinutes),
    canSplit: activity.preferences.canSplit,
    preferredTimeOfDay: activity.preferences.preferredTimeOfDay,
    avoidRestDays: activity.preferences.avoidRestDays,
    status: activity.status,
  };
}

function parseFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function getLocalTodayIso(): IsoDate {
  const now = new Date();
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(
    now.getMonth() + 1
  ).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function describeTarget(target: ActivityTarget): string {
  const periodText =
    target.period === "daily"
      ? target.activeDays && target.activeDays.length > 0 && target.activeDays.length < 7
        ? `daily (${target.activeDays.map((d) => DAY_LABELS[d].short).join(", ")})`
        : "daily"
      : target.period === "weekly"
      ? "weekly"
      : "total";

  if (target.unit === "minutes") {
    const full = formatDuration(target.targetValue);
    if (target.mode === "minimum") {
      return `${formatDuration(target.minimumValue)} min · ${full} full (${periodText})`;
    }
    return `${full} (${periodText})`;
  }

  const estTotal = formatDuration(
    Math.ceil(target.targetValue * target.estimatedMinutesPerUnit)
  );
  if (target.mode === "minimum") {
    return `${target.minimumValue} min · ${target.targetValue} full units × ${target.estimatedMinutesPerUnit}m (~${estTotal}, ${periodText})`;
  }
  return `${target.targetValue} units × ${target.estimatedMinutesPerUnit}m (~${estTotal}, ${periodText})`;
}

interface ActivityManagerProps {
  activities: Activity[];
  progress: ActivityProgress[];
  priorProgressTotals: PriorProgressTotals[];
  weekStartDate: IsoDate;
  onChange: (
    nextActivities: Activity[],
    nextProgress: ActivityProgress[],
    nextPriorTotals: PriorProgressTotals[]
  ) => void;
}

export default function ActivityManager({
  activities,
  progress,
  priorProgressTotals,
  weekStartDate,
  onChange,
}: ActivityManagerProps) {
  const [draft, setDraft] = useState<ActivityDraft>(() =>
    makeEmptyDraft(weekStartDate)
  );
  const [formErrors, setFormErrors] = useState<ValidationIssue[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showMoreOptions, setShowMoreOptions] = useState(false);

  const todayIso = getLocalTodayIso();

  function getProgressSummaryFor(activityId: string) {
    const weekRecords = progress.filter((p) => p.activityId === activityId);
    const prior = priorProgressTotals.find((p) => p.activityId === activityId);
    const weekMinutes = weekRecords.reduce((acc, r) => acc + r.completedMinutes, 0);
    const weekUnits = weekRecords.reduce((acc, r) => acc + r.completedUnits, 0);
    const priorMinutes = prior?.priorCompletedMinutes ?? 0;
    const priorUnits = prior?.priorCompletedUnits ?? 0;
    return {
      hasAny:
        weekRecords.length > 0 ||
        prior !== undefined &&
          (priorMinutes > 0 || priorUnits > 0),
      weekMinutes,
      weekUnits,
      priorMinutes,
      priorUnits,
      totalMinutes: weekMinutes + priorMinutes,
      totalUnits: weekUnits + priorUnits,
    };
  }

  function updateDraft(patch: Partial<ActivityDraft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
    setFeedback(null);
  }

  function toggleActiveDay(day: DayOfWeek) {
    setDraft((prev) => {
      const exists = prev.activeDays.includes(day);
      const activeDays = exists
        ? prev.activeDays.filter((d) => d !== day)
        : [...prev.activeDays, day].sort((a, b) => a - b);
      return { ...prev, activeDays };
    });
    setFeedback(null);
  }

  function startEdit(activity: Activity) {
    setDraft(draftFromActivity(activity));
    setShowMoreOptions(
      Boolean(
        activity.description ||
          activity.status !== "active" ||
          activity.preferences.preferredTimeOfDay !== "any" ||
          activity.preferences.avoidRestDays ||
          !activity.preferences.canSplit
      )
    );
    setFormErrors([]);
    setFeedback(null);
    setConfirmDeleteId(null);
  }

  function resetForm() {
    setDraft(makeEmptyDraft(weekStartDate));
    setFormErrors([]);
  }

  function executeDelete(activity: Activity) {
    const nextActivities = activities.filter((a) => a.id !== activity.id);
    // Data model §5 rule 9: progress & prior totals cannot reference unknown activityId
    const nextProgress = progress.filter((p) => p.activityId !== activity.id);
    const nextPriorTotals = priorProgressTotals.filter(
      (p) => p.activityId !== activity.id
    );
    onChange(nextActivities, nextProgress, nextPriorTotals);
    setConfirmDeleteId(null);
    if (draft.editingId === activity.id) {
      resetForm();
    }
    setFeedback(
      `Deleted "${activity.title}" and its associated progress records. Generate a fresh plan to update your schedule.`
    );
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const localErrors: ValidationIssue[] = [];
    const now = new Date().toISOString();

    const parsedTargetValue = parseFiniteNumber(draft.targetValue);
    const parsedMinValue =
      draft.targetMode === "minimum" ? parseFiniteNumber(draft.minimumValue) : undefined;
    const parsedEstMinutes =
      draft.targetUnit === "count"
        ? parseFiniteNumber(draft.estimatedMinutesPerUnit)
        : undefined;
    const parsedMinSession = parseFiniteNumber(draft.minSessionMinutes);
    const parsedMaxSession = parseFiniteNumber(draft.maxSessionMinutes);

    let dueMinute: number | undefined;
    if (draft.dueEndOfDay) {
      dueMinute = 1440;
    } else if (draft.dueTime.trim() !== "") {
      const parsed = timeInputToMinutes(draft.dueTime);
      if (parsed === null) {
        localErrors.push({
          severity: "error",
          code: "INVALID_DUE_MINUTE",
          field: "activity.dueMinute",
          message: "Enter a valid due time (HH:MM) or leave blank.",
        });
      } else {
        dueMinute = parsed;
      }
    }

    if (parsedTargetValue === null) {
      localErrors.push({
        severity: "error",
        code: "INVALID_TARGET_VALUE",
        field: "activity.target.targetValue",
        message: "Target value is required and must be a number.",
      });
    }
    if (draft.targetMode === "minimum" && parsedMinValue === null) {
      localErrors.push({
        severity: "error",
        code: "INVALID_MINIMUM_VALUE",
        field: "activity.target.minimumValue",
        message: 'Minimum mode requires a numeric minimum value (> 0).',
      });
    }
    if (draft.targetUnit === "count" && parsedEstMinutes === null) {
      localErrors.push({
        severity: "error",
        code: "INVALID_MINUTES_PER_UNIT",
        field: "activity.target.estimatedMinutesPerUnit",
        message: "Count targets require estimated minutes per unit (integer >= 5).",
      });
    }
    if (parsedMinSession === null || parsedMaxSession === null) {
      localErrors.push({
        severity: "error",
        code: "INVALID_SESSION_RANGE",
        field: "activity.preferences",
        message: "Enter valid integer min and max session durations.",
      });
    }

    if (localErrors.length > 0) {
      setFormErrors(localErrors);
      return;
    }

    const activeDays =
      draft.targetPeriod === "daily" && draft.useCustomActiveDays
        ? [...draft.activeDays]
        : undefined;

    let target: ActivityTarget;
    if (draft.targetUnit === "minutes") {
      target =
        draft.targetMode === "minimum"
          ? {
              mode: "minimum",
              unit: "minutes",
              period: draft.targetPeriod,
              targetValue: parsedTargetValue!,
              minimumValue: parsedMinValue!,
              ...(activeDays !== undefined ? { activeDays } : {}),
            }
          : {
              mode: draft.targetMode,
              unit: "minutes",
              period: draft.targetPeriod,
              targetValue: parsedTargetValue!,
              ...(activeDays !== undefined ? { activeDays } : {}),
            };
    } else {
      target =
        draft.targetMode === "minimum"
          ? {
              mode: "minimum",
              unit: "count",
              period: draft.targetPeriod,
              targetValue: parsedTargetValue!,
              minimumValue: parsedMinValue!,
              estimatedMinutesPerUnit: parsedEstMinutes!,
              ...(activeDays !== undefined ? { activeDays } : {}),
            }
          : {
              mode: draft.targetMode,
              unit: "count",
              period: draft.targetPeriod,
              targetValue: parsedTargetValue!,
              estimatedMinutesPerUnit: parsedEstMinutes!,
              ...(activeDays !== undefined ? { activeDays } : {}),
            };
    }

    const activityId = draft.editingId ?? createId("act");
    const candidate: Activity = {
      id: activityId,
      title: draft.title.trim(),
      category: draft.category,
      ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
      priority: draft.priority,
      isDeadlineBased: draft.isDeadlineBased,
      startDate: draft.startDate.trim(),
      ...(draft.dueDate.trim() ? { dueDate: draft.dueDate.trim() } : {}),
      ...(draft.dueDate.trim() && dueMinute !== undefined ? { dueMinute } : {}),
      target,
      preferences: {
        minSessionMinutes: parsedMinSession!,
        maxSessionMinutes: parsedMaxSession!,
        canSplit: draft.canSplit,
        preferredTimeOfDay: draft.preferredTimeOfDay,
        avoidRestDays: draft.avoidRestDays,
      },
      status: draft.status,
      createdAt: draft.createdAt || now,
      updatedAt: now,
    };

    const validation = validateActivity(candidate);
    const errors = [...validation.errors];

    // Check existing progress / prior progress compatibility (never silently erase progress!)
    const activityMap = new Map<string, Activity>([[candidate.id, candidate]]);
    for (const prog of progress) {
      if (prog.activityId === candidate.id) {
        errors.push(...validateActivityProgress(prog, activityMap).errors);
      }
    }
    for (const prior of priorProgressTotals) {
      if (prior.activityId === candidate.id) {
        errors.push(...validatePriorProgressTotals(prior, activityMap).errors);
      }
    }

    if (!draft.editingId && activities.some((a) => a.id === candidate.id)) {
      errors.push({
        severity: "error",
        code: "DUPLICATE_ID",
        field: "activity.id",
        message: `Duplicate Activity id "${candidate.id}".`,
      });
    }

    if (errors.length > 0) {
      setFormErrors(errors);
      return;
    }

    const nextActivities = draft.editingId
      ? activities.map((a) => (a.id === candidate.id ? candidate : a))
      : [...activities, candidate];

    // Preserve ALL existing progress & priorProgressTotals untouched on add/edit
    setFormErrors([]);
    onChange(nextActivities, progress, priorProgressTotals);
    setFeedback(
      draft.editingId
        ? `Updated "${candidate.title}" (existing progress preserved). Generate a fresh plan to update your schedule.`
        : `Added "${candidate.title}". Generate a fresh plan when ready.`
    );
    resetForm();
  }

  const editingProgress = draft.editingId
    ? getProgressSummaryFor(draft.editingId)
    : null;

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-12">
      {/* Add / Edit Activity Form */}
      <form
        onSubmit={handleSubmit}
        noValidate
        className="min-w-0 rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] sm:p-6 lg:col-span-5"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[#082D1C]">
            {draft.editingId ? "Edit activity" : "Add an activity or goal"}
          </h2>
          {draft.editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="rounded-lg px-2.5 py-1 text-xs font-semibold text-[#567565] hover:bg-[#E9F3EC] cursor-pointer"
            >
              Cancel edit
            </button>
          )}
        </div>
        <p className="mt-1 text-xs leading-5 text-[#567565]">
          Coursework, essays, projects, internships, clubs, sports, or personal
          routines.
        </p>

        {editingProgress?.hasAny && (
          <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50/75 px-3 py-2 text-[11px] leading-relaxed text-[#14532D]">
            <span className="font-semibold">Progress preserved:</span>{" "}
            {formatDuration(editingProgress.totalMinutes)} completed
            {editingProgress.totalUnits > 0
              ? ` (${editingProgress.totalUnits} units)`
              : ""}{" "}
            — editing this activity will not erase your recorded work.
          </div>
        )}

        {formErrors.length > 0 && (
          <div
            role="alert"
            className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-950"
          >
            <p className="font-semibold">Could not save activity</p>
            <ul className="mt-1.5 list-disc space-y-1 pl-4 leading-relaxed">
              {formErrors.map((err, idx) => (
                <li key={`${err.code}-${err.field}-${idx}`}>{err.message}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-4 space-y-4">
          {/* Basic info */}
          <div>
            <label
              htmlFor="act-title"
              className="block text-xs font-semibold text-[#082D1C]"
            >
              Title
            </label>
            <input
              id="act-title"
              type="text"
              value={draft.title}
              onChange={(e) => updateDraft({ title: e.target.value })}
              placeholder="e.g. Literature Essay, Choir Rehearsal, Internship Prep"
              className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C] focus:border-[#14532D] focus:bg-white focus:outline-none"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="act-category"
                className="block text-xs font-semibold text-[#082D1C]"
              >
                Category
              </label>
              <select
                id="act-category"
                value={draft.category}
                onChange={(e) =>
                  updateDraft({ category: e.target.value as ActivityCategory })
                }
                className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C] focus:border-[#14532D] focus:bg-white focus:outline-none"
              >
                {ACTIVITY_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_META[cat].label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="act-priority"
                className="block text-xs font-semibold text-[#082D1C]"
              >
                Priority (1 = highest)
              </label>
              <select
                id="act-priority"
                value={draft.priority}
                onChange={(e) =>
                  updateDraft({
                    priority: Number(e.target.value) as 1 | 2 | 3 | 4 | 5,
                  })
                }
                className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C] focus:border-[#14532D] focus:bg-white focus:outline-none"
              >
                <option value={1}>1 — Critical</option>
                <option value={2}>2 — High</option>
                <option value={3}>3 — Normal</option>
                <option value={4}>4 — Low</option>
                <option value={5}>5 — Someday</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="act-status"
                className="block text-xs font-semibold text-[#082D1C]"
              >
                Status
              </label>
              <select
                id="act-status"
                value={draft.status}
                onChange={(e) =>
                  updateDraft({ status: e.target.value as Activity["status"] })
                }
                className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C]"
              >
                <option value="active">Active (scheduled)</option>
                <option value="paused">Paused</option>
                <option value="completed">Completed</option>
                <option value="archived">Archived</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="act-start-date"
                className="block text-xs font-semibold text-[#082D1C]"
              >
                Start date
              </label>
              <input
                id="act-start-date"
                type="date"
                value={draft.startDate}
                onChange={(e) => updateDraft({ startDate: e.target.value })}
                className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C]"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="act-desc"
              className="block text-xs font-semibold text-[#082D1C]"
            >
              Notes (optional)
            </label>
            <input
              id="act-desc"
              type="text"
              value={draft.description}
              onChange={(e) => updateDraft({ description: e.target.value })}
              placeholder="Short note about what you want to finish"
              className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C]"
            />
          </div>

          {/* Deadline section */}
          <div className="space-y-3 rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-3.5">
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#082D1C]">
              <input
                type="checkbox"
                checked={draft.isDeadlineBased}
                onChange={(e) =>
                  updateDraft({ isDeadlineBased: e.target.checked })
                }
                className="accent-[#14532D]"
              />
              Has a firm deadline
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="act-due-date"
                  className="block text-[11px] font-semibold text-[#3F5E4E]"
                >
                  Due date {draft.isDeadlineBased ? "(required)" : "(optional)"}
                </label>
                <input
                  id="act-due-date"
                  type="date"
                  value={draft.dueDate}
                  onChange={(e) => updateDraft({ dueDate: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#082D1C]"
                />
              </div>
              <div>
                <label
                  htmlFor="act-due-time"
                  className="block text-[11px] font-semibold text-[#3F5E4E]"
                >
                  Due time (optional)
                </label>
                <input
                  id="act-due-time"
                  type="time"
                  value={draft.dueTime}
                  disabled={draft.dueEndOfDay}
                  onChange={(e) => updateDraft({ dueTime: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#082D1C] disabled:opacity-60"
                />
                <label className="mt-1 inline-flex items-center gap-1 text-[10px] text-[#567565]">
                  <input
                    type="checkbox"
                    checked={draft.dueEndOfDay}
                    onChange={(e) => updateDraft({ dueEndOfDay: e.target.checked })}
                    className="accent-[#14532D]"
                  />
                  End of day (24:00)
                </label>
              </div>
            </div>
          </div>

          {/* Target Configuration */}
          <div className="space-y-3 rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-3.5">
            <p className="text-xs font-semibold text-[#082D1C]">
              Goal &amp; target
            </p>

            <div className="grid gap-2 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="act-target-mode"
                  className="block text-[11px] font-semibold text-[#3F5E4E]"
                >
                  Flexibility
                </label>
                <select
                  id="act-target-mode"
                  value={draft.targetMode}
                  onChange={(e) =>
                    updateDraft({ targetMode: e.target.value as TargetMode })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#082D1C]"
                >
                  <option value="fixed">Fixed</option>
                  <option value="minimum">Minimum</option>
                  <option value="flexible">Flexible</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="act-target-unit"
                  className="block text-[11px] font-semibold text-[#3F5E4E]"
                >
                  Measure by
                </label>
                <select
                  id="act-target-unit"
                  value={draft.targetUnit}
                  onChange={(e) => {
                    const unit = e.target.value as TargetUnit;
                    updateDraft({
                      targetUnit: unit,
                      targetValue: unit === "count" ? "4" : "180",
                      minimumValue: unit === "count" ? "2" : "60",
                    });
                  }}
                  className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#082D1C]"
                >
                  <option value="minutes">Minutes</option>
                  <option value="count">Output count</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="act-target-period"
                  className="block text-[11px] font-semibold text-[#3F5E4E]"
                >
                  Repeats
                </label>
                <select
                  id="act-target-period"
                  value={draft.targetPeriod}
                  onChange={(e) =>
                    updateDraft({
                      targetPeriod: e.target.value as TargetPeriod,
                    })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#082D1C]"
                >
                  <option value="weekly">Weekly</option>
                  <option value="daily">Daily</option>
                  <option value="total">Total</option>
                </select>
              </div>
            </div>

            <p className="rounded-lg border border-[#CFE3D6] bg-white px-2.5 py-2 text-[11px] leading-relaxed text-[#3F5E4E]">
              <span className="font-semibold text-[#082D1C]">
                {TARGET_MODE_COPY[draft.targetMode].label}:
              </span>{" "}
              {TARGET_MODE_COPY[draft.targetMode].help}
            </p>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="act-target-value"
                  className="block text-[11px] font-semibold text-[#3F5E4E]"
                >
                  {draft.targetMode === "minimum"
                    ? draft.targetUnit === "minutes"
                      ? "Full target (min)"
                      : "Full target (units)"
                    : draft.targetUnit === "minutes"
                    ? "Target (min)"
                    : "Target (units)"}
                </label>
                <input
                  id="act-target-value"
                  type="number"
                  min={0}
                  step={draft.targetUnit === "minutes" ? 1 : "any"}
                  value={draft.targetValue}
                  onChange={(e) => updateDraft({ targetValue: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C]"
                />
              </div>

              {draft.targetMode === "minimum" && (
                <div>
                  <label
                    htmlFor="act-min-value"
                    className="block text-[11px] font-semibold text-[#3F5E4E]"
                  >
                    Minimum floor ({draft.targetUnit === "minutes" ? "min" : "units"})
                  </label>
                  <input
                    id="act-min-value"
                    type="number"
                    min={0}
                    step={draft.targetUnit === "minutes" ? 1 : "any"}
                    value={draft.minimumValue}
                    onChange={(e) => updateDraft({ minimumValue: e.target.value })}
                    className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C]"
                  />
                </div>
              )}

              {draft.targetUnit === "count" && (
                <div>
                  <label
                    htmlFor="act-min-per-unit"
                    className="block text-[11px] font-semibold text-[#3F5E4E]"
                  >
                    Est. minutes per unit (&gt;= 5)
                  </label>
                  <input
                    id="act-min-per-unit"
                    type="number"
                    min={5}
                    step={1}
                    value={draft.estimatedMinutesPerUnit}
                    onChange={(e) =>
                      updateDraft({ estimatedMinutesPerUnit: e.target.value })
                    }
                    className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C]"
                  />
                </div>
              )}
            </div>

            {draft.targetPeriod === "daily" && (
              <div className="space-y-2 border-t border-[#DCECE1] pt-2.5">
                <label className="inline-flex items-center gap-2 text-[11px] font-medium text-[#3F5E4E]">
                  <input
                    type="checkbox"
                    checked={draft.useCustomActiveDays}
                    onChange={(e) =>
                      updateDraft({ useCustomActiveDays: e.target.checked })
                    }
                    className="accent-[#14532D]"
                  />
                  Only repeat on specific days (default: all 7 days)
                </label>
                {draft.useCustomActiveDays && (
                  <div className="flex flex-wrap gap-1.5">
                    {DAY_LABELS.map(({ day, short }) => {
                      const active = draft.activeDays.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          onClick={() => toggleActiveDay(day)}
                          className={`rounded-lg px-2.5 py-1 text-[10px] font-semibold transition-colors cursor-pointer ${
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
                )}
              </div>
            )}
          </div>

          {/* Progressive disclosure for fine-grained scheduling options */}
          <button
            type="button"
            onClick={() => setShowMoreOptions((prev) => !prev)}
            className="flex w-full items-center justify-between rounded-xl border border-[#DCECE1] bg-[#F6FBF7] px-3.5 py-2 text-xs font-semibold text-[#14532D] transition-colors hover:bg-[#E9F3EC] cursor-pointer"
          >
            <span>More scheduling options</span>
            <span className="text-[11px] font-medium text-[#567565]">
              {showMoreOptions
                ? "Hide"
                : `${draft.minSessionMinutes}–${draft.maxSessionMinutes}m blocks · ${draft.preferredTimeOfDay}`}
            </span>
          </button>

          {/* Scheduling Preferences */}
          {(showMoreOptions || formErrors.length > 0) && (
          <div className="space-y-3 rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-3.5">
            <p className="text-xs font-semibold text-[#082D1C]">
              Session preferences
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="act-min-sess"
                  className="block text-[11px] font-semibold text-[#44403C]"
                >
                  Min session (min &gt;= 15)
                </label>
                <input
                  id="act-min-sess"
                  type="number"
                  min={15}
                  max={240}
                  step={1}
                  value={draft.minSessionMinutes}
                  onChange={(e) =>
                    updateDraft({ minSessionMinutes: e.target.value })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#18181B]"
                />
              </div>
              <div>
                <label
                  htmlFor="act-max-sess"
                  className="block text-[11px] font-semibold text-[#44403C]"
                >
                  Max session (min &lt;= 240)
                </label>
                <input
                  id="act-max-sess"
                  type="number"
                  min={15}
                  max={240}
                  step={1}
                  value={draft.maxSessionMinutes}
                  onChange={(e) =>
                    updateDraft({ maxSessionMinutes: e.target.value })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#18181B]"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="act-pref-tod"
                className="block text-[11px] font-semibold text-[#44403C]"
              >
                Preferred time of day (soft preference)
              </label>
              <select
                id="act-pref-tod"
                value={draft.preferredTimeOfDay}
                onChange={(e) =>
                  updateDraft({
                    preferredTimeOfDay: e.target.value as TimeOfDayPreference,
                  })
                }
                className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#18181B]"
              >
                <option value="any">Any open time</option>
                <option value="morning">Morning</option>
                <option value="afternoon">Afternoon</option>
                <option value="evening">Evening</option>
              </select>
            </div>

            <div className="flex flex-col gap-2 text-xs text-[#292524]">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.canSplit}
                  onChange={(e) => updateDraft({ canSplit: e.target.checked })}
                  className="accent-[#14532D]"
                />
                Allow splitting across multiple sessions
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.avoidRestDays}
                  onChange={(e) =>
                    updateDraft({ avoidRestDays: e.target.checked })
                  }
                  className="accent-[#14532D]"
                />
                Avoid preferred rest days unless required
              </label>
            </div>
          </div>
          )}

          <button
            type="submit"
            className="inline-flex h-10 w-full items-center justify-center rounded-full bg-[#14532D] px-5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#0B3622] cursor-pointer"
          >
            {draft.editingId ? "Save Changes" : "Add Activity"}
          </button>
        </div>
      </form>

      {/* Activities List */}
      <section className="min-w-0 space-y-4 lg:col-span-7">
        {feedback && (
          <div
            role="status"
            className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-[#14532D]"
          >
            {feedback}
          </div>
        )}

        <div className="rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] sm:p-6">
          <div>
            <h2 className="text-base font-semibold text-[#082D1C]">
              Your activities &amp; goals ({activities.length})
            </h2>
            <p className="mt-0.5 text-xs text-[#567565]">
              <strong className="font-semibold text-[#082D1C]">Fixed</strong> stays protected,{" "}
              <strong className="font-semibold text-[#082D1C]">Minimum</strong> guards your floor, and{" "}
              <strong className="font-semibold text-[#082D1C]">Flexible</strong> adjusts first.
            </p>
          </div>

          {activities.length === 0 ? (
            <p className="mt-4 rounded-2xl border border-dashed border-[#CFE3D6] bg-[#F6FBF7] px-4 py-6 text-center text-xs text-[#567565]">
              No activities yet. Add your first goal, assignment, or routine on
              the left.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {activities.map((activity) => {
                const cat = CATEGORY_META[activity.category];
                const statusMeta = STATUS_META[activity.status];
                const prog = getProgressSummaryFor(activity.id);
                const isOverdue =
                  activity.status === "active" &&
                  activity.dueDate !== undefined &&
                  activity.dueDate < todayIso;

                return (
                  <li
                    key={activity.id}
                    className={`rounded-2xl border p-4 ${
                      activity.status === "active"
                        ? "border-[#DCECE1] bg-[#F6FBF7]"
                        : "border-dashed border-stone-300 bg-stone-50/70"
                    }`}
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#18181B]">
                            <span
                              className={`h-2.5 w-2.5 shrink-0 rounded-full ${cat.dotClass}`}
                            />
                            <span>{activity.title}</span>
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${cat.badgeClass}`}
                          >
                            {cat.label}
                          </span>
                          <span className="rounded-full border border-[#DCD6C9] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#44403C]">
                            {TARGET_MODE_COPY[activity.target.mode].label}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusMeta.badgeClass}`}
                          >
                            {statusMeta.label}
                          </span>
                          {isOverdue && (
                            <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                              Overdue
                            </span>
                          )}
                        </div>

                        <p className="mt-1.5 text-xs font-medium text-[#292524]">
                          {describeTarget(activity.target)}
                        </p>

                        <p className="mt-1 text-[11px] text-[#57534E]">
                          Priority {activity.priority} · Starts{" "}
                          {activity.startDate}
                          {activity.dueDate
                            ? ` · Due ${activity.dueDate}${
                                activity.dueMinute !== undefined
                                  ? ` at ${minutesToTimeLabel(activity.dueMinute)}`
                                  : ""
                              }`
                            : " · Ongoing"}
                          {" · "}
                          {activity.preferences.minSessionMinutes}–
                          {activity.preferences.maxSessionMinutes}m blocks ·{" "}
                          {activity.preferences.canSplit
                            ? "Splittable"
                            : "Keep intact"}
                          {activity.preferences.avoidRestDays
                            ? " · Avoid rest days"
                            : ""}
                        </p>

                        <p className="mt-1 text-[11px] text-[#567565]">
                          {TARGET_PERIOD_LABEL[activity.target.period]} ·
                          Prefers {activity.preferences.preferredTimeOfDay}
                          {prog.hasAny
                            ? ` · Done so far: ${formatDuration(
                                prog.totalMinutes
                              )}${
                                prog.totalUnits > 0
                                  ? ` (${prog.totalUnits} units)`
                                  : ""
                              }`
                            : ""}
                        </p>

                        {prog.hasAny && (() => {
                          const targetMins =
                            activity.target.unit === "minutes"
                              ? activity.target.targetValue
                              : Math.ceil(
                                  activity.target.targetValue *
                                    activity.target.estimatedMinutesPerUnit
                                );
                          const pct =
                            targetMins > 0
                              ? Math.min(
                                  100,
                                  Math.round(
                                    (prog.totalMinutes / targetMins) * 100
                                  )
                                )
                              : 0;
                          return (
                            <div className="mt-2 max-w-xs">
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#DCECE1]">
                                <div
                                  className={`h-full rounded-full ${cat.dotClass}`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <p className="mt-0.5 text-[10px] font-medium text-[#567565]">
                                {pct}% logged
                              </p>
                            </div>
                          );
                        })()}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => startEdit(activity)}
                          className="rounded-lg border border-[#CFE3D6] bg-white px-3 py-1.5 text-xs font-semibold text-[#18181B] hover:bg-[#E9F3EC] cursor-pointer"
                        >
                          Edit
                        </button>
                        {confirmDeleteId === activity.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => executeDelete(activity)}
                              className="rounded-lg bg-rose-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 cursor-pointer"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-lg border border-[#CFE3D6] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#57534E] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              if (prog.hasAny) {
                                setConfirmDeleteId(activity.id);
                              } else {
                                executeDelete(activity);
                              }
                            }}
                            className="rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </div>

                    {confirmDeleteId === activity.id && prog.hasAny && (
                      <p className="mt-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-900">
                        Deleting this activity will also remove{" "}
                        <span className="font-semibold">
                          {formatDuration(prog.totalMinutes)}
                          {prog.totalUnits > 0
                            ? ` (${prog.totalUnits} units)`
                            : ""}
                        </span>{" "}
                        of linked progress so no orphan records remain.
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
