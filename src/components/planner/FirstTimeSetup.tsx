"use client";

import Link from "next/link";
import { useState } from "react";
import { importGuestPlanAction, planWeekAction } from "@/app/planner/actions";
import AccountNavControls from "@/components/auth/AccountNavControls";
import { BrandMark, CalendarIcon, CheckCircleIcon } from "@/components/Icons";
import type { ServerAuthState } from "@/lib/auth/validation";
import {
  getLocalNowInTimezone,
  resolveEffectivePlanningCutoff,
} from "@/lib/planner/session-status";
import type {
  CloudPersistenceStatus,
  PlannerWorkspaceState,
  ValidationIssue,
} from "@/lib/planner/types";
import ActivityManager from "./ActivityManager";
import AvailabilityEditor from "./AvailabilityEditor";
import FixedCommitmentManager from "./FixedCommitmentManager";
import WeeklyCalendar from "./WeeklyCalendar";

type SetupStep = 0 | 1 | 2 | 3 | 4;

const STEP_META: { step: Exclude<SetupStep, 0>; label: string; short: string }[] = [
  { step: 1, label: "Weekly Availability", short: "Availability" },
  { step: 2, label: "Fixed Commitments", short: "Commitments" },
  { step: 3, label: "Goals & Activities", short: "Activities" },
  { step: 4, label: "Generate First Plan", short: "First Plan" },
];

interface FirstTimeSetupProps {
  mode: "guest" | "new_cloud";
  initialAuth?: ServerAuthState;
  initialWorkspace: PlannerWorkspaceState;
  /**
   * Called in guest mode whenever setup state changes (availability saved,
   * commitments/activities changed, or first schedule generated) so refreshing
   * never wipes completed work. Never passed in `new_cloud` mode.
   */
  onPersistDraft?: (workspace: PlannerWorkspaceState) => boolean;
  onComplete: (
    workspace: PlannerWorkspaceState,
    cloudStatus?: Extract<CloudPersistenceStatus, { mode: "authenticated_ready" }>,
    notice?: string
  ) => void;
  onUseSampleWeek: () => void;
  onSkipToPlanner: (workspace: PlannerWorkspaceState) => void;
}

