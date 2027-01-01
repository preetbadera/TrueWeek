"use client";

import Link from "next/link";
import { useRef, useState, useSyncExternalStore } from "react";
import {
  markSessionStatusAction,
  planWeekAction,
  redoScheduleAction,
  saveActivitiesAction,
  saveAvailabilityAction,
  saveFixedCommitmentsAction,
  simulateCommitmentAction,
  undoScheduleAction,
} from "@/app/planner/actions";
import AccountNavControls from "@/components/auth/AccountNavControls";
import SignOutButton from "@/components/auth/SignOutButton";
import CloudImportConflictPanel from "./CloudImportConflictPanel";
import {
  BookIcon,
  BrandMark,
  CalendarIcon,
  CheckCircleIcon,
  ClockIcon,
  LockIcon,
  UndoIcon,
} from "@/components/Icons";
import type { ServerAuthState } from "@/lib/auth/validation";
import {
  createSampleWeekWorkspace,
  createStarterWorkspace,
  formatDuration,
  getCurrentMondayIso,
  minutesToTimeLabel,
} from "@/lib/planner/format";
import {
  getLocalNowInTimezone,
  resolveEffectivePlanningCutoff,
} from "@/lib/planner/session-status";
import {
  loadWorkspaceFromStorage,
  saveWorkspaceToStorage,
} from "@/lib/planner/storage";
import type {
  ApplyRescueResponse,
  CloudPersistenceStatus,
  PlannerWorkspaceState,
  ValidationIssue,
} from "@/lib/planner/types";
import {
  simulateCommitment,
  type ProposedCommitment,
  type SimulationSuccess,
} from "@/lib/scheduler/what-if";
import ActivityManager from "./ActivityManager";
import AvailabilityEditor from "./AvailabilityEditor";
import FirstTimeSetup from "./FirstTimeSetup";
import FixedCommitmentManager from "./FixedCommitmentManager";
import PlanSummaryPanel from "./PlanSummaryPanel";
import ScheduleHistoryControls from "./ScheduleHistoryControls";
import WeeklyCalendar from "./WeeklyCalendar";
import WeekOverview, { formatWeekRange } from "./WeekOverview";
import WeekRescuePanel from "./WeekRescuePanel";
import WhatIfModal from "./WhatIfModal";

type PlannerTab =
  | "plan"
  | "availability"
  | "commitments"
  | "activities"
  | "rescue";

function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

const noopSubscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

function readInitialWorkspace(): {
  workspace: PlannerWorkspaceState;
  notice: string | null;
  hasStoredWorkspace: boolean;
} {
  const loaded = loadWorkspaceFromStorage();
  if (loaded.workspace) {
    return {
      workspace: loaded.workspace,
      notice: null,
      hasStoredWorkspace: true,
    };
  }

  const starter = createStarterWorkspace(
    getCurrentMondayIso(),
    getBrowserTimezone()
  );
  return {
    workspace: starter,
    notice: loaded.notice,
    hasStoredWorkspace: false,
  };
}

interface PlannerWorkspaceProps {
  initialAuth?: ServerAuthState;
  cloudStatus?: CloudPersistenceStatus;
  initialCloudWorkspace?: PlannerWorkspaceState | null;
}

export default function PlannerWorkspace({
  initialAuth,
  cloudStatus = { mode: "guest" },
  initialCloudWorkspace = null,
}: PlannerWorkspaceProps) {
  // Hydration gate without setState inside useEffect: renders loading state on
  // SSR + initial hydration pass, then mounts the localStorage-backed editor.
  const isHydrated = useSyncExternalStore(
    noopSubscribe,
    getClientSnapshot,
    getServerSnapshot
  );

  if (!isHydrated) {
    return (
      <div className="min-h-screen bg-[#F2F8F3] text-[#082D1C]">
        <header className="sticky top-0 z-30 border-b border-white/10 bg-[#082D1C]/95 text-white backdrop-blur-md">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
            <div className="flex items-center gap-3">
              <Link
                href="/"
                className="flex items-center gap-2.5 text-white focus:outline-none"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#86EFAC] text-[#082D1C] shadow-xs">
                  <BrandMark className="h-[18px] w-[18px]" />
                </span>
                <span className="text-base font-semibold tracking-tight">
                  TrueWeek
                </span>
              </Link>
              <span className="hidden text-white/25 sm:inline">/</span>
              <span className="hidden rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-xs font-medium text-[#DCFCE7] sm:inline-flex">
                Planner
              </span>
            </div>
            <AccountNavControls
              variant="dark"
              initialAuth={initialAuth}
              signOutRedirectTo="/planner"
            />
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          <div className="rounded-3xl border border-[#CFE3D6] bg-white p-10 text-center text-sm text-[#3F5E4E]">
            Loading your planner...
          </div>
        </main>
      </div>
    );
  }

  const modeKey = `${initialAuth?.status ?? "none"}:${initialAuth?.user?.id ?? "guest"}:${cloudStatus.mode}`;

  return (
    <PlannerWorkspaceLoaded
      key={modeKey}
      initialAuth={initialAuth}
      cloudStatus={cloudStatus}
      initialCloudWorkspace={initialCloudWorkspace}
    />
  );
}

