"use client";

import { useState } from "react";
import { UndoIcon } from "@/components/Icons";
import type {
  ScheduleHistoryEntry,
  ScheduleHistoryState,
  WeeklySchedule,
} from "@/lib/planner/types";

function formatEntryTimestamp(iso: string): string {
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    return dt.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

interface ScheduleHistoryControlsProps {
  schedule: WeeklySchedule | null;
  history: ScheduleHistoryState | null;
  needsRecalculation: boolean;
  isRestoring: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onOpenWhatIf?: () => void;
}

export default function ScheduleHistoryControls({
  schedule,
  history,
  needsRecalculation,
  isRestoring,
  onUndo,
  onRedo,
  onOpenWhatIf,
}: ScheduleHistoryControlsProps) {
  const [showList, setShowList] = useState(false);

  if (!schedule || !history) return null;

  const undoCount = history.undoStack.length;
  const redoCount = history.redoStack.length;
  const canUndo = undoCount > 0 && !isRestoring;
  const canRedo = redoCount > 0 && !isRestoring;

  const items: {
    entry: ScheduleHistoryEntry;
    status: "applied" | "undone";
    isNextAction: boolean;
  }[] = [
    ...[...history.redoStack].reverse().map((entry, idx) => ({
      entry,
      status: "undone" as const,
      isNextAction: idx === 0,
    })),
    ...[...history.undoStack].reverse().map((entry, idx) => ({
      entry,
      status: "applied" as const,
      isNextAction: idx === 0,
    })),
  ];

  return (
    <section
      aria-label="Schedule history and undo controls"
      className="rounded-2xl border border-[#CFE3D6] bg-white px-4 py-2.5 shadow-[0_4px_16px_-14px_rgba(8,45,28,0.18)]"
    >
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-full border border-[#CFE3D6] bg-[#F6FBF7] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#082D1C]">
            Plan v{schedule.version}
          </span>
          {schedule.restoredFromVersion !== undefined && (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[10px] font-semibold text-amber-900">
              {schedule.generatedBy === "undo" ? "Undone" : "Re-applied"} (from
              v{schedule.restoredFromVersion})
            </span>
          )}
          <span className="text-[#567565]">
            {undoCount === 0 && redoCount === 0
              ? "Safe undo turns on when you apply Week Rescue"
              : `${undoCount} applied · ${redoCount} undone`}
          </span>
          {needsRecalculation && (
            <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
              Changes made — regenerate to refresh
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenWhatIf && (
            <button
              type="button"
              onClick={onOpenWhatIf}
              className="inline-flex h-8 items-center justify-center rounded-full border border-[#BBF7D0] bg-[#ECFDF5] px-3.5 text-xs font-semibold text-[#14532D] transition-colors hover:bg-[#DCFCE7] cursor-pointer"
            >
              Can I say yes?
            </button>
          )}

          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-[#CFE3D6] bg-white px-3.5 text-xs font-semibold text-[#082D1C] transition-colors hover:bg-[#E9F3EC] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            <UndoIcon className="h-3.5 w-3.5" />
            {isRestoring ? "Working..." : "Undo"}
          </button>

          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-[#CFE3D6] bg-white px-3.5 text-xs font-semibold text-[#082D1C] transition-colors hover:bg-[#E9F3EC] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            <span className="inline-block scale-x-[-1]" aria-hidden="true">
              <UndoIcon className="h-3.5 w-3.5" />
            </span>
            Re-apply
          </button>

          {items.length > 0 && (
            <button
              type="button"
              onClick={() => setShowList((prev) => !prev)}
              className="rounded-full px-2.5 py-1 text-xs font-medium text-[#3F5E4E] hover:bg-[#E9F3EC] cursor-pointer"
            >
              {showList ? "Hide history" : "History"}
            </button>
          )}
        </div>
      </div>

      {showList && items.length > 0 && (
        <ul className="mt-3 space-y-2 border-t border-[#DCECE1] pt-3">
          {items.map(({ entry, status, isNextAction }) => (
            <li
              key={entry.id}
              className="flex flex-col gap-1 rounded-xl border border-[#DCECE1] bg-[#F6FBF7] px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="font-semibold text-[#082D1C]">{entry.summary}</p>
                <p className="mt-0.5 text-[11px] text-[#567565]">
                  {formatEntryTimestamp(entry.createdAt)} · v{entry.fromVersion}{" "}
                  → v{entry.toVersion}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    status === "applied"
                      ? "border-[#BBF7D0] bg-[#ECFDF5] text-[#14532D]"
                      : "border-[#CFE3D6] bg-white text-[#3F5E4E]"
                  }`}
                >
                  {status === "applied" ? "Applied" : "Undone"}
                </span>
                {isNextAction && (
                  <span className="rounded-full border border-[#CFE3D6] bg-white px-2 py-0.5 text-[10px] font-medium text-[#567565]">
                    {needsRecalculation
                      ? "Regenerate first"
                      : status === "applied"
                        ? "Next undo"
                        : "Next re-apply"}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