export default function FirstTimeSetup({
  mode,
  initialAuth,
  initialWorkspace,
  onPersistDraft,
  onComplete,
  onUseSampleWeek,
  onSkipToPlanner,
}: FirstTimeSetupProps) {
  const [step, setStep] = useState<SetupStep>(0);
  const [draft, setDraft] = useState<PlannerWorkspaceState>(initialWorkspace);
  const [availabilitySavedNotice, setAvailabilitySavedNotice] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isFinishing, setIsFinishing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<ValidationIssue[]>([]);
  const [nextCloudStatus, setNextCloudStatus] = useState<
    Extract<CloudPersistenceStatus, { mode: "authenticated_ready" }> | undefined
  >(undefined);

  const logicalCommitmentCount = new Set(
    draft.fixedCommitments.map((c) =>
      c.overnightLink ? `overnight:${c.overnightLink.linkedOccurrenceId}` : c.id
    )
  ).size;

  const restDays = draft.availability.dailyWindows
    .filter((d) => d.isPreferredRestDay)
    .map((d) => d.dayOfWeek);

  const usableDayCount = draft.availability.dailyWindows.filter(
    (d) => d.usableWindows.length > 0
  ).length;

  function applyGuestDraft(next: PlannerWorkspaceState) {
    setDraft(next);
    if (mode === "guest" && onPersistDraft) {
      const ok = onPersistDraft(next);
      if (!ok) {
        setErrorMessage(
          "Browser storage is unavailable or full. Your changes remain active until you refresh."
        );
      }
    }
  }

  async function handleGenerateFirstPlan() {
    if (isGenerating) return;

    setIsGenerating(true);
    setErrorMessage(null);
    setValidationErrors([]);

    try {
      if (mode === "new_cloud") {
        let baseWorkspace = draft;
        let readyStatus = nextCloudStatus;

        if (!readyStatus) {
          // Initialize the user's brand-new cloud workspace safely (import_if_empty
          // never overwrites existing cloud data).
          const initRes = await importGuestPlanAction({
            workspace: {
              ...draft,
              schedule: null,
              history: null,
              needsRecalculation: true,
            },
            mode: "import_if_empty",
          });

          if (!initRes.ok) {
            setErrorMessage(initRes.message);
            setValidationErrors(initRes.preview?.errors ?? []);
            return;
          }

          baseWorkspace = initRes.workspace;
          readyStatus = initRes.cloudStatus;
          setDraft(baseWorkspace);
          setNextCloudStatus(readyStatus);
        }

        const cloudNow = getLocalNowInTimezone(baseWorkspace.availability.timezone);
        const cloudCutoff = resolveEffectivePlanningCutoff({
          weekStartDate: baseWorkspace.weekStartDate,
          existingCutoff: baseWorkspace.cutoff,
          now: cloudNow,
        });
        const planRes = await planWeekAction({
          weekStartDate: baseWorkspace.weekStartDate,
          availability: baseWorkspace.availability,
          fixedCommitments: baseWorkspace.fixedCommitments,
          activities: baseWorkspace.activities,
          progress: baseWorkspace.progress,
          priorProgressTotals: baseWorkspace.priorProgressTotals,
          cutoff: cloudCutoff,
          temporaryBlockedIntervals: baseWorkspace.temporaryBlockedIntervals,
          rescueEvents: baseWorkspace.rescueEvents,
          previousSchedule: null,
          previousHistory: null,
          now: { date: cloudNow.date, minute: cloudNow.minute },
          generatedBy: "initial_plan",
        });

        if (!planRes.ok) {
          setErrorMessage(planRes.message);
          setValidationErrors(planRes.validation?.errors ?? []);
          return;
        }

        const finalCloudCutoff = planRes.appliedCutoff ?? cloudCutoff;
        const completedWorkspace: PlannerWorkspaceState = {
          ...baseWorkspace,
          schedule: planRes.schedule,
          history: planRes.history,
          cutoff: finalCloudCutoff,
          preRescueCutoff: finalCloudCutoff ?? null,
          needsRecalculation: false,
        };
        setDraft(completedWorkspace);
        setNextCloudStatus({
          mode: "authenticated_ready",
          weekStartDate: completedWorkspace.weekStartDate,
          hasSchedule: true,
          version: planRes.schedule.version,
        });
        return;
      }

      // Guest mode: generate deterministically with zero DB access.
      const guestNow = getLocalNowInTimezone(draft.availability.timezone);
      const guestCutoff = resolveEffectivePlanningCutoff({
        weekStartDate: draft.weekStartDate,
        existingCutoff: draft.cutoff,
        now: guestNow,
      });
      const res = await planWeekAction({
        weekStartDate: draft.weekStartDate,
        availability: draft.availability,
        fixedCommitments: draft.fixedCommitments,
        activities: draft.activities,
        progress: draft.progress,
        priorProgressTotals: draft.priorProgressTotals,
        cutoff: guestCutoff,
        temporaryBlockedIntervals: draft.temporaryBlockedIntervals,
        rescueEvents: draft.rescueEvents,
        previousSchedule: null,
        previousHistory: null,
        now: { date: guestNow.date, minute: guestNow.minute },
        generatedBy: "initial_plan",
      });

      if (!res.ok) {
        setErrorMessage(res.message);
        setValidationErrors(res.validation?.errors ?? []);
        return;
      }

      const finalGuestCutoff = res.appliedCutoff ?? guestCutoff;
      const completedGuestWorkspace: PlannerWorkspaceState = {
        ...draft,
        schedule: res.schedule,
        history: res.history,
        cutoff: finalGuestCutoff,
        preRescueCutoff: finalGuestCutoff ?? null,
        needsRecalculation: false,
      };
      setDraft(completedGuestWorkspace);
      if (onPersistDraft) {
        const ok = onPersistDraft(completedGuestWorkspace);
        if (!ok) {
          setErrorMessage(
            "Schedule generated, but browser storage is unavailable or full so it may not survive a refresh."
          );
        }
      }
    } catch {
      setErrorMessage(
        "Unable to generate your first schedule right now. Your setup details are still saved here — please try again."
      );
    } finally {
      setIsGenerating(false);
    }
  }

  async function handleSkipAll() {
    if (isFinishing) return;
    setErrorMessage(null);

    if (mode === "new_cloud") {
      setIsFinishing(true);
      try {
        const initRes = await importGuestPlanAction({
          workspace: {
            ...draft,
            schedule: null,
            history: null,
            needsRecalculation: true,
          },
          mode: "import_if_empty",
        });
        if (!initRes.ok) {
          setErrorMessage(initRes.message);
          return;
        }
        onComplete(
          initRes.workspace,
          initRes.cloudStatus,
          "Setup skipped — your starter workspace is saved to your account. You can edit everything anytime."
        );
      } catch {
        setErrorMessage(
          "Could not save your starter workspace right now. Please try again."
        );
      } finally {
        setIsFinishing(false);
      }
      return;
    }

    onSkipToPlanner(draft);
  }

  return (
    <div className="min-h-screen bg-[#F2F8F3] text-[#082D1C]">
      {/* Forest-Green Header */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#082D1C]/95 text-white backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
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
              Quick Setup
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <AccountNavControls
              variant="dark"
              initialAuth={initialAuth}
              signOutRedirectTo="/planner"
            />
            {mode === "guest" && (
              <button
                type="button"
                onClick={onUseSampleWeek}
                className="hidden h-9 items-center justify-center rounded-full border border-white/20 bg-white/10 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-white/20 sm:inline-flex cursor-pointer"
              >
                Use sample week
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
        {/* Welcome Screen (Step 0) */}
        {step === 0 && (
          <section className="mx-auto max-w-3xl overflow-hidden rounded-3xl border border-[#CFE3D6] bg-white shadow-[0_18px_50px_-30px_rgba(8,45,28,0.28)]">
            <div className="bg-gradient-to-br from-[#082D1C] via-[#0D3E27] to-[#14532D] px-6 py-8 text-white sm:px-10 sm:py-10">
              <p className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3.5 py-1 text-xs font-medium text-[#DCFCE7]">
                <span className="h-2 w-2 rounded-full bg-[#86EFAC]" />
                Make room for what matters.
              </p>
              <h1 className="mt-5 text-3xl font-semibold leading-tight tracking-tight text-white sm:text-4xl">
                Let’s build your first{" "}
                <span className="text-[#86EFAC]">realistic week.</span>
              </h1>
              <p className="mt-3 max-w-xl text-sm leading-6 text-[#D1E7DA] sm:text-base sm:leading-7">
                Four short, optional steps for students in any subject. Keep
                classes locked, add your goals, and see your plan right away.
              </p>
              <p className="mt-3 text-xs leading-relaxed text-[#A7D3BA]">
                {mode === "new_cloud"
                  ? "Signed in — your setup saves directly to your account."
                  : "Guest mode — saves locally in this browser. Sign in later without losing your plan."}
              </p>
            </div>
            <div className="p-6 sm:p-10">

            {errorMessage && (
              <div
                role="alert"
                className="mt-5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-950"
              >
                {errorMessage}
              </div>
            )}

            <ol className="mt-7 grid gap-3 sm:grid-cols-2">
              {STEP_META.map((item) => (
                <li
                  key={item.step}
                  className="flex items-start gap-3 rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-4"
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#14532D]/10 text-xs font-semibold text-[#14532D]">
                    {item.step}
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-[#18181B]">
                      {item.label}
                    </p>
                    <p className="mt-0.5 text-xs text-[#57534E]">
                      {item.step === 1 &&
                        "Pick the hours you’re free and mark rest days."}
                      {item.step === 2 &&
                        "Optional: add classes, labs, shifts, or meetings."}
                      {item.step === 3 &&
                        "Optional: add coursework, projects, or personal goals."}
                      {item.step === 4 &&
                        "Preview your balanced weekly schedule right away."}
                    </p>
                  </div>
                </li>
              ))}
            </ol>

            <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <button
                type="button"
                onClick={() => {
                  setErrorMessage(null);
                  setStep(1);
                }}
                className="inline-flex h-12 items-center justify-center rounded-full bg-[#14532D] px-7 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#0B3622] cursor-pointer"
              >
                Start Guided Setup
              </button>
              {mode === "guest" && (
                <button
                  type="button"
                  onClick={onUseSampleWeek}
                  className="inline-flex h-12 items-center justify-center rounded-full border border-[#CFE3D6] bg-[#F6FBF7] px-5 text-sm font-semibold text-[#082D1C] transition-colors hover:bg-[#E9F3EC] cursor-pointer"
                >
                  Try with sample week
                </button>
              )}
              <button
                type="button"
                onClick={handleSkipAll}
                disabled={isFinishing}
                className="inline-flex h-12 items-center justify-center rounded-full px-4 text-xs font-semibold text-[#567565] underline-offset-2 transition-colors hover:text-[#082D1C] hover:underline disabled:opacity-60 cursor-pointer"
              >
                {isFinishing ? "Opening planner..." : "Skip setup for now"}
              </button>
            </div>
            </div>
          </section>
        )}

        {/* Guided Steps 1–4 */}
        {step !== 0 && (
          <div className="space-y-6">
            {/* Progress Stepper */}
            <nav aria-label="Setup progress" className="rounded-2xl border border-[#CFE3D6] bg-white p-4 shadow-[0_6px_22px_-18px_rgba(8,45,28,0.16)]">
              <div className="flex items-center justify-between gap-2 text-xs text-[#567565]">
                <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#14532D]">
                  Step {step} of 4
                </span>
                <span>{STEP_META[step - 1].label}</span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {STEP_META.map((item) => {
                  const isCurrent = step === item.step;
                  const isDone = step > item.step || (item.step === 4 && draft.schedule !== null);
                  return (
                    <button
                      key={item.step}
                      type="button"
                      onClick={() => {
                        setErrorMessage(null);
                        setStep(item.step);
                      }}
                      className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors cursor-pointer ${
                        isCurrent
                          ? "border-[#0B3622] bg-[#0B3622] text-white"
                          : isDone
                            ? "border-[#BBF7D0] bg-[#ECFDF5] text-[#14532D] hover:bg-[#DCFCE7]"
                            : "border-[#DCECE1] bg-[#F6FBF7] text-[#3F5E4E] hover:bg-[#E9F3EC]"
                      }`}
                    >
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] ${
                          isCurrent
                            ? "bg-[#86EFAC] text-[#052E16]"
                            : isDone
                              ? "bg-[#14532D] text-white"
                              : "bg-[#DCECE1] text-[#3F5E4E]"
                        }`}
                      >
                        {isDone && !isCurrent ? "✓" : item.step}
                      </span>
                      <span className="truncate">{item.short}</span>
                    </button>
                  );
                })}
              </div>
            </nav>

            {errorMessage && (
              <div
                role="alert"
                className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-sm text-rose-950"
              >
                <p className="font-semibold">Could not complete this step</p>
                <p className="mt-1 text-xs leading-relaxed text-rose-900">
                  {errorMessage}
                </p>
                {validationErrors.length > 0 && (
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-rose-900">
                    {validationErrors.map((err, idx) => (
                      <li key={`${err.code}-${idx}`}>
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

            {/* Step 1: Weekly Availability */}
            {step === 1 && (
              <section className="space-y-4">
                <div className="rounded-2xl border border-[#CFE3D6] bg-white p-5">
                  <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-[#14532D]">
                    Step 1 · Weekly Availability
                  </p>
                  <h2 className="mt-1 text-xl font-semibold text-[#082D1C]">
                    When are you generally free?
                  </h2>
                  <p className="mt-1 text-sm leading-6 text-[#3F5E4E]">
                    We started you with sensible hours (8 AM–9 PM Mon–Sat,
                    Sunday rest-first). Edit anything below and save, or press
                    Continue to keep these defaults.
                  </p>
                  {availabilitySavedNotice && (
                    <p
                      role="status"
                      className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-[#BBF7D0] bg-[#ECFDF5] px-3 py-1 text-xs font-medium text-[#14532D]"
                    >
                      <CheckCircleIcon className="h-3.5 w-3.5" />
                      Availability updated
                    </p>
                  )}
                </div>

                <AvailabilityEditor
                  availability={draft.availability}
                  weekStartDate={draft.weekStartDate}
                  onSave={(nextAvailability) => {
                    applyGuestDraft({
                      ...draft,
                      availability: nextAvailability,
                      schedule: null,
                      history: null,
                      needsRecalculation: true,
                    });
                    setAvailabilitySavedNotice(true);
                  }}
                />
              </section>
            )}

            {/* Step 2: Fixed Commitments */}
            {step === 2 && (
              <section className="space-y-4">
                <div className="rounded-2xl border border-[#CFE3D6] bg-white p-5">
                  <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-[#14532D]">
                    Step 2 · Optional
                  </p>
                  <h2 className="mt-1 text-xl font-semibold text-[#082D1C]">
                    Add fixed commitments that never move
                  </h2>
                  <p className="mt-1 text-sm leading-6 text-[#3F5E4E]">
                    Lectures, labs, work shifts, rehearsals, or appointments.
                    TrueWeek keeps these locked — or skip this step and add them
                    later.
                  </p>
                </div>

                <FixedCommitmentManager
                  commitments={draft.fixedCommitments}
                  weekStartDate={draft.weekStartDate}
                  onChange={(nextCommitments) => {
                    applyGuestDraft({
                      ...draft,
                      fixedCommitments: nextCommitments,
                      schedule: null,
                      history: null,
                      needsRecalculation: true,
                    });
                  }}
                />
              </section>
            )}

            {/* Step 3: Goals & Activities */}
            {step === 3 && (
              <section className="space-y-4">
                <div className="rounded-2xl border border-[#CFE3D6] bg-white p-5">
                  <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-[#14532D]">
                    Step 3 · Optional
                  </p>
                  <h2 className="mt-1 text-xl font-semibold text-[#082D1C]">
                    Add your goals and activities
                  </h2>
                  <p className="mt-1 text-sm leading-6 text-[#3F5E4E]">
                    Coursework, exam prep, research papers, presentations,
                    internships, sports, or personal projects. Skip for now and
                    add them anytime from the planner.
                  </p>
                </div>

                <ActivityManager
                  activities={draft.activities}
                  progress={draft.progress}
                  priorProgressTotals={draft.priorProgressTotals}
                  weekStartDate={draft.weekStartDate}
                  onChange={(nextActivities, nextProgress, nextPriorTotals) => {
                    applyGuestDraft({
                      ...draft,
                      activities: nextActivities,
                      progress: nextProgress,
                      priorProgressTotals: nextPriorTotals,
                      schedule: null,
                      history: null,
                      needsRecalculation: true,
                    });
                  }}
                />
              </section>
            )}

            {/* Step 4: Generate First Plan */}
            {step === 4 && (
              <section className="space-y-5">
                <div className="rounded-3xl border border-[#CFE3D6] bg-white p-6 shadow-[0_8px_28px_-22px_rgba(8,45,28,0.16)]">
                  <p className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-[#14532D]">
                    <CalendarIcon className="h-3.5 w-3.5" />
                    Step 4 · Week starting {draft.weekStartDate}
                  </p>
                  <h2 className="mt-1.5 text-2xl font-semibold text-[#082D1C]">
                    {draft.schedule
                      ? "Your first weekly plan is ready"
                      : "Create your first weekly plan"}
                  </h2>
                  <p className="mt-1.5 text-sm leading-6 text-[#3F5E4E]">
                    {draft.schedule
                      ? "Everything is set! You can edit your hours, fixed classes, goals, or run Week Rescue anytime."
                      : "Check your quick summary below and build your balanced week."}
                  </p>

                  <div className="mt-5 grid gap-3 sm:grid-cols-3">
                    <div className="rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-4">
                      <p className="font-mono text-[11px] uppercase tracking-wider text-[#567565]">
                        Availability
                      </p>
                      <p className="mt-1 text-base font-semibold text-[#082D1C]">
                        {usableDayCount} days · {draft.availability.timezone}
                      </p>
                      <p className="mt-0.5 text-xs text-[#3F5E4E]">
                        {restDays.length} rest{" "}
                        {restDays.length === 1 ? "day" : "days"}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-[#082D1C] bg-[#0B3622] p-4 text-white">
                      <p className="font-mono text-[11px] uppercase tracking-wider text-[#86EFAC]">
                        Fixed Commitments
                      </p>
                      <p className="mt-1 text-base font-semibold text-white">
                        {logicalCommitmentCount} added
                      </p>
                      <p className="mt-0.5 text-xs text-[#CBE5D6]">
                        Locked &amp; never moved
                      </p>
                    </div>
                    <div className="rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-4">
                      <p className="font-mono text-[11px] uppercase tracking-wider text-[#567565]">
                        Activities &amp; Goals
                      </p>
                      <p className="mt-1 text-base font-semibold text-[#18181B]">
                        {draft.activities.length} added
                      </p>
                      <p className="mt-0.5 text-xs text-[#57534E]">
                        Easy to update later
                      </p>
                    </div>
                  </div>

                  {!draft.schedule ? (
                    <div className="mt-6 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={handleGenerateFirstPlan}
                        disabled={isGenerating}
                        className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#14532D] px-6 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#166534] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                      >
                        {isGenerating ? (
                          <>
                            <span
                              className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
                              aria-hidden="true"
                            />
                            Generating your week...
                          </>
                        ) : (
                          "Generate First Plan"
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={handleSkipAll}
                        disabled={isFinishing}
                        className="inline-flex h-11 items-center justify-center rounded-xl border border-[#CFE3D6] bg-white px-5 text-xs font-semibold text-[#44403C] hover:bg-[#E9F3EC] cursor-pointer"
                      >
                        {isFinishing ? "Opening..." : "Open planner without generating"}
                      </button>
                    </div>
                  ) : (
                    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/75 px-4 py-3">
                      <p className="inline-flex items-center gap-2 text-xs font-medium text-[#14532D] sm:text-sm">
                        <CheckCircleIcon className="h-4 w-4 shrink-0" />
                        {draft.schedule.summary.isFullyFeasible
                          ? `Schedule v${draft.schedule.version} generated — everything fits within your available time.`
                          : `Schedule v${draft.schedule.version} generated with visible shortfalls shown honestly.`}
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          onComplete(
                            draft,
                            nextCloudStatus,
                            mode === "new_cloud"
                              ? "Setup complete — your first weekly plan is saved to your account. Edit anything anytime from the tabs below."
                              : "Setup complete — your first weekly plan is saved locally in this browser. Edit anything anytime from the tabs below."
                          )
                        }
                        className="inline-flex h-10 shrink-0 items-center justify-center rounded-xl bg-[#14532D] px-5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#166534] cursor-pointer"
                      >
                        Open My Planner
                      </button>
                    </div>
                  )}
                </div>

                {draft.schedule && (
                  <WeeklyCalendar
                    weekStartDate={draft.weekStartDate}
                    schedule={draft.schedule}
                    fixedCommitments={draft.fixedCommitments}
                    restDays={restDays}
                    isGenerating={false}
                    onGenerate={() => {}}
                  />
                )}
              </section>
            )}

            {/* Back / Skip / Continue Footer Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#CFE3D6] pt-5">
              <button
                type="button"
                onClick={() => {
                  setErrorMessage(null);
                  setStep((prev) => (prev > 0 ? ((prev - 1) as SetupStep) : 0));
                }}
                className="inline-flex h-10 items-center justify-center rounded-xl border border-[#CFE3D6] bg-white px-4 text-xs font-semibold text-[#18181B] transition-colors hover:bg-[#E9F3EC] cursor-pointer"
              >
                ← Back
              </button>

              <div className="flex flex-wrap items-center gap-2.5">
                {(step === 2 || step === 3) && (
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMessage(null);
                      setStep((prev) => ((prev + 1) as SetupStep));
                    }}
                    className="inline-flex h-10 items-center justify-center rounded-xl border border-[#CFE3D6] bg-white px-4 text-xs font-semibold text-[#57534E] transition-colors hover:bg-[#E9F3EC] hover:text-[#18181B] cursor-pointer"
                  >
                    Skip for now
                  </button>
                )}

                {step < 4 && (
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMessage(null);
                      setStep((prev) => ((prev + 1) as SetupStep));
                    }}
                    className="inline-flex h-10 items-center justify-center rounded-xl bg-[#14532D] px-5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#166534] cursor-pointer"
                  >
                    Continue →
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