function PlannerWorkspaceLoaded({
  initialAuth,
  cloudStatus: initialCloudStatus = { mode: "guest" },
  initialCloudWorkspace = null,
}: PlannerWorkspaceProps) {
  const [cloudStatus, setCloudStatus] =
    useState<CloudPersistenceStatus>(initialCloudStatus);
  const [hasLoadedCloudWorkspace, setHasLoadedCloudWorkspace] = useState(
    initialCloudStatus.mode === "authenticated_ready" &&
      initialCloudWorkspace !== null
  );
  const [conflictDismissed, setConflictDismissed] = useState(false);
  const [isWhatIfOpen, setIsWhatIfOpen] = useState(false);
  const [isCheckingWhatIf, setIsCheckingWhatIf] = useState(false);
  const [whatIfState, setWhatIfState] = useState<{
    key: string;
    result: SimulationSuccess | null;
    errorMessage: string | null;
    validationErrors: ValidationIssue[];
  }>({
    key: "",
    result: null,
    errorMessage: null,
    validationErrors: [],
  });
  const whatIfRequestSeqRef = useRef(0);

  const isCloudReady =
    cloudStatus.mode === "authenticated_ready" && hasLoadedCloudWorkspace;
  const isPendingImport = cloudStatus.mode === "authenticated_pending_import";
  const isGuestMode = cloudStatus.mode === "guest";

  const [initial] = useState(() =>
    initialCloudStatus.mode === "authenticated_ready" &&
    initialCloudWorkspace !== null
      ? { workspace: initialCloudWorkspace, notice: null, hasStoredWorkspace: true }
      : readInitialWorkspace()
  );
  const [hasLocalGuestData] = useState(
    () => loadWorkspaceFromStorage().workspace !== null
  );
  const [showOnboarding, setShowOnboarding] = useState(() => {
    if (initialCloudStatus.mode === "guest") {
      return !initial.hasStoredWorkspace;
    }
    if (initialCloudStatus.mode === "authenticated_pending_import") {
      return !hasLocalGuestData;
    }
    return false;
  });
  const [workspace, setWorkspace] = useState<PlannerWorkspaceState>(
    initial.workspace
  );
  const [activeTab, setActiveTab] = useState<PlannerTab>("plan");
  const [resetKey, setResetKey] = useState(0);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [checkingInSessionId, setCheckingInSessionId] = useState<string | null>(
    null
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<ValidationIssue[]>(
    []
  );
  const [warnings, setWarnings] = useState<ValidationIssue[]>([]);
  const [statusNotice, setStatusNotice] = useState<string | null>(
    initial.notice
  );
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  function persistWorkspace(next: PlannerWorkspaceState): boolean {
    setWorkspace(next);
    // Only write to guest localStorage when in guest mode; never overwrite
    // guest localStorage with cloud state or pretend cloud writes succeeded.
    if (!isGuestMode) {
      return true;
    }
    const ok = saveWorkspaceToStorage(next);
    setStorageWarning(
      ok
        ? null
        : "Browser storage is unavailable or full. Changes remain active until you refresh."
    );
    return ok;
  }

  function handleLoadSampleWeek() {
    const sample = createSampleWeekWorkspace(
      getCurrentMondayIso(),
      getBrowserTimezone()
    );
    persistWorkspace(sample);
    setResetKey((k) => k + 1);
    setActiveTab("plan");
    setErrorMessage(null);
    setValidationErrors([]);
    setWarnings([]);
    setStatusNotice(
      "Loaded a discipline-neutral sample week. Click Generate Week Plan to calculate your schedule."
    );
  }

  async function handleSaveAvailability(
    nextAvailability: PlannerWorkspaceState["availability"]
  ) {
    if (isCloudReady) {
      setErrorMessage(null);
      setValidationErrors([]);
      setStatusNotice(null);
      try {
        const res = await saveAvailabilityAction({
          weekStartDate: workspace.weekStartDate,
          availability: nextAvailability,
        });
        if (!res.ok) {
          setErrorMessage(res.message);
          return;
        }
        setWorkspace({
          ...workspace,
          availability: res.data,
          needsRecalculation: true,
        });
        setWarnings([]);
        setStatusNotice(
          "Availability saved to your account. Click Regenerate Week Plan to update your schedule."
        );
      } catch {
        setErrorMessage(
          "Unable to save availability to your account. No changes were marked saved."
        );
      }
      return;
    }

    const nextWorkspace: PlannerWorkspaceState = {
      ...workspace,
      availability: nextAvailability,
      // Invalidate any previous schedule so outdated blocks are never shown as current
      schedule: null,
      history: null,
      needsRecalculation: true,
    };
    persistWorkspace(nextWorkspace);
    setErrorMessage(null);
    setValidationErrors([]);
    setWarnings([]);
    setStatusNotice(
      "Availability updated. Your previous schedule was cleared — click Generate Week Plan to calculate a fresh schedule."
    );
  }

  async function handleCommitmentsChange(
    nextCommitments: PlannerWorkspaceState["fixedCommitments"],
    nextWarnings: ValidationIssue[]
  ) {
    if (isCloudReady) {
      setErrorMessage(null);
      setValidationErrors([]);
      setStatusNotice(null);
      try {
        const res = await saveFixedCommitmentsAction({
          weekStartDate: workspace.weekStartDate,
          fixedCommitments: nextCommitments,
        });
        if (!res.ok) {
          setErrorMessage(res.message);
          return;
        }
        setWorkspace({
          ...workspace,
          fixedCommitments: res.data,
          needsRecalculation: true,
        });
        setWarnings(nextWarnings);
        setStatusNotice(
          "Fixed commitments saved to your account. Click Regenerate Week Plan to update your schedule."
        );
      } catch {
        setErrorMessage(
          "Unable to save fixed commitments to your account. No changes were marked saved."
        );
      }
      return;
    }

    const nextWorkspace: PlannerWorkspaceState = {
      ...workspace,
      fixedCommitments: nextCommitments,
      // Invalidate any previous schedule so outdated blocks are never shown as current
      schedule: null,
      history: null,
      needsRecalculation: true,
    };
    persistWorkspace(nextWorkspace);
    setErrorMessage(null);
    setValidationErrors([]);
    setWarnings(nextWarnings);
    setStatusNotice(
      "Fixed commitments updated. Your previous schedule was cleared — click Generate Week Plan to calculate a fresh schedule."
    );
  }

  async function handleActivitiesChange(
    nextActivities: PlannerWorkspaceState["activities"],
    nextProgress: PlannerWorkspaceState["progress"],
    nextPriorTotals: PlannerWorkspaceState["priorProgressTotals"]
  ) {
    if (isCloudReady) {
      setErrorMessage(null);
      setValidationErrors([]);
      setStatusNotice(null);
      try {
        const res = await saveActivitiesAction({
          weekStartDate: workspace.weekStartDate,
          activities: nextActivities,
          progress: nextProgress,
          priorProgressTotals: nextPriorTotals,
        });
        if (!res.ok) {
          setErrorMessage(res.message);
          return;
        }
        setWorkspace({
          ...workspace,
          activities: res.data.activities,
          progress: res.data.progress,
          priorProgressTotals: res.data.priorProgressTotals,
          needsRecalculation: true,
        });
        setWarnings([]);
        setStatusNotice(
          "Activities and progress saved to your account. Click Regenerate Week Plan to update your schedule."
        );
      } catch {
        setErrorMessage(
          "Unable to save activities to your account. No changes were marked saved."
        );
      }
      return;
    }

    const nextWorkspace: PlannerWorkspaceState = {
      ...workspace,
      activities: nextActivities,
      progress: nextProgress,
      priorProgressTotals: nextPriorTotals,
      // Invalidate previous schedule & history when activity constraints change
      schedule: null,
      history: null,
      needsRecalculation: true,
    };
    persistWorkspace(nextWorkspace);
    setErrorMessage(null);
    setValidationErrors([]);
    setWarnings([]);
    setStatusNotice(
      "Activities updated. Your previous schedule was cleared — click Generate Week Plan to calculate a fresh schedule."
    );
  }

  function handleRescueApplied(
    response: Extract<ApplyRescueResponse, { ok: true }>
  ) {
    if (isCloudReady && response.persistence !== "cloud") {
      setErrorMessage(
        "Your session expired before this rescue could be saved to your account. Sign in again to continue — your cloud plan was not changed."
      );
      return;
    }
    const hadPriorApplied = workspace.rescueEvents.some(
      (e) => e.status === "applied"
    );
    const nextWorkspace: PlannerWorkspaceState = {
      ...workspace,
      schedule: response.schedule,
      history: response.history,
      rescueEvents: response.rescueEvents,
      progress: response.progressUpdated ? response.progress : workspace.progress,
      cutoff: response.appliedCutoff,
      // Keep the original baseline cutoff when stacking Rescue B on top of Rescue A
      preRescueCutoff: hadPriorApplied
        ? workspace.preRescueCutoff ?? null
        : response.previousCutoff,
      needsRecalculation: false,
    };
    persistWorkspace(nextWorkspace);
    setErrorMessage(null);
    setValidationErrors([]);
    setActiveTab("plan");
    setStatusNotice(
      response.schedule.summary.isFullyFeasible
        ? `Week Rescue applied (schedule v${response.schedule.version}). ${
            response.persistence === "cloud"
              ? "Your adjusted plan is saved to your account."
              : "Your adjusted plan is active and saved locally."
          }`
        : `Week Rescue applied (schedule v${response.schedule.version}) with ${formatDuration(response.schedule.summary.totalShortfallMinutes)} remaining shortfall shown honestly.`
    );
  }

  async function handleRestore(direction: "undo" | "redo") {
    if (!workspace.schedule || !workspace.history || isRestoring || isGenerating) {
      return;
    }

    setIsRestoring(true);
    setErrorMessage(null);
    setValidationErrors([]);
    setStatusNotice(null);

    try {
      const action =
        direction === "undo" ? undoScheduleAction : redoScheduleAction;
      const response = await action({
        history: workspace.history,
        currentSchedule: workspace.schedule,
        inputs: {
          weekStartDate: workspace.weekStartDate,
          availability: workspace.availability,
          fixedCommitments: workspace.fixedCommitments,
          activities: workspace.activities,
          progress: workspace.progress,
          priorProgressTotals: workspace.priorProgressTotals,
          cutoff: workspace.cutoff,
          temporaryBlockedIntervals: workspace.temporaryBlockedIntervals,
          rescueEvents: workspace.rescueEvents,
        },
        expectedVersion: workspace.schedule.version,
        previousCutoff: workspace.preRescueCutoff ?? null,
      });

      if (!response || typeof response.ok !== "boolean") {
        setErrorMessage(
          "Received an unexpected response from the server. Your current workspace was left unchanged."
        );
        return;
      }

      if (!response.ok) {
        setErrorMessage(
          response.reason === "stale_constraints"
            ? `${response.message} Nothing was overwritten — click Regenerate Week Plan to calculate a fresh schedule.`
            : response.message
        );
        return;
      }

      if (isCloudReady && response.persistence !== "cloud") {
        setErrorMessage(
          "Your session expired before this change could be saved to your account. Sign in again to continue — your cloud plan was not changed."
        );
        return;
      }

      const nextWorkspace: PlannerWorkspaceState = {
        ...workspace,
        schedule: response.schedule,
        history: response.history,
        rescueEvents: response.rescueEvents,
        progress: response.progressUpdated
          ? response.progress
          : workspace.progress,
        cutoff: response.cutoffUpdated
          ? response.nextCutoff ?? undefined
          : workspace.cutoff,
        needsRecalculation: false,
      };
      persistWorkspace(nextWorkspace);
      setStatusNotice(
        direction === "undo"
          ? `Undid last change — restored earlier schedule as v${response.schedule.version}${
              response.persistence === "cloud" ? " (saved to your account)." : "."
            }`
          : `Re-applied change — schedule is now v${response.schedule.version}${
              response.persistence === "cloud" ? " (saved to your account)." : "."
            }`
      );
    } catch {
      setErrorMessage(
        `Unable to ${direction === "undo" ? "undo" : "re-apply"} right now. Your current workspace was left unchanged.`
      );
    } finally {
      setIsRestoring(false);
    }
  }

  async function handleCheckinSession(
    sessionId: string,
    newStatus: "completed" | "missed"
  ) {
    if (
      !workspace.schedule ||
      checkingInSessionId !== null ||
      isGenerating ||
      isRestoring
    ) {
      return;
    }

    setCheckingInSessionId(sessionId);
    setErrorMessage(null);
    setValidationErrors([]);
    setStatusNotice(null);

    try {
      const response = await markSessionStatusAction({
        currentSchedule: workspace.schedule,
        history: workspace.history,
        inputs: {
          weekStartDate: workspace.weekStartDate,
          availability: workspace.availability,
          fixedCommitments: workspace.fixedCommitments,
          activities: workspace.activities,
          progress: workspace.progress,
          priorProgressTotals: workspace.priorProgressTotals,
          cutoff: workspace.cutoff,
          temporaryBlockedIntervals: workspace.temporaryBlockedIntervals,
          rescueEvents: workspace.rescueEvents,
        },
        sessionId,
        newStatus,
        now: getLocalNowInTimezone(workspace.availability.timezone),
      });

      if (!response || typeof response.ok !== "boolean") {
        setErrorMessage(
          "Received an unexpected response while saving your check-in. Nothing was changed."
        );
        return;
      }

      if (!response.ok) {
        setErrorMessage(response.message);
        return;
      }

      if (isCloudReady && response.persistence !== "cloud") {
        setErrorMessage(
          "Your session expired before this check-in could be saved to your account. Sign in again to continue — your cloud plan was not changed."
        );
        return;
      }

      const nextWorkspace: PlannerWorkspaceState = {
        ...workspace,
        schedule: response.schedule,
        history: response.history,
        progress: response.progress,
        needsRecalculation: false,
      };
      persistWorkspace(nextWorkspace);
      setStatusNotice(
        newStatus === "completed"
          ? `Marked session Done${
              response.persistence === "cloud" ? " (saved to your account)" : ""
            } — your progress was updated and earlier Undo snapshots were cleared so newer progress stays safe.`
          : `Marked session Missed${
              response.persistence === "cloud" ? " (saved to your account)" : ""
            } — open Week Rescue anytime to reschedule it. Earlier Undo snapshots were cleared so newer progress stays safe.`
      );
    } catch {
      setErrorMessage(
        "Unable to save your check-in right now. Nothing was changed."
      );
    } finally {
      setCheckingInSessionId(null);
    }
  }

  async function handleGeneratePlan() {
    if (isGenerating) return;

    setIsGenerating(true);
    setErrorMessage(null);
    setValidationErrors([]);
    setStatusNotice(null);

    try {
      const nowInTz = getLocalNowInTimezone(workspace.availability.timezone);
      const effectiveCutoff = resolveEffectivePlanningCutoff({
        weekStartDate: workspace.weekStartDate,
        existingCutoff: workspace.cutoff,
        now: nowInTz,
      });
      const response = await planWeekAction({
        weekStartDate: workspace.weekStartDate,
        availability: workspace.availability,
        fixedCommitments: workspace.fixedCommitments,
        activities: workspace.activities,
        progress: workspace.progress,
        priorProgressTotals: workspace.priorProgressTotals,
        cutoff: effectiveCutoff,
        temporaryBlockedIntervals: workspace.temporaryBlockedIntervals,
        rescueEvents: workspace.rescueEvents,
        previousSchedule: workspace.schedule,
        previousHistory: workspace.history,
        now: { date: nowInTz.date, minute: nowInTz.minute },
        generatedBy: workspace.schedule ? "recalculate" : "initial_plan",
      });

      if (!response.ok) {
        setErrorMessage(response.message);
        setValidationErrors(response.validation?.errors ?? []);
        setWarnings(response.validation?.warnings ?? []);
        return;
      }

      if (isCloudReady && response.persistence !== "cloud") {
        setErrorMessage(
          "Your session expired before this schedule could be saved to your account. Sign in again to continue — your cloud plan was not changed."
        );
        return;
      }

      const nextCutoff = response.appliedCutoff ?? effectiveCutoff;
      const nextWorkspace: PlannerWorkspaceState = {
        ...workspace,
        schedule: response.schedule,
        history: response.history,
        cutoff: nextCutoff,
        preRescueCutoff: nextCutoff ?? null,
        needsRecalculation: false,
      };
      persistWorkspace(nextWorkspace);
      setWarnings(response.warnings);
      setActiveTab("plan");
      setStatusNotice(
        response.schedule.summary.isFullyFeasible
          ? `Schedule v${response.schedule.version} generated${
              response.persistence === "cloud"
                ? " and saved to your account"
                : ""
            } — all requested goals fit within your real availability.`
          : `Schedule v${response.schedule.version} generated${
              response.persistence === "cloud"
                ? " and saved to your account"
                : ""
            } with visible shortfalls. Nothing was overbooked.`
      );
    } catch {
      setErrorMessage(
        "Unable to reach the scheduling server. Please try again."
      );
    } finally {
      setIsGenerating(false);
    }
  }

  const whatIfVersionKey = `${workspace.schedule?.version ?? "none"}:${
    workspace.needsRecalculation ? "stale" : "fresh"
  }`;

  function handleClearWhatIfResult() {
    setWhatIfState({
      key: whatIfVersionKey,
      result: null,
      errorMessage: null,
      validationErrors: [],
    });
  }

  function handleOpenWhatIf() {
    if (!workspace.schedule || (!isGuestMode && !isCloudReady)) return;
    whatIfRequestSeqRef.current += 1;
    setIsCheckingWhatIf(false);
    handleClearWhatIfResult();
    setIsWhatIfOpen(true);
  }

  function handleCloseWhatIf() {
    if (isCheckingWhatIf) return;
    whatIfRequestSeqRef.current += 1;
    setIsWhatIfOpen(false);
    handleClearWhatIfResult();
  }

  async function handleCheckWhatIf(proposed: ProposedCommitment) {
    if (isCheckingWhatIf || !workspace.schedule) return;
    if (!isGuestMode && !isCloudReady) return;

    const reqId = whatIfRequestSeqRef.current + 1;
    whatIfRequestSeqRef.current = reqId;
    const reqKey = whatIfVersionKey;

    setIsCheckingWhatIf(true);
    setWhatIfState({
      key: reqKey,
      result: null,
      errorMessage: null,
      validationErrors: [],
    });

    try {
      if (isCloudReady) {
        const response = await simulateCommitmentAction({
          weekStartDate: workspace.weekStartDate,
          proposed,
          expectedVersion: workspace.schedule.version,
        });
        if (whatIfRequestSeqRef.current !== reqId) return;
        if (!response.ok) {
          setWhatIfState({
            key: reqKey,
            result: null,
            errorMessage: response.message,
            validationErrors: response.validation?.errors ?? [],
          });
          return;
        }
        setWhatIfState({
          key: reqKey,
          result: response.simulation,
          errorMessage: null,
          validationErrors: [],
        });
        return;
      }

      // Guest mode: pure browser-safe simulation with zero DB/network/storage writes.
      const nowInTz = getLocalNowInTimezone(workspace.availability.timezone);
      const guestResult = simulateCommitment({
        baselineSchedule: workspace.schedule,
        schedulerInput: {
          weekStartDate: workspace.weekStartDate,
          availability: workspace.availability,
          fixedCommitments: workspace.fixedCommitments,
          activities: workspace.activities,
          progress: workspace.progress,
          priorProgressTotals: workspace.priorProgressTotals,
          cutoff: workspace.cutoff,
          temporaryBlockedIntervals: workspace.temporaryBlockedIntervals,
        },
        rescueEvents: workspace.rescueEvents,
        proposed,
        now: { date: nowInTz.date, minute: nowInTz.minute },
        isBaselineStale: workspace.needsRecalculation,
      });
      if (whatIfRequestSeqRef.current !== reqId) return;
      if (!guestResult.ok) {
        setWhatIfState({
          key: reqKey,
          result: null,
          errorMessage:
            guestResult.validation.errors[0]?.message ??
            "This time couldn't be checked. Review the details and try again.",
          validationErrors: guestResult.validation.errors,
        });
        return;
      }
      setWhatIfState({
        key: reqKey,
        result: guestResult,
        errorMessage: null,
        validationErrors: [],
      });
    } catch {
      if (whatIfRequestSeqRef.current !== reqId) return;
      setWhatIfState({
        key: reqKey,
        result: null,
        errorMessage:
          "Unable to check this time right now. Please try again.",
        validationErrors: [],
      });
    } finally {
      if (whatIfRequestSeqRef.current === reqId) {
        setIsCheckingWhatIf(false);
      }
    }
  }

  const logicalCommitmentCount = new Set(
    workspace.fixedCommitments.map((c) =>
      c.overnightLink ? `overnight:${c.overnightLink.linkedOccurrenceId}` : c.id
    )
  ).size;

  const appliedRescueEvents = workspace.rescueEvents.filter(
    (e) => e.status === "applied"
  );

  const restDays = workspace.availability.dailyWindows
    .filter((d) => d.isPreferredRestDay)
    .map((d) => d.dayOfWeek);

  if (showOnboarding) {
    return (
      <FirstTimeSetup
        mode={isPendingImport ? "new_cloud" : "guest"}
        initialAuth={initialAuth}
        initialWorkspace={workspace}
        onPersistDraft={
          isPendingImport
            ? undefined
            : (nextDraft) => {
                setWorkspace(nextDraft);
                const ok = saveWorkspaceToStorage(nextDraft);
                setStorageWarning(
                  ok
                    ? null
                    : "Browser storage is unavailable or full. Changes remain active until you refresh."
                );
                return ok;
              }
        }
        onComplete={(completedWorkspace, nextStatus, notice) => {
          setShowOnboarding(false);
          if (nextStatus) {
            setWorkspace(completedWorkspace);
            setCloudStatus(nextStatus);
            setHasLoadedCloudWorkspace(true);
            setConflictDismissed(true);
          } else {
            setWorkspace(completedWorkspace);
            const ok = saveWorkspaceToStorage(completedWorkspace);
            setStorageWarning(
              ok
                ? null
                : "Browser storage is unavailable or full. Changes remain active until you refresh."
            );
          }
          setResetKey((k) => k + 1);
          setActiveTab("plan");
          setErrorMessage(null);
          setValidationErrors([]);
          setStatusNotice(
            notice ??
              "Setup complete — your first weekly plan is ready. You can edit everything anytime."
          );
        }}
        onUseSampleWeek={() => {
          setShowOnboarding(false);
          handleLoadSampleWeek();
        }}
        onSkipToPlanner={(starterWorkspace) => {
          setShowOnboarding(false);
          persistWorkspace(starterWorkspace);
          setResetKey((k) => k + 1);
          setActiveTab("plan");
          setStatusNotice(
            "Setup skipped — your starter workspace is ready. Add commitments and activities anytime."
          );
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F2F8F3] text-[#082D1C]">
      {/* Forest-Green Header matching the approved landing page */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#082D1C]/95 text-white backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="flex items-center gap-2.5 text-white focus:outline-none"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#86EFAC] text-[#082D1C] shadow-xs">
                <BrandMark className="h-[18px] w-[18px]" />
              </span>
              <span className="text-base font-semibold tracking-tight">
                TrueWeek
              </span>
            </Link>
            <span className="hidden text-white/25 sm:inline">/</span>
            <Link
              href="/"
              className="hidden rounded-full border border-white/15 bg-white/10 px-2.5 py-1 text-xs font-medium text-[#DCFCE7] transition-colors hover:bg-white/20 hover:text-white sm:inline-flex"
            >
              ← Home
            </Link>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <AccountNavControls
              variant="dark"
              initialAuth={initialAuth}
              signOutRedirectTo="/planner"
            />
            <button
              type="button"
              onClick={handleGeneratePlan}
              disabled={isGenerating}
              className="inline-flex h-9 items-center justify-center gap-2 rounded-full bg-white px-4 text-xs font-semibold text-[#082D1C] shadow-xs transition-colors hover:bg-[#DCFCE7] disabled:cursor-not-allowed disabled:opacity-60 sm:px-5 cursor-pointer"
            >
              {isGenerating ? (
                <>
                  <span
                    className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[#082D1C]/30 border-t-[#082D1C]"
                    aria-hidden="true"
                  />
                  Generating...
                </>
              ) : workspace.schedule ? (
                "Regenerate Plan"
              ) : (
                "Generate Plan"
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-7 sm:px-6 sm:py-8 lg:px-8">
        <div className="space-y-5">
            {/* Compact Week Heading & Sync Status */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#14532D]">
                  <CalendarIcon className="h-3.5 w-3.5" />
                  {formatWeekRange(workspace.weekStartDate)}
                </p>
                <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#082D1C] sm:text-3xl">
                  Your week
                </h1>
                <p className="mt-1 text-xs leading-relaxed text-[#3F5E4E] sm:text-sm">
                  {isCloudReady
                    ? "Synced to your account — edits and Week Rescue save automatically."
                    : isPendingImport
                      ? "Signed in — no cloud plan exists yet. Your local browser plan is safe."
                      : cloudStatus.mode === "auth_unavailable" ||
                          cloudStatus.mode === "cloud_error"
                        ? "Cloud sync is unavailable right now. Your local plan was left untouched."
                        : "Saved in this browser. Sign in anytime without losing your plan."}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={handleLoadSampleWeek}
                  disabled={isGenerating}
                  className="inline-flex h-8 items-center justify-center rounded-full border border-[#CFE3D6] bg-white px-3.5 font-semibold text-[#14532D] transition-colors hover:bg-[#E9F3EC] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                >
                  Load sample week
                </button>
                <span className="rounded-full border border-[#CFE3D6] bg-white px-3 py-1 font-medium text-[#3F5E4E]">
                  {logicalCommitmentCount} locked{" "}
                  {logicalCommitmentCount === 1 ? "class" : "classes & shifts"}
                </span>
                <span className="rounded-full border border-[#CFE3D6] bg-white px-3 py-1 font-medium text-[#3F5E4E]">
                  {workspace.activities.length}{" "}
                  {workspace.activities.length === 1 ? "goal" : "goals"}
                </span>
              </div>
            </div>

            {/* Cloud Persistence Status Banners & Import/Conflict Review */}
            {(isPendingImport ||
              (isCloudReady && hasLocalGuestData && !conflictDismissed)) && (
              <CloudImportConflictPanel
                cloudStatus={cloudStatus}
                onImported={(nextWorkspace, nextStatus, message) => {
                  setWorkspace(nextWorkspace);
                  setCloudStatus(nextStatus);
                  setHasLoadedCloudWorkspace(true);
                  setConflictDismissed(true);
                  setResetKey((k) => k + 1);
                  setErrorMessage(null);
                  setValidationErrors([]);
                  setStatusNotice(message);
                }}
                onDismissConflict={() => {
                  setConflictDismissed(true);
                  setStatusNotice(
                    "Kept your saved cloud plan. Your local browser copy remains untouched."
                  );
                }}
                onError={(msg) => setErrorMessage(msg)}
              />
            )}

            {(cloudStatus.mode === "auth_unavailable" ||
              cloudStatus.mode === "cloud_error") && (
              <div
                role="alert"
                className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-950"
              >
                <p className="font-semibold">Cloud connection unavailable</p>
                <p className="mt-1">{cloudStatus.message}</p>
                {cloudStatus.mode === "auth_unavailable" && (
                  <div className="mt-3 flex flex-col gap-2.5 border-t border-rose-200/80 pt-3 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-[11px] leading-relaxed text-rose-900">
                      Only this browser&apos;s session cookie will be cleared so
                      you can continue in guest mode. Your cloud planner data
                      will not be deleted or modified.
                    </p>
                    <SignOutButton
                      redirectTo="/planner"
                      label="Clear session and continue as guest"
                      pendingLabel="Clearing session..."
                      className="inline-flex h-9 shrink-0 items-center justify-center rounded-full border border-rose-300 bg-white px-4 text-xs font-semibold text-rose-950 shadow-2xs transition-colors hover:bg-rose-100"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Feedback Banners */}
            {errorMessage && (
              <div
                role="alert"
                className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-sm text-rose-950"
              >
                <p className="font-semibold">Could not generate schedule</p>
                <p className="mt-1 text-xs leading-relaxed text-rose-900">
                  {errorMessage}
                </p>
                {validationErrors.length > 0 && (
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-rose-900">
                    {validationErrors.map((err, idx) => (
                      <li key={`${err.code}-${err.field}-${idx}`}>
                        <span className="font-mono text-[11px] font-semibold">
                          {err.field}
                        </span>
                        : {err.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {statusNotice && !errorMessage && (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-2xl border border-[#BBF7D0] bg-[#ECFDF5] px-4 py-3 text-xs leading-relaxed text-[#14532D] sm:text-sm"
              >
                <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <p>{statusNotice}</p>
              </div>
            )}

            {storageWarning && (
              <div
                role="alert"
                className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950"
              >
                {storageWarning}
              </div>
            )}

            {/* Clean Primary Navigation with Recognisable Icons */}
            <div className="overflow-x-auto pb-1">
              <div
                role="tablist"
                aria-label="Planner sections"
                className="flex w-full justify-between gap-0.5 rounded-2xl border border-[#CFE3D6] bg-white p-1 shadow-[0_6px_22px_-18px_rgba(8,45,28,0.18)] sm:inline-flex sm:w-auto sm:justify-start sm:gap-1.5 sm:p-1.5"
              >
                {(
                  [
                    {
                      id: "plan",
                      label: "Plan",
                      mobileLabel: "Plan",
                      icon: <CalendarIcon className="h-3.5 w-3.5 shrink-0" />,
                    },
                    {
                      id: "availability",
                      label: "Availability",
                      mobileLabel: "Hours",
                      icon: <ClockIcon className="h-3.5 w-3.5 shrink-0" />,
                    },
                    {
                      id: "commitments",
                      label: "Fixed Commitments",
                      mobileLabel: "Fixed",
                      icon: <LockIcon className="h-3.5 w-3.5 shrink-0" />,
                      badge:
                        logicalCommitmentCount > 0
                          ? String(logicalCommitmentCount)
                          : undefined,
                    },
                    {
                      id: "activities",
                      label: "Activities",
                      mobileLabel: "Goals",
                      icon: <BookIcon className="h-3.5 w-3.5 shrink-0" />,
                      badge:
                        workspace.activities.length > 0
                          ? String(workspace.activities.length)
                          : undefined,
                    },
                    {
                      id: "rescue",
                      label: "Week Rescue",
                      mobileLabel: "Rescue",
                      icon: <UndoIcon className="h-3.5 w-3.5 shrink-0" />,
                      badge:
                        appliedRescueEvents.length > 0
                          ? `${appliedRescueEvents.length} active`
                          : undefined,
                      alertBadge: appliedRescueEvents.length > 0,
                    },
                  ] as const
                ).map((tab) => {
                  const selected = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setActiveTab(tab.id)}
                      className={`inline-flex flex-1 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl px-1.5 py-2 text-[11px] font-semibold transition-all sm:flex-none sm:gap-2 sm:px-4 sm:text-xs lg:text-sm cursor-pointer ${
                        selected
                          ? "bg-[#0B3622] text-white shadow-xs"
                          : "text-[#3F5E4E] hover:bg-[#E9F3EC] hover:text-[#082D1C]"
                      }`}
                    >
                      <span
                        className={`hidden min-[380px]:inline-flex ${
                          selected
                            ? "text-[#86EFAC]"
                            : "text-[#567565]"
                        }`}
                      >
                        {tab.icon}
                      </span>
                      <span className="sm:hidden">{tab.mobileLabel}</span>
                      <span className="hidden sm:inline">{tab.label}</span>
                      {"badge" in tab && tab.badge && (
                        <span
                          className={`hidden rounded-full px-2 py-0.5 text-[10px] font-semibold md:inline-flex ${
                            selected
                              ? "alertBadge" in tab && tab.alertBadge
                                ? "bg-amber-300 text-amber-950"
                                : "bg-[#86EFAC] text-[#052E16]"
                              : "alertBadge" in tab && tab.alertBadge
                                ? "bg-amber-100 text-amber-900"
                                : "bg-[#E9F3EC] text-[#14532D]"
                          }`}
                        >
                          {tab.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active Tab View */}
            {activeTab === "plan" && (
              <div className="space-y-5">
                <ScheduleHistoryControls
                  schedule={workspace.schedule}
                  history={workspace.history}
                  needsRecalculation={workspace.needsRecalculation}
                  isRestoring={isRestoring}
                  onUndo={() => handleRestore("undo")}
                  onRedo={() => handleRestore("redo")}
                  onOpenWhatIf={
                    workspace.schedule && (isGuestMode || isCloudReady)
                      ? handleOpenWhatIf
                      : undefined
                  }
                />

                {appliedRescueEvents.length > 0 && workspace.schedule && (
                  <div className="flex flex-col gap-2 rounded-2xl border border-amber-200 bg-amber-50/85 px-4 py-3 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="font-semibold">
                        Active Week Rescue ({appliedRescueEvents.length})
                      </p>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-amber-900">
                        {appliedRescueEvents[appliedRescueEvents.length - 1].triggerSummary}
                        {appliedRescueEvents[appliedRescueEvents.length - 1].blockedWindow
                          ? ` · Blocked ${
                              appliedRescueEvents[appliedRescueEvents.length - 1]
                                .blockedWindow!.date
                            } ${minutesToTimeLabel(
                              appliedRescueEvents[appliedRescueEvents.length - 1]
                                .blockedWindow!.timeRange.startMinute
                            )}–${minutesToTimeLabel(
                              appliedRescueEvents[appliedRescueEvents.length - 1]
                                .blockedWindow!.timeRange.endMinute
                            )}`
                          : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab("rescue")}
                      className="shrink-0 self-start rounded-full border border-amber-300 bg-white px-3.5 py-1.5 text-[11px] font-semibold text-amber-950 hover:bg-amber-100/50 sm:self-auto cursor-pointer"
                    >
                      View details
                    </button>
                  </div>
                )}

                {workspace.schedule && (
                  <WeekOverview
                    weekStartDate={workspace.weekStartDate}
                    schedule={workspace.schedule}
                    rescueEvents={workspace.rescueEvents}
                    onOpenRescue={() => setActiveTab("rescue")}
                    onOpenActivities={() => setActiveTab("activities")}
                  />
                )}

                {workspace.schedule ? (
                  <div className="space-y-5">
                    <WeeklyCalendar
                      weekStartDate={workspace.weekStartDate}
                      schedule={workspace.schedule}
                      fixedCommitments={workspace.fixedCommitments}
                      restDays={restDays}
                      cutoff={workspace.cutoff}
                      rescueEvents={workspace.rescueEvents}
                      isGenerating={isGenerating}
                      checkingInSessionId={checkingInSessionId}
                      onCheckinSession={handleCheckinSession}
                      onGenerate={handleGeneratePlan}
                      onLoadSample={handleLoadSampleWeek}
                    />
                    <PlanSummaryPanel
                      workspace={workspace}
                      warnings={warnings}
                      layout="grid"
                      onOpenRescue={() => setActiveTab("rescue")}
                    />
                  </div>
                ) : (
                  <div className="grid min-w-0 gap-6 lg:grid-cols-12">
                    <div className="min-w-0 lg:col-span-8 xl:col-span-9">
                      <WeeklyCalendar
                        weekStartDate={workspace.weekStartDate}
                        schedule={workspace.schedule}
                        fixedCommitments={workspace.fixedCommitments}
                        restDays={restDays}
                        cutoff={workspace.cutoff}
                        rescueEvents={workspace.rescueEvents}
                        isGenerating={isGenerating}
                        checkingInSessionId={checkingInSessionId}
                        onCheckinSession={handleCheckinSession}
                        onGenerate={handleGeneratePlan}
                        onLoadSample={handleLoadSampleWeek}
                      />
                    </div>
                    <aside className="min-w-0 lg:col-span-4 xl:col-span-3">
                      <PlanSummaryPanel
                        workspace={workspace}
                        warnings={warnings}
                        onOpenRescue={() => setActiveTab("rescue")}
                      />
                    </aside>
                  </div>
                )}
              </div>
            )}

            {activeTab === "availability" && (
              <AvailabilityEditor
                key={`avail-${resetKey}`}
                availability={workspace.availability}
                weekStartDate={workspace.weekStartDate}
                onSave={handleSaveAvailability}
              />
            )}

            {activeTab === "commitments" && (
              <FixedCommitmentManager
                key={`fix-${resetKey}`}
                commitments={workspace.fixedCommitments}
                weekStartDate={workspace.weekStartDate}
                onChange={handleCommitmentsChange}
              />
            )}

            {activeTab === "activities" && (
              <ActivityManager
                key={`act-${resetKey}`}
                activities={workspace.activities}
                progress={workspace.progress}
                priorProgressTotals={workspace.priorProgressTotals}
                weekStartDate={workspace.weekStartDate}
                onChange={handleActivitiesChange}
              />
            )}

            {activeTab === "rescue" && (
              <WeekRescuePanel
                key={`rsc-${resetKey}`}
                workspace={workspace}
                onApplied={handleRescueApplied}
                onGoToPlan={() => setActiveTab("plan")}
              />
            )}
        </div>
      </main>

      {isWhatIfOpen &&
        workspace.schedule &&
        (isGuestMode || isCloudReady) && (
          <WhatIfModal
            weekStartDate={workspace.weekStartDate}
            timezone={workspace.availability.timezone}
            needsRecalculation={workspace.needsRecalculation}
            isChecking={isCheckingWhatIf}
            result={
              whatIfState.key === whatIfVersionKey ? whatIfState.result : null
            }
            errorMessage={
              whatIfState.key === whatIfVersionKey
                ? whatIfState.errorMessage
                : null
            }
            validationErrors={
              whatIfState.key === whatIfVersionKey
                ? whatIfState.validationErrors
                : []
            }
            onCheck={handleCheckWhatIf}
            onClearResult={handleClearWhatIfResult}
            onClose={handleCloseWhatIf}
          />
        )}
    </div>
  );
}
