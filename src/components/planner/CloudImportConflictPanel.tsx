"use client";

import { useState } from "react";
import {
  importGuestPlanAction,
  previewLocalImportAction,
} from "@/app/planner/actions";
import { CheckCircleIcon, LockIcon } from "@/components/Icons";
import { loadWorkspaceFromStorage } from "@/lib/planner/storage";
import type {
  CloudPersistenceStatus,
  ImportPreviewCloudInfo,
  PlannerWorkspaceState,
  PreviewImportResponse,
} from "@/lib/planner/types";
import type { ImportPreviewSummary } from "@/lib/planner/import-preview";

interface CloudImportConflictPanelProps {
  cloudStatus: CloudPersistenceStatus;
  onImported: (
    nextWorkspace: PlannerWorkspaceState,
    nextCloudStatus: Extract<CloudPersistenceStatus, { mode: "authenticated_ready" }>,
    message: string
  ) => void;
  onDismissConflict: () => void;
  onError: (message: string) => void;
}

export default function CloudImportConflictPanel({
  cloudStatus,
  onImported,
  onDismissConflict,
  onError,
}: CloudImportConflictPanelProps) {
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [localCandidate, setLocalCandidate] =
    useState<PlannerWorkspaceState | null>(null);
  const [preview, setPreview] = useState<ImportPreviewSummary | null>(null);
  const [cloudInfo, setCloudInfo] = useState<ImportPreviewCloudInfo | null>(
    null
  );
  const [confirmReplaceChecked, setConfirmReplaceChecked] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);

  const isPendingImport = cloudStatus.mode === "authenticated_pending_import";
  const isConflictMode = cloudStatus.mode === "authenticated_ready";

  if (!isPendingImport && !isConflictMode) {
    return null;
  }

  async function handleOpenPreview() {
    setIsLoadingPreview(true);
    setPanelError(null);
    setConfirmReplaceChecked(false);

    try {
      const loaded = loadWorkspaceFromStorage();
      if (!loaded.workspace) {
        setPanelError(
          loaded.notice ??
            "No valid local browser planner data was found to import."
        );
        setIsOpen(true);
        return;
      }

      const res: PreviewImportResponse = await previewLocalImportAction(
        loaded.workspace
      );
      if (!res.ok) {
        setPanelError(res.message);
        onError(res.message);
        return;
      }

      setLocalCandidate(loaded.workspace);
      setPreview(res.preview);
      setCloudInfo(res.cloud);
      setIsOpen(true);
    } catch {
      setPanelError(
        "Unable to preview your local planner data right now. Both your local and cloud data remain unchanged."
      );
    } finally {
      setIsLoadingPreview(false);
    }
  }

  async function handleExecuteImport(
    mode: "import_if_empty" | "replace_existing"
  ) {
    if (!localCandidate || !preview?.valid || isImporting) return;
    if (mode === "replace_existing" && !confirmReplaceChecked) return;

    setIsImporting(true);
    setPanelError(null);

    try {
      const res = await importGuestPlanAction({
        workspace: localCandidate,
        mode,
        confirmReplace: mode === "replace_existing" ? confirmReplaceChecked : false,
        expectedCloudVersion:
          mode === "replace_existing" ? cloudInfo?.scheduleVersion ?? null : undefined,
      });

      if (!res.ok) {
        setPanelError(res.message);
        onError(res.message);
        return;
      }

      setIsOpen(false);
      setConfirmReplaceChecked(false);
      onImported(
        res.workspace,
        res.cloudStatus,
        res.replacedExisting
          ? `Replaced your cloud plan with the reviewed local plan${
              res.cloudStatus.version ? ` (cloud v${res.cloudStatus.version})` : ""
            }. Your local browser copy was preserved.`
          : `Imported your local plan into your cloud account${
              res.cloudStatus.version ? ` (v${res.cloudStatus.version})` : ""
            }${
              res.mappedIdCount > 0
                ? ` — ${res.mappedIdCount} local IDs mapped safely to UUIDs.`
                : "."
            } Your local browser copy was preserved.`
      );
    } catch {
      const msg =
        "Import failed before completing. Both your cloud account and local browser data were left unchanged.";
      setPanelError(msg);
      onError(msg);
    } finally {
      setIsImporting(false);
    }
  }

  const hasCloudConflict = Boolean(cloudInfo?.exists);

  return (
    <div className="space-y-3">
      {/* Compact Trigger Banner */}
      {isPendingImport ? (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50/85 px-4 py-3.5 text-xs leading-relaxed text-amber-950 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="font-semibold">Cloud import pending</p>
            <p className="mt-1">
              You are signed in, but no cloud planner is saved for your account
              yet. Your existing local browser plan is preserved and has not
              been automatically imported or overwritten.
            </p>
          </div>
          <button
            type="button"
            onClick={handleOpenPreview}
            disabled={isLoadingPreview}
            className="inline-flex h-10 shrink-0 items-center justify-center rounded-full bg-[#14532D] px-4 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#0B3622] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            {isLoadingPreview ? "Checking..." : "Review & Import Plan"}
          </button>
        </div>
      ) : (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs leading-relaxed text-amber-950 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="font-semibold">Local guest plan also found</p>
            <p className="mt-0.5">
              You are viewing your saved cloud plan. This browser also holds a
              local guest plan — nothing was overwritten automatically.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <button
              type="button"
              onClick={handleOpenPreview}
              disabled={isLoadingPreview}
              className="inline-flex h-9 items-center justify-center rounded-xl border border-amber-300 bg-white px-3.5 text-xs font-semibold text-amber-950 hover:bg-amber-100/60 disabled:opacity-60 cursor-pointer"
            >
              {isLoadingPreview ? "Loading..." : "Compare & Resolve"}
            </button>
            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                onDismissConflict();
              }}
              className="inline-flex h-9 items-center justify-center rounded-xl border border-[#CFE3D6] bg-white px-3.5 text-xs font-semibold text-[#44403C] hover:bg-[#E9F3EC] cursor-pointer"
            >
              Keep cloud plan
            </button>
          </div>
        </div>
      )}

      {/* Review & Confirmation Panel */}
      {isOpen && (
        <section
          aria-label="Import and conflict review"
          className="rounded-3xl border border-[#CFE3D6] bg-white p-5 shadow-sm sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#DCECE1] pb-4">
            <div>
              <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-[#14532D]">
                {hasCloudConflict ? "Conflict resolution" : "Import preview"}
              </p>
              <h2 className="mt-1 text-lg font-semibold text-[#18181B]">
                {hasCloudConflict
                  ? "Compare your local and cloud plans"
                  : "Review your local plan before importing"}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#57534E]">
                Nothing has been written to PostgreSQL or removed from your
                browser yet.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                setPanelError(null);
                setConfirmReplaceChecked(false);
              }}
              className="rounded-lg border border-[#CFE3D6] bg-white px-3 py-1.5 text-xs font-semibold text-[#44403C] hover:bg-[#E9F3EC] cursor-pointer"
            >
              Cancel
            </button>
          </div>

          {panelError && (
            <div
              role="alert"
              className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-950"
            >
              <p className="font-semibold">Import failed</p>
              <p className="mt-1">{panelError}</p>
            </div>
          )}

          {preview && (
            <div className="mt-4 space-y-4">
              {/* Side-by-side comparison cards */}
              <div className={`grid gap-4 ${hasCloudConflict ? "md:grid-cols-2" : "grid-cols-1"}`}>
                <div className="rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-4">
                  <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#14532D]">
                    Local browser plan
                  </p>
                  <ul className="mt-2.5 space-y-1.5 text-xs text-[#44403C]">
                    <li>
                      Week starting{" "}
                      <span className="font-semibold text-[#18181B]">
                        {preview.weekStartDate || "Unknown"}
                      </span>{" "}
                      ({preview.timezone || "no timezone"})
                    </li>
                    <li>
                      Availability: {preview.availability.usableDayCount} usable
                      days, {preview.availability.protectedBreakCount} protected
                      breaks
                    </li>
                    <li>
                      Fixed commitments: {preview.fixedCommitments.logicalCount}{" "}
                      logical ({preview.fixedCommitments.totalRows} rows
                      {preview.fixedCommitments.overnightPairCount > 0
                        ? `, ${preview.fixedCommitments.overnightPairCount} overnight pair${
                            preview.fixedCommitments.overnightPairCount === 1
                              ? ""
                              : "s"
                          }`
                        : ""}
                      )
                    </li>
                    <li>
                      Activities: {preview.activities.total} total (
                      {preview.activities.activeCount} active,{" "}
                      {preview.activities.countTargetCount} count-based)
                    </li>
                    <li>
                      Progress: {preview.progress.weeklyRecordCount} weekly
                      records, {preview.progress.priorTotalCount} prior totals
                    </li>
                    <li>
                      Schedule:{" "}
                      {preview.schedule.present
                        ? `v${preview.schedule.version ?? "?"} (${preview.schedule.sessionCount} sessions, ${preview.schedule.shortfallCount} shortfalls)`
                        : "None generated"}
                    </li>
                    <li>
                      Week Rescue: {preview.rescueEvents.total} events (
                      {preview.rescueEvents.appliedCount} applied) · History:{" "}
                      {preview.history.undoCount} undo,{" "}
                      {preview.history.redoCount} redo
                    </li>
                  </ul>
                </div>

                {hasCloudConflict && cloudInfo && (
                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4">
                    <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#14532D]">
                      Saved cloud plan
                    </p>
                    <ul className="mt-2.5 space-y-1.5 text-xs text-[#44403C]">
                      <li>
                        Week starting{" "}
                        <span className="font-semibold text-[#18181B]">
                          {cloudInfo.weekStartDate}
                        </span>
                      </li>
                      <li>
                        Availability:{" "}
                        {cloudInfo.hasAvailability ? "Saved" : "Missing"}
                      </li>
                      <li>
                        Fixed commitments: {cloudInfo.logicalCommitmentCount}{" "}
                        logical ({cloudInfo.fixedCommitmentCount} rows)
                      </li>
                      <li>Activities: {cloudInfo.activityCount} saved</li>
                      <li>
                        Progress: {cloudInfo.progressCount} weekly records,{" "}
                        {cloudInfo.priorProgressCount} prior totals
                      </li>
                      <li>
                        Schedule:{" "}
                        {cloudInfo.hasSchedule
                          ? `v${cloudInfo.scheduleVersion}${cloudInfo.needsRecalculation ? " (needs recalculation)" : ""}`
                          : "None generated"}
                      </li>
                      <li>
                        Week Rescue: {cloudInfo.rescueEventCount} events ·
                        History: {cloudInfo.historyEntryCount} entries
                      </li>
                    </ul>
                  </div>
                )}
              </div>

              {/* Errors */}
              {preview.errors.length > 0 && (
                <div
                  role="alert"
                  className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-950"
                >
                  <p className="font-semibold">
                    Validation errors ({preview.errors.length}) — import blocked
                  </p>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4">
                    {preview.errors.slice(0, 8).map((err, idx) => (
                      <li key={`${err.code}-${idx}`}>
                        <span className="font-mono text-[11px] font-semibold">
                          {err.field}
                        </span>
                        : {err.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Warnings */}
              {preview.warnings.length > 0 && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950">
                  <p className="font-semibold">
                    Notes ({preview.warnings.length})
                  </p>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4">
                    {preview.warnings.slice(0, 5).map((warn, idx) => (
                      <li key={`${warn.code}-${idx}`}>{warn.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Actions */}
              {hasCloudConflict ? (
                <div className="space-y-3 rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-4">
                  <div className="flex items-start gap-2 text-xs leading-relaxed text-[#44403C]">
                    <LockIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-600" />
                    <p>
                      Replacing your cloud plan atomically deletes and replaces
                      your saved cloud availability, fixed commitments,
                      activities, progress, schedule
                      {cloudInfo?.scheduleVersion
                        ? ` (v${cloudInfo.scheduleVersion})`
                        : ""}
                      , Week Rescue events, and history for this account. Your
                      local browser copy is kept intact.
                    </p>
                  </div>

                  <label className="flex items-center gap-2 text-xs font-medium text-[#18181B] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmReplaceChecked}
                      onChange={(e) => setConfirmReplaceChecked(e.target.checked)}
                      className="h-4 w-4 rounded border-[#CFE3D6] text-[#14532D]"
                    />
                    I understand this will replace my saved cloud plan.
                  </label>

                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setIsOpen(false);
                        setConfirmReplaceChecked(false);
                        onDismissConflict();
                      }}
                      className="inline-flex h-10 items-center justify-center rounded-xl bg-[#14532D] px-4 text-xs font-semibold text-white shadow-xs hover:bg-[#166534] cursor-pointer"
                    >
                      Keep existing cloud plan
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExecuteImport("replace_existing")}
                      disabled={
                        !preview.valid || !confirmReplaceChecked || isImporting
                      }
                      className="inline-flex h-10 items-center justify-center rounded-xl border border-rose-300 bg-white px-4 text-xs font-semibold text-rose-900 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                    >
                      {isImporting
                        ? "Replacing..."
                        : "Replace cloud plan with local plan"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <p className="inline-flex items-center gap-1.5 text-[11px] text-[#57534E]">
                    <CheckCircleIcon className="h-3.5 w-3.5 text-[#14532D]" />
                    Runs in one atomic transaction. Local copy stays safe.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleExecuteImport("import_if_empty")}
                    disabled={!preview.valid || isImporting}
                    className="inline-flex h-10 items-center justify-center rounded-full bg-[#14532D] px-5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#0B3622] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                  >
                    {isImporting ? "Importing..." : "Confirm & Import to Cloud"}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
