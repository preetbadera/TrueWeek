"use client";

import { useState } from "react";
import { LockIcon } from "@/components/Icons";
import {
  COMMITMENT_TYPE_META,
  formatDuration,
  minutesToTimeLabel,
  timeInputToMinutes,
} from "@/lib/planner/format";
import type {
  DayOfWeek,
  FixedCommitment,
  FixedCommitmentType,
  IsoDate,
  RecurrenceRule,
  ValidationIssue,
} from "@/lib/scheduler/types";
import {
  addDaysToIsoDate,
  isValidIsoDate,
  validateFixedCommitments,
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

const COMMITMENT_TYPES: FixedCommitmentType[] = [
  "lecture",
  "lab",
  "seminar",
  "exam",
  "work_shift",
  "appointment",
  "commute",
  "other",
];

interface DisplayEntry {
  key: string;
  primary: FixedCommitment;
  secondary?: FixedCommitment; // segment 2 when overnight
  isOvernight: boolean;
}

interface CommitmentDraft {
  editingKey: string | null; // null = creating new
  seg1Id: string;
  seg2Id: string;
  linkedOccurrenceId: string;
  createdAt: string;
  title: string;
  type: FixedCommitmentType;
  location: string;
  pattern: "once" | "weekly";
  startDate: string;
  endDate: string;
  daysOfWeek: DayOfWeek[];
  excludedDates: string;
  isOvernight: boolean;
  startTime: string;
  endTime: string;
  endOfDay: boolean;
  bufferBefore: string;
  bufferAfter: string;
  confirmed: boolean;
}

function createId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function makeEmptyDraft(weekStartDate: IsoDate): CommitmentDraft {
  return {
    editingKey: null,
    seg1Id: "",
    seg2Id: "",
    linkedOccurrenceId: "",
    createdAt: "",
    title: "",
    type: "lecture",
    location: "",
    pattern: "weekly",
    startDate: weekStartDate,
    endDate: "",
    daysOfWeek: [0, 2],
    excludedDates: "",
    isOvernight: false,
    startTime: "09:00",
    endTime: "10:30",
    endOfDay: false,
    bufferBefore: "0",
    bufferAfter: "0",
    confirmed: true,
  };
}

function groupCommitments(commitments: FixedCommitment[]): DisplayEntry[] {
  const entries: DisplayEntry[] = [];
  const overnightByLink = new Map<string, FixedCommitment[]>();

  for (const item of commitments) {
    if (item.overnightLink) {
      const list = overnightByLink.get(item.overnightLink.linkedOccurrenceId) ?? [];
      list.push(item);
      overnightByLink.set(item.overnightLink.linkedOccurrenceId, list);
    } else {
      entries.push({ key: item.id, primary: item, isOvernight: false });
    }
  }

  for (const [linkedId, group] of overnightByLink.entries()) {
    const seg1 = group.find((g) => g.overnightLink?.segment === 1) ?? group[0];
    const seg2 = group.find((g) => g.overnightLink?.segment === 2);
    entries.push({
      key: `overnight:${linkedId}`,
      primary: seg1,
      secondary: seg2,
      isOvernight: true,
    });
  }

  return entries.sort((a, b) => a.primary.title.localeCompare(b.primary.title));
}

function draftFromEntry(entry: DisplayEntry): CommitmentDraft {
  const seg1 = entry.primary;
  const seg2 = entry.secondary;
  const rec = seg1.recurrence;

  return {
    editingKey: entry.key,
    seg1Id: seg1.id,
    seg2Id: seg2?.id ?? "",
    linkedOccurrenceId: seg1.overnightLink?.linkedOccurrenceId ?? "",
    createdAt: seg1.createdAt,
    title: seg1.title,
    type: seg1.type,
    location: seg1.location ?? "",
    pattern: rec.pattern,
    startDate: rec.startDate,
    endDate: rec.pattern === "weekly" ? rec.endDate ?? "" : "",
    daysOfWeek: rec.pattern === "weekly" ? [...rec.daysOfWeek] : [0],
    excludedDates: (rec.excludedDates ?? []).join(", "),
    isOvernight: entry.isOvernight,
    startTime: minutesToTimeLabel(seg1.timeRange.startMinute, "24h"),
    endTime: entry.isOvernight && seg2
      ? minutesToTimeLabel(seg2.timeRange.endMinute, "24h")
      : seg1.timeRange.endMinute === 1440
      ? "23:59"
      : minutesToTimeLabel(seg1.timeRange.endMinute, "24h"),
    endOfDay: !entry.isOvernight && seg1.timeRange.endMinute === 1440,
    bufferBefore: String(seg1.bufferBeforeMinutes ?? 0),
    bufferAfter: String(
      (entry.isOvernight && seg2 ? seg2.bufferAfterMinutes : seg1.bufferAfterMinutes) ?? 0
    ),
    confirmed: seg1.confirmed,
  };
}

function parseExcludedDates(raw: string): IsoDate[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseNonNegInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

function describeRecurrence(rec: RecurrenceRule, isOvernight: boolean): string {
  if (rec.pattern === "once") {
    return isOvernight
      ? `One-time starting ${rec.startDate} (continues next day)`
      : `One-time on ${rec.startDate}`;
  }
  const dayNames = [...rec.daysOfWeek]
    .sort((a, b) => a - b)
    .map((d) => DAY_LABELS[d].short)
    .join(", ");
  const range = rec.endDate ? `${rec.startDate} to ${rec.endDate}` : `from ${rec.startDate}`;
  return isOvernight ? `${dayNames} nights (${range})` : `${dayNames} (${range})`;
}

interface FixedCommitmentManagerProps {
  commitments: FixedCommitment[];
  weekStartDate: IsoDate;
  onChange: (next: FixedCommitment[], warnings: ValidationIssue[]) => void;
}

export default function FixedCommitmentManager({
  commitments,
  weekStartDate,
  onChange,
}: FixedCommitmentManagerProps) {
  const [draft, setDraft] = useState<CommitmentDraft>(() =>
    makeEmptyDraft(weekStartDate)
  );
  const [formErrors, setFormErrors] = useState<ValidationIssue[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showMoreOptions, setShowMoreOptions] = useState(false);

  const grouped = groupCommitments(commitments);
  const currentValidation = validateFixedCommitments(commitments, weekStartDate);

  function updateDraft(patch: Partial<CommitmentDraft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
    setFeedback(null);
  }

  function toggleDay(day: DayOfWeek) {
    setDraft((prev) => {
      const exists = prev.daysOfWeek.includes(day);
      const daysOfWeek = exists
        ? prev.daysOfWeek.filter((d) => d !== day)
        : [...prev.daysOfWeek, day].sort((a, b) => a - b);
      return { ...prev, daysOfWeek };
    });
    setFeedback(null);
  }

  function startEdit(entry: DisplayEntry) {
    const nextDraft = draftFromEntry(entry);
    setDraft(nextDraft);
    setShowMoreOptions(
      Boolean(
        nextDraft.location ||
          nextDraft.endDate ||
          nextDraft.excludedDates ||
          nextDraft.isOvernight ||
          nextDraft.bufferBefore !== "0" ||
          nextDraft.bufferAfter !== "0" ||
          !nextDraft.confirmed
      )
    );
    setFormErrors([]);
    setFeedback(null);
  }

  function resetForm() {
    setDraft(makeEmptyDraft(weekStartDate));
    setFormErrors([]);
  }

  function handleDelete(entry: DisplayEntry) {
    const idsToRemove = new Set([entry.primary.id]);
    if (entry.secondary) idsToRemove.add(entry.secondary.id);
    const next = commitments.filter((c) => !idsToRemove.has(c.id));
    const check = validateFixedCommitments(next, weekStartDate);
    onChange(next, check.warnings);
    if (draft.editingKey === entry.key) {
      resetForm();
    }
    setFeedback(
      entry.isOvernight
        ? `Deleted overnight commitment "${entry.primary.title}" (both linked segments removed). Generate a fresh plan to update your schedule.`
        : `Deleted "${entry.primary.title}". Generate a fresh plan to update your schedule.`
    );
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const localErrors: ValidationIssue[] = [];
    const now = new Date().toISOString();

    const startMin = timeInputToMinutes(draft.startTime);
    const endMin = draft.isOvernight
      ? timeInputToMinutes(draft.endTime)
      : draft.endOfDay
      ? 1440
      : timeInputToMinutes(draft.endTime);

    if (startMin === null) {
      localErrors.push({
        severity: "error",
        code: "INVALID_START_MINUTE",
        field: "startTime",
        message: "Enter a valid start time (HH:MM).",
      });
    }
    if (endMin === null) {
      localErrors.push({
        severity: "error",
        code: "INVALID_END_MINUTE",
        field: "endTime",
        message: "Enter a valid end time (HH:MM).",
      });
    }

    const bufBefore = parseNonNegInt(draft.bufferBefore);
    const bufAfter = parseNonNegInt(draft.bufferAfter);
    if (bufBefore === null) {
      localErrors.push({
        severity: "error",
        code: "INVALID_BUFFER",
        field: "bufferBeforeMinutes",
        message: "Buffer before must be a non-negative integer.",
      });
    }
    if (bufAfter === null) {
      localErrors.push({
        severity: "error",
        code: "INVALID_BUFFER",
        field: "bufferAfterMinutes",
        message: "Buffer after must be a non-negative integer.",
      });
    }

    if (draft.isOvernight) {
      if (startMin !== null && startMin >= 1440) {
        localErrors.push({
          severity: "error",
          code: "INVALID_OVERNIGHT_BOUNDARY",
          field: "startTime",
          message: "Overnight commitment must start before midnight (24:00).",
        });
      }
      if (endMin !== null && (endMin <= 0 || endMin > 1440)) {
        localErrors.push({
          severity: "error",
          code: "INVALID_OVERNIGHT_BOUNDARY",
          field: "endTime",
          message:
            "Overnight commitment segment 2 must end after 00:00 (e.g. 02:00).",
        });
      }
      if (startMin !== null && endMin !== null && endMin > startMin) {
        localErrors.push({
          severity: "error",
          code: "INVALID_OVERNIGHT_BOUNDARY",
          field: "endTime",
          message:
            "Overnight end time should be earlier than start time (for example 22:00 to 02:00). For same-day events, turn off Spans midnight.",
        });
      }
    }

    const excludedDates = parseExcludedDates(draft.excludedDates);
    const startDate = draft.startDate.trim();
    const endDate = draft.endDate.trim();

    if (draft.isOvernight && !isValidIsoDate(startDate)) {
      localErrors.push({
        severity: "error",
        code: "INVALID_DATE",
        field: "startDate",
        message: "Enter a valid start date (YYYY-MM-DD) for an overnight commitment.",
      });
    }

    if (draft.isOvernight && endDate && !isValidIsoDate(endDate)) {
      localErrors.push({
        severity: "error",
        code: "INVALID_DATE",
        field: "endDate",
        message: "Enter a valid end date (YYYY-MM-DD).",
      });
    }

    const badExcluded = excludedDates.filter((d) => !isValidIsoDate(d));
    if (badExcluded.length > 0) {
      localErrors.push({
        severity: "error",
        code: "INVALID_DATE",
        field: "excludedDates",
        message: `Invalid excluded date(s): ${badExcluded.join(", ")}. Use YYYY-MM-DD.`,
      });
    }

    if (localErrors.length > 0 || startMin === null || endMin === null || bufBefore === null || bufAfter === null) {
      setFormErrors(localErrors);
      return;
    }

    const createdAt = draft.createdAt || now;
    const baseLocation = draft.location.trim();
    let newRecords: FixedCommitment[];

    if (!draft.isOvernight) {
      const recurrence: RecurrenceRule =
        draft.pattern === "once"
          ? {
              pattern: "once",
              startDate,
              ...(excludedDates.length > 0 ? { excludedDates } : {}),
            }
          : {
              pattern: "weekly",
              daysOfWeek: [...draft.daysOfWeek],
              startDate,
              ...(endDate ? { endDate } : {}),
              ...(excludedDates.length > 0 ? { excludedDates } : {}),
            };

      const record: FixedCommitment = {
        id: draft.seg1Id || createId("fix"),
        title: draft.title.trim(),
        type: draft.type,
        ...(baseLocation ? { location: baseLocation } : {}),
        recurrence,
        timeRange: { startMinute: startMin, endMinute: endMin },
        ...(bufBefore > 0 ? { bufferBeforeMinutes: bufBefore } : {}),
        ...(bufAfter > 0 ? { bufferAfterMinutes: bufAfter } : {}),
        source: "manual",
        confirmed: draft.confirmed,
        isLocked: true,
        createdAt,
        updatedAt: now,
      };
      newRecords = [record];
    } else {
      // Approved data-model.md overnight linked pair:
      // Segment 1 ends at 1440; Segment 2 starts at 0 on +1 day / (day + 1) % 7
      const linkedOccurrenceId = draft.linkedOccurrenceId || createId("occ-night");
      const seg1Id = draft.seg1Id || createId("fix-night1");
      const seg2Id = draft.seg2Id || createId("fix-night2");
      const seg2StartDate = addDaysToIsoDate(startDate, 1);
      const seg2Excluded = excludedDates.map((d) => addDaysToIsoDate(d, 1));

      const seg1Recurrence: RecurrenceRule =
        draft.pattern === "once"
          ? {
              pattern: "once",
              startDate,
              ...(excludedDates.length > 0 ? { excludedDates } : {}),
            }
          : {
              pattern: "weekly",
              daysOfWeek: [...draft.daysOfWeek],
              startDate,
              ...(endDate ? { endDate } : {}),
              ...(excludedDates.length > 0 ? { excludedDates } : {}),
            };

      const seg2Recurrence: RecurrenceRule =
        draft.pattern === "once"
          ? {
              pattern: "once",
              startDate: seg2StartDate,
              ...(seg2Excluded.length > 0 ? { excludedDates: seg2Excluded } : {}),
            }
          : {
              pattern: "weekly",
              daysOfWeek: draft.daysOfWeek
                .map((d) => ((d + 1) % 7) as DayOfWeek)
                .sort((a, b) => a - b),
              startDate: seg2StartDate,
              ...(endDate ? { endDate: addDaysToIsoDate(endDate, 1) } : {}),
              ...(seg2Excluded.length > 0 ? { excludedDates: seg2Excluded } : {}),
            };

      const seg1: FixedCommitment = {
        id: seg1Id,
        title: draft.title.trim(),
        type: draft.type,
        ...(baseLocation ? { location: baseLocation } : {}),
        recurrence: seg1Recurrence,
        timeRange: { startMinute: startMin, endMinute: 1440 },
        ...(bufBefore > 0 ? { bufferBeforeMinutes: bufBefore } : {}),
        overnightLink: { linkedOccurrenceId, segment: 1 },
        source: "manual",
        confirmed: draft.confirmed,
        isLocked: true,
        createdAt,
        updatedAt: now,
      };

      const seg2: FixedCommitment = {
        id: seg2Id,
        title: draft.title.trim(),
        type: draft.type,
        ...(baseLocation ? { location: baseLocation } : {}),
        recurrence: seg2Recurrence,
        timeRange: { startMinute: 0, endMinute: endMin },
        ...(bufAfter > 0 ? { bufferAfterMinutes: bufAfter } : {}),
        overnightLink: { linkedOccurrenceId, segment: 2 },
        source: "manual",
        confirmed: draft.confirmed,
        isLocked: true,
        createdAt,
        updatedAt: now,
      };

      newRecords = [seg1, seg2];
    }

    // Remove previous record(s) if editing an existing commitment/pair
    const oldIds = new Set<string>();
    if (draft.editingKey) {
      if (draft.seg1Id) oldIds.add(draft.seg1Id);
      if (draft.seg2Id) oldIds.add(draft.seg2Id);
    }

    const candidateList = [
      ...commitments.filter((c) => !oldIds.has(c.id)),
      ...newRecords,
    ];

    const validation = validateFixedCommitments(candidateList, weekStartDate);
    if (!validation.valid) {
      setFormErrors(validation.errors);
      return;
    }

    setFormErrors([]);
    onChange(candidateList, validation.warnings);
    setFeedback(
      draft.editingKey
        ? `Updated "${draft.title.trim()}". Any previous schedule was cleared — generate a fresh plan when ready.`
        : draft.isOvernight
        ? `Added overnight commitment "${draft.title.trim()}" as two linked midnight-split segments. Generate a fresh plan when ready.`
        : `Added "${draft.title.trim()}". Generate a fresh plan when ready.`
    );
    resetForm();
  }

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-12">
      {/* Add / Edit Form */}
      <form
        onSubmit={handleSubmit}
        noValidate
        className="min-w-0 rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] sm:p-6 lg:col-span-5"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[#082D1C]">
            {draft.editingKey ? "Edit class or shift" : "Add a class or shift"}
          </h2>
          {draft.editingKey && (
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
          These stay locked on your calendar and never move automatically.
        </p>

        {formErrors.length > 0 && (
          <div
            role="alert"
            className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-950"
          >
            <p className="font-semibold">Could not save commitment</p>
            <ul className="mt-1.5 list-disc space-y-1 pl-4 leading-relaxed">
              {formErrors.map((err, idx) => (
                <li key={`${err.code}-${err.field}-${idx}`}>{err.message}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="fix-title"
              className="block text-xs font-semibold text-[#082D1C]"
            >
              Title
            </label>
            <input
              id="fix-title"
              type="text"
              value={draft.title}
              onChange={(e) => updateDraft({ title: e.target.value })}
              placeholder="e.g. Organic Chemistry Lab, Library Shift"
              className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C] focus:border-[#14532D] focus:bg-white focus:outline-none"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="fix-type"
                className="block text-xs font-semibold text-[#082D1C]"
              >
                Type
              </label>
              <select
                id="fix-type"
                value={draft.type}
                onChange={(e) =>
                  updateDraft({ type: e.target.value as FixedCommitmentType })
                }
                className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C] focus:border-[#14532D] focus:bg-white focus:outline-none"
              >
                {COMMITMENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {COMMITMENT_TYPE_META[t].label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="fix-location"
                className="block text-xs font-semibold text-[#082D1C]"
              >
                Location (optional)
              </label>
              <input
                id="fix-location"
                type="text"
                value={draft.location}
                onChange={(e) => updateDraft({ location: e.target.value })}
                placeholder="e.g. Hall B, Online"
                className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C] focus:border-[#14532D] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          {/* Recurrence */}
          <div className="space-y-3 rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-3.5">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="fix-pattern"
                  className="block text-[11px] font-semibold text-[#3F5E4E]"
                >
                  Repeats
                </label>
                <select
                  id="fix-pattern"
                  value={draft.pattern}
                  onChange={(e) =>
                    updateDraft({ pattern: e.target.value as "once" | "weekly" })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#082D1C]"
                >
                  <option value="weekly">Every week</option>
                  <option value="once">Just once</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="fix-start-date"
                  className="block text-[11px] font-semibold text-[#3F5E4E]"
                >
                  {draft.pattern === "once" ? "Date" : "Start date"}
                </label>
                <input
                  id="fix-start-date"
                  type="date"
                  value={draft.startDate}
                  onChange={(e) => updateDraft({ startDate: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#082D1C]"
                />
              </div>
            </div>

            {draft.pattern === "weekly" && (
              <>
                <div>
                  <span className="block text-[11px] font-semibold text-[#3F5E4E]">
                    Days{" "}
                    {draft.isOvernight && (
                      <span className="font-normal text-[#567565]">
                        (night start day — next day links automatically)
                      </span>
                    )}
                  </span>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {DAY_LABELS.map(({ day, short }) => {
                      const active = draft.daysOfWeek.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          onClick={() => toggleDay(day)}
                          className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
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
                </div>

                <div>
                  <label
                    htmlFor="fix-end-date"
                    className="block text-[11px] font-semibold text-[#3F5E4E]"
                  >
                    End date (optional)
                  </label>
                  <input
                    id="fix-end-date"
                    type="date"
                    value={draft.endDate}
                    onChange={(e) => updateDraft({ endDate: e.target.value })}
                    className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2 text-xs text-[#082D1C]"
                  />
                </div>
              </>
            )}

            <div>
              <label
                htmlFor="fix-excluded-dates"
                className="block text-[11px] font-semibold text-[#3F5E4E]"
              >
                Skip / holiday dates (optional)
              </label>
              <input
                id="fix-excluded-dates"
                type="text"
                value={draft.excludedDates}
                onChange={(e) => updateDraft({ excludedDates: e.target.value })}
                placeholder="e.g. 2026-10-25, 2026-11-01"
                className="mt-1 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C]"
              />
            </div>
          </div>

          {/* Time Range & Overnight Toggle */}
          <div className="space-y-2.5">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[#082D1C]">
              <input
                type="checkbox"
                checked={draft.isOvernight}
                onChange={(e) =>
                  updateDraft({
                    isOvernight: e.target.checked,
                    startTime: e.target.checked ? "22:00" : draft.startTime,
                    endTime: e.target.checked ? "02:00" : draft.endTime,
                    endOfDay: false,
                  })
                }
                className="accent-[#14532D]"
              />
              Runs past midnight (overnight)
            </label>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="fix-start-time"
                  className="block text-xs font-semibold text-[#082D1C]"
                >
                  Start time
                </label>
                <input
                  id="fix-start-time"
                  type="time"
                  value={draft.startTime}
                  onChange={(e) => updateDraft({ startTime: e.target.value })}
                  className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C]"
                />
              </div>
              <div>
                <label
                  htmlFor="fix-end-time"
                  className="block text-xs font-semibold text-[#082D1C]"
                >
                  End time {draft.isOvernight ? "(next day)" : ""}
                </label>
                <input
                  id="fix-end-time"
                  type="time"
                  value={draft.endTime}
                  disabled={!draft.isOvernight && draft.endOfDay}
                  onChange={(e) => updateDraft({ endTime: e.target.value })}
                  className="mt-1.5 h-10 w-full rounded-xl border border-[#CFE3D6] bg-[#F6FBF7] px-3 text-sm text-[#082D1C] disabled:opacity-60"
                />
                {!draft.isOvernight && (
                  <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-[#567565]">
                    <input
                      type="checkbox"
                      checked={draft.endOfDay}
                      onChange={(e) => updateDraft({ endOfDay: e.target.checked })}
                      className="accent-[#14532D]"
                    />
                    Ends at 24:00
                  </label>
                )}
              </div>
            </div>

            {draft.isOvernight && (
              <p className="rounded-xl border border-[#DCECE1] bg-[#F6FBF7] px-3 py-2 text-[11px] leading-relaxed text-[#3F5E4E]">
                Saved automatically as two linked parts across midnight (ending
                at 24:00 and continuing from 00:00 the next day) so you always
                edit or delete them together.
              </p>
            )}
          </div>

          {/* Progressive disclosure toggle for advanced fields */}
          <button
            type="button"
            onClick={() => setShowMoreOptions((prev) => !prev)}
            className="flex w-full items-center justify-between rounded-xl border border-[#DCECE1] bg-[#F6FBF7] px-3.5 py-2 text-xs font-semibold text-[#14532D] transition-colors hover:bg-[#E9F3EC] cursor-pointer"
          >
            <span>More options</span>
            <span className="text-[11px] font-medium text-[#567565]">
              {showMoreOptions ? "Hide" : "Buffers & draft status"}
            </span>
          </button>

          {(showMoreOptions || formErrors.length > 0) && (
            <div className="space-y-3 rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-3.5">
              {/* Buffers */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="fix-buf-before"
                    className="block text-xs font-semibold text-[#082D1C]"
                  >
                    Buffer before (min)
                  </label>
                  <input
                    id="fix-buf-before"
                    type="number"
                    min={0}
                    step={1}
                    value={draft.bufferBefore}
                    onChange={(e) => updateDraft({ bufferBefore: e.target.value })}
                    className="mt-1.5 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="fix-buf-after"
                    className="block text-xs font-semibold text-[#082D1C]"
                  >
                    Buffer after (min)
                  </label>
                  <input
                    id="fix-buf-after"
                    type="number"
                    min={0}
                    step={1}
                    value={draft.bufferAfter}
                    onChange={(e) => updateDraft({ bufferAfter: e.target.value })}
                    className="mt-1.5 h-9 w-full rounded-lg border border-[#CFE3D6] bg-white px-2.5 text-xs text-[#082D1C]"
                  />
                </div>
              </div>

              {/* Confirmation state */}
              <label className="flex items-start gap-2 rounded-xl border border-[#DCECE1] bg-white p-3 text-xs text-[#082D1C]">
                <input
                  type="checkbox"
                  checked={draft.confirmed}
                  onChange={(e) => updateDraft({ confirmed: e.target.checked })}
                  className="mt-0.5 accent-[#14532D]"
                />
                <span>
                  <span className="font-semibold">Confirmed commitment</span>
                  <span className="mt-0.5 block text-[11px] text-[#567565]">
                    Drafts are saved without blocking time until confirmed.
                  </span>
                </span>
              </label>
            </div>
          )}

          <button
            type="submit"
            className="inline-flex h-10 w-full items-center justify-center rounded-full bg-[#14532D] px-5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#0B3622] cursor-pointer"
          >
            {draft.editingKey ? "Save Changes" : "Add Class or Shift"}
          </button>
        </div>
      </form>

      {/* Commitments List */}
      <section className="min-w-0 space-y-4 lg:col-span-7">
        {feedback && (
          <div
            role="status"
            className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-[#14532D]"
          >
            {feedback}
          </div>
        )}

        {currentValidation.warnings.length > 0 && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950">
            <p className="font-semibold">
              Commitment Warnings ({currentValidation.warnings.length})
            </p>
            <ul className="mt-1.5 list-disc space-y-1 pl-4 leading-relaxed">
              {currentValidation.warnings.map((w, idx) => (
                <li key={`${w.code}-${w.field}-${idx}`}>{w.message}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)] sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[#082D1C]">
                Locked classes &amp; shifts ({grouped.length})
              </h2>
              <p className="mt-0.5 text-xs text-[#567565]">
                These never move automatically. Overnight pairs are edited and
                deleted together.
              </p>
            </div>
          </div>

          {grouped.length === 0 ? (
            <p className="mt-4 rounded-2xl border border-dashed border-[#CFE3D6] bg-[#F6FBF7] px-4 py-6 text-center text-xs text-[#567565]">
              No classes or shifts added yet. Add your first locked block on the
              left.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {grouped.map((entry) => {
                const seg1 = entry.primary;
                const seg2 = entry.secondary;
                const meta = COMMITMENT_TYPE_META[seg1.type];
                const totalDuration =
                  seg1.timeRange.endMinute -
                  seg1.timeRange.startMinute +
                  (seg2 ? seg2.timeRange.endMinute - seg2.timeRange.startMinute : 0);

                return (
                  <li
                    key={entry.key}
                    className={`rounded-2xl border p-4 ${
                      seg1.confirmed
                        ? "border-[#082D1C] bg-[#0B3622] text-white"
                        : "border-dashed border-amber-300 bg-amber-50/50 text-[#082D1C]"
                    }`}
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                            <LockIcon
                              className={`h-3.5 w-3.5 shrink-0 ${
                                seg1.confirmed
                                  ? "text-[#86EFAC]"
                                  : "text-amber-700"
                              }`}
                            />
                            <span>{seg1.title}</span>
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                              seg1.confirmed
                                ? "border-white/15 bg-white/10 text-[#DCFCE7]"
                                : meta.badgeClass
                            }`}
                          >
                            {meta.label}
                          </span>
                          {entry.isOvernight && (
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                seg1.confirmed
                                  ? "border-[#86EFAC]/40 bg-[#86EFAC]/15 text-[#86EFAC]"
                                  : "border-indigo-200 bg-indigo-50 text-indigo-800"
                              }`}
                            >
                              Overnight · 2 linked segments
                            </span>
                          )}
                          {!seg1.confirmed && (
                            <span className="rounded-full border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                              Draft (unconfirmed)
                            </span>
                          )}
                        </div>

                        <p
                          className={`mt-1.5 font-mono text-xs ${
                            seg1.confirmed ? "text-[#DCFCE7]" : "text-slate-700"
                          }`}
                        >
                          {minutesToTimeLabel(seg1.timeRange.startMinute)}–
                          {entry.isOvernight && seg2
                            ? `${minutesToTimeLabel(seg2.timeRange.endMinute)} (+1d)`
                            : minutesToTimeLabel(seg1.timeRange.endMinute)}{" "}
                          · {formatDuration(totalDuration)}
                        </p>
                        <p
                          className={`mt-1 text-xs ${
                            seg1.confirmed ? "text-[#CBE5D6]" : "text-[#57534E]"
                          }`}
                        >
                          {describeRecurrence(seg1.recurrence, entry.isOvernight)}
                          {seg1.location ? ` · ${seg1.location}` : ""}
                        </p>
                        {(seg1.bufferBeforeMinutes ||
                          seg1.bufferAfterMinutes ||
                          seg2?.bufferAfterMinutes) && (
                          <p
                            className={`mt-1 text-[11px] ${
                              seg1.confirmed ? "text-[#A7D3BA]" : "text-[#78716C]"
                            }`}
                          >
                            Buffers: {seg1.bufferBeforeMinutes ?? 0}m before ·{" "}
                            {(entry.isOvernight && seg2
                              ? seg2.bufferAfterMinutes
                              : seg1.bufferAfterMinutes) ?? 0}
                            m after
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => startEdit(entry)}
                          className={`rounded-full px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                            seg1.confirmed
                              ? "border border-white/25 bg-white/10 text-white hover:bg-white/20"
                              : "border border-[#CFE3D6] bg-white text-[#082D1C] hover:bg-[#E9F3EC]"
                          }`}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(entry)}
                          className={`rounded-full px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                            seg1.confirmed
                              ? "border border-rose-300/40 bg-rose-500/15 text-rose-100 hover:bg-rose-500/30"
                              : "border border-rose-200 bg-white text-rose-700 hover:bg-rose-50"
                          }`}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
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
