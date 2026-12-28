"use client";

import Link from "next/link";
import { useState } from "react";
import {
  BookIcon,
  BriefcaseIcon,
  HeartIcon,
  LockIcon,
  RocketIcon,
  UndoIcon,
} from "@/components/Icons";

type Category = "fixed" | "coursework" | "assignment" | "club" | "personal";

interface ScheduleBlock {
  id: string;
  day: number; // 0 = Mon .. 6 = Sun
  label: string;
  time: string;
  category: Category;
  fixed?: boolean;
  meta?: string;
  changed?: "reduced" | "added";
}

interface TargetRow {
  id: string;
  title: string;
  category: Category;
  preference: "Fixed" | "Flexible" | "Minimum";
  currentLabel: string;
  goalLabel: string;
  percent: number;
  note: string;
}

const DAYS = [
  { short: "Mon", date: "12" },
  { short: "Tue", date: "13" },
  { short: "Wed", date: "14" },
  { short: "Thu", date: "15" },
  { short: "Fri", date: "16" },
  { short: "Sat", date: "17" },
  { short: "Sun", date: "18" },
];

const FIXED_COMMITMENTS: ScheduleBlock[] = [
  { id: "mon-econ", day: 0, label: "Economics", time: "9–11 AM", category: "fixed", fixed: true },
  { id: "tue-shift", day: 1, label: "Library Shift", time: "2–5 PM", category: "fixed", fixed: true },
  { id: "wed-econ", day: 2, label: "Economics", time: "9–11 AM", category: "fixed", fixed: true },
  { id: "thu-shift", day: 3, label: "Library Shift", time: "2–5 PM", category: "fixed", fixed: true },
  { id: "fri-sem", day: 4, label: "Seminar", time: "10–11 AM", category: "fixed", fixed: true },
];

const ORIGINAL_FLEXIBLE: ScheduleBlock[] = [
  { id: "mon-read", day: 0, label: "Readings", time: "12–1:30", category: "coursework", meta: "2 ch" },
  { id: "mon-run", day: 0, label: "Run", time: "8–8:45", category: "personal" },
  { id: "tue-essay", day: 1, label: "Policy Essay", time: "10–12", category: "assignment", meta: "2h" },
  { id: "tue-debate", day: 1, label: "Debate Club", time: "6–7:30", category: "club", meta: "1.5h" },
  { id: "wed-essay", day: 2, label: "Policy Essay", time: "1–3", category: "assignment", meta: "missed" },
  { id: "wed-read", day: 2, label: "Readings", time: "4–5:30", category: "coursework", meta: "2 ch" },
  { id: "thu-run", day: 3, label: "Run", time: "8–8:45", category: "personal" },
  { id: "thu-debate", day: 3, label: "Debate Club", time: "6–7:30", category: "club", meta: "1.5h" },
  { id: "fri-essay", day: 4, label: "Policy Essay", time: "1–3", category: "assignment", meta: "due Fri" },
  { id: "sat-rest", day: 5, label: "Hobby", time: "11–12", category: "personal" },
  { id: "sun-rest", day: 6, label: "Rest", time: "11–1", category: "personal" },
];

const RESCUED_FLEXIBLE: ScheduleBlock[] = [
  { id: "mon-read", day: 0, label: "Readings", time: "12–1:30", category: "coursework", meta: "2 ch" },
  { id: "mon-run", day: 0, label: "Run", time: "8–8:45", category: "personal" },
  { id: "tue-essay", day: 1, label: "Policy Essay", time: "10–12", category: "assignment", meta: "2h" },
  { id: "tue-debate", day: 1, label: "Debate Club", time: "6–7", category: "club", meta: "trimmed", changed: "reduced" },
  { id: "wed-essay-rec", day: 2, label: "Policy Essay", time: "4–6", category: "assignment", meta: "moved", changed: "added" },
  { id: "thu-read", day: 3, label: "Readings", time: "10–10:45", category: "coursework", meta: "min kept", changed: "reduced" },
  { id: "thu-run", day: 3, label: "Run", time: "8–8:45", category: "personal" },
  { id: "thu-debate", day: 3, label: "Debate Club", time: "6–7", category: "club", meta: "trimmed", changed: "reduced" },
  { id: "fri-essay", day: 4, label: "Policy Essay", time: "1–3", category: "assignment", meta: "due Fri" },
  { id: "sat-rest", day: 5, label: "Hobby", time: "11–12", category: "personal" },
  { id: "sun-rest", day: 6, label: "Rest", time: "11–1", category: "personal" },
];

const CATEGORY_STYLE: Record<
  Category,
  { card: string; dot: string; icon: React.ReactNode }
> = {
  fixed: {
    card: "bg-[#0B3622] border-[#0B3622] text-white",
    dot: "bg-[#0B3622]",
    icon: <LockIcon className="h-2.5 w-2.5 shrink-0 text-[#86EFAC]" />,
  },
  coursework: {
    card: "bg-amber-50 border-amber-200 text-amber-950",
    dot: "bg-amber-500",
    icon: <BookIcon className="h-2.5 w-2.5 shrink-0 text-amber-600" />,
  },
  assignment: {
    card: "bg-orange-50 border-orange-200 text-orange-950",
    dot: "bg-orange-500",
    icon: <RocketIcon className="h-2.5 w-2.5 shrink-0 text-orange-600" />,
  },
  club: {
    card: "bg-teal-50 border-teal-200 text-teal-950",
    dot: "bg-teal-600",
    icon: <BriefcaseIcon className="h-2.5 w-2.5 shrink-0 text-teal-600" />,
  },
  personal: {
    card: "bg-emerald-50 border-emerald-200 text-[#0B3622]",
    dot: "bg-emerald-600",
    icon: <HeartIcon className="h-2.5 w-2.5 shrink-0 text-emerald-700" />,
  },
};

const RESCUED_TARGETS: TargetRow[] = [
  {
    id: "t-fixed",
    title: "Classes & library shift",
    category: "fixed",
    preference: "Fixed",
    currentLabel: "11h",
    goalLabel: "11h",
    percent: 100,
    note: "0 moved",
  },
  {
    id: "t-essay",
    title: "Policy essay draft",
    category: "assignment",
    preference: "Fixed",
    currentLabel: "6h",
    goalLabel: "6h due Fri",
    percent: 100,
    note: "Back on track",
  },
  {
    id: "t-read",
    title: "Media readings",
    category: "coursework",
    preference: "Minimum",
    currentLabel: "3 ch",
    goalLabel: "4 ch/wk",
    percent: 75,
    note: "Minimum kept",
  },
  {
    id: "t-debate",
    title: "Debate society",
    category: "club",
    preference: "Flexible",
    currentLabel: "2h",
    goalLabel: "3h/wk",
    percent: 67,
    note: "1h trimmed",
  },
];

const ORIGINAL_TARGETS: TargetRow[] = [
  {
    id: "t-fixed",
    title: "Classes & library shift",
    category: "fixed",
    preference: "Fixed",
    currentLabel: "11h",
    goalLabel: "11h",
    percent: 100,
    note: "Locked",
  },
  {
    id: "t-essay",
    title: "Policy essay draft",
    category: "assignment",
    preference: "Fixed",
    currentLabel: "4h",
    goalLabel: "6h due Fri",
    percent: 67,
    note: "2h short",
  },
  {
    id: "t-read",
    title: "Media readings",
    category: "coursework",
    preference: "Minimum",
    currentLabel: "4 ch",
    goalLabel: "4 ch/wk",
    percent: 100,
    note: "Full target",
  },
  {
    id: "t-debate",
    title: "Debate society",
    category: "club",
    preference: "Flexible",
    currentLabel: "3h",
    goalLabel: "3h/wk",
    percent: 100,
    note: "Full target",
  },
];

export default function SchedulePreview() {
  const [isRescued, setIsRescued] = useState(true);
  const flexibleBlocks = isRescued ? RESCUED_FLEXIBLE : ORIGINAL_FLEXIBLE;
  const targets = isRescued ? RESCUED_TARGETS : ORIGINAL_TARGETS;

  return (
    <div className="overflow-hidden rounded-[2rem] border border-[#CFE3D6] bg-white shadow-[0_28px_80px_-32px_rgba(8,45,28,0.28)]">
      {/* Live Rescue Toggle Bar */}
      <div
        className={`flex flex-col gap-3 border-b px-5 py-4 transition-colors duration-300 sm:flex-row sm:items-center sm:justify-between sm:px-7 ${
          isRescued
            ? "border-[#D7EAE0] bg-[#ECF8F0]"
            : "border-amber-200 bg-amber-50/90"
        }`}
      >
        <div className="flex items-start gap-3">
          <span
            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
              isRescued
                ? "bg-[#0B3622] text-[#86EFAC]"
                : "bg-amber-500 text-white"
            }`}
          >
            {isRescued ? "✓" : "!"}
          </span>
          <div className="text-xs leading-relaxed sm:text-sm">
            {isRescued ? (
              <p className="text-[#0B3622]">
                <span className="font-semibold">Week Rescue applied:</span>{" "}
                Missed Wednesday essay block moved into open time.{" "}
                <span className="font-medium">
                  Cost: 1h trimmed from Debate Club and 1 extra reading paused.
                </span>
              </p>
            ) : (
              <p className="text-amber-950">
                <span className="font-semibold">Before rescue:</span> After
                missing Wednesday’s session, your Friday Policy Essay is{" "}
                <span className="font-semibold text-orange-700">2h short</span>.
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setIsRescued((prev) => !prev)}
          className={`inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full px-5 text-xs font-semibold transition-all cursor-pointer ${
            isRescued
              ? "border border-[#0B3622]/20 bg-white text-[#0B3622] hover:bg-[#F4FAF6]"
              : "bg-[#0B3622] text-white shadow-xs hover:bg-[#14532D]"
          }`}
        >
          {isRescued ? (
            <>
              <UndoIcon className="h-3.5 w-3.5" />
              See before rescue
            </>
          ) : (
            <span>Try Week Rescue</span>
          )}
        </button>
      </div>

      {/* Main Preview Grid */}
      <div className="grid lg:grid-cols-12">
        <div className="min-w-0 p-4 sm:p-6 lg:col-span-8 lg:border-r lg:border-[#E3EFE7]">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-[#082D1C]">
                Sample student week
              </h3>
              <p className="text-xs text-[#4C6B5B]">
                Dark green blocks stay locked · lighter blocks flex when needed
              </p>
            </div>
            <span className="rounded-full bg-[#E6F6EC] px-3 py-1 font-mono text-[11px] font-semibold text-[#0B3622]">
              0 classes moved
            </span>
          </div>

          <div className="overflow-x-auto pb-1">
            <div className="grid min-w-[600px] grid-cols-7 gap-2">
              {DAYS.map((day, dayIndex) => {
                const classes = FIXED_COMMITMENTS.filter((b) => b.day === dayIndex);
                const flex = flexibleBlocks.filter((b) => b.day === dayIndex);
                return (
                  <div
                    key={day.short}
                    className={`flex min-h-[250px] min-w-0 flex-col rounded-2xl border p-2 ${
                      dayIndex === 2 && isRescued
                        ? "border-orange-300 bg-orange-50/40"
                        : "border-[#E3EFE7] bg-[#F7FBF8]"
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between border-b border-[#DCEBE1] pb-1.5">
                      <span className="font-mono text-[11px] font-semibold uppercase text-[#0B3622]">
                        {day.short}
                      </span>
                      <span className="font-mono text-[10px] text-[#6B8778]">
                        {day.date}
                      </span>
                    </div>

                    <div className="flex flex-1 flex-col gap-1.5">
                      {classes.map((block) => {
                        const style = CATEGORY_STYLE[block.category];
                        return (
                          <div
                            key={block.id}
                            className={`rounded-xl border px-2 py-1.5 ${style.card}`}
                          >
                            <div className="flex items-center gap-1">
                              {style.icon}
                              <p className="truncate text-[10px] font-semibold leading-tight">
                                {block.label}
                              </p>
                            </div>
                            <p className="mt-0.5 font-mono text-[9px] text-[#CBE5D6]">
                              {block.time}
                            </p>
                          </div>
                        );
                      })}

                      {flex.map((block) => {
                        const style = CATEGORY_STYLE[block.category];
                        const ringClass =
                          block.changed === "added"
                            ? "ring-2 ring-orange-400/70 border-dashed"
                            : block.changed === "reduced"
                              ? "border-dashed"
                              : "";
                        return (
                          <div
                            key={`${block.id}-${isRescued ? "r" : "o"}`}
                            className={`rounded-xl border px-2 py-1.5 transition-all duration-300 ${style.card} ${ringClass}`}
                          >
                            <div className="flex items-center gap-1">
                              {style.icon}
                              <p className="truncate text-[10px] font-semibold leading-tight">
                                {block.label}
                              </p>
                            </div>
                            <p className="mt-0.5 font-mono text-[9px] opacity-80">
                              {block.time}
                            </p>
                            {block.meta && (
                              <p className="mt-0.5 text-[9px] font-semibold opacity-90">
                                {block.meta}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Trade-off Sidebar */}
        <div className="flex min-w-0 flex-col justify-between gap-4 border-t border-[#E3EFE7] bg-[#F5FAF6] p-4 sm:p-6 lg:col-span-4 lg:border-t-0">
          <div>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#082D1C]">
                The real cost
              </h3>
              <span className="font-mono text-[10px] uppercase tracking-wider text-[#4C6B5B]">
                In time &amp; goals
              </span>
            </div>

            <div className="mt-3.5 space-y-2.5">
              {targets.map((target) => {
                const style = CATEGORY_STYLE[target.category];
                return (
                  <div
                    key={target.id}
                    className="rounded-2xl border border-[#DCEBE1] bg-white p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`h-2.5 w-2.5 shrink-0 rounded-full ${style.dot}`}
                        />
                        <span className="truncate text-xs font-semibold text-[#082D1C]">
                          {target.title}
                        </span>
                      </div>
                      <span className="shrink-0 rounded-full bg-[#EDF6F0] px-2 py-0.5 text-[9px] font-semibold text-[#14532D]">
                        {target.preference}
                      </span>
                    </div>

                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#E3EFE7]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${style.dot}`}
                        style={{ width: `${target.percent}%` }}
                      />
                    </div>

                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-[#4C6B5B]">
                      <span className="font-mono font-semibold text-[#082D1C]">
                        {target.currentLabel}{" "}
                        <span className="font-normal text-[#6B8778]">
                          / {target.goalLabel}
                        </span>
                      </span>
                      <span>{target.note}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <Link
            href="/planner"
            className="inline-flex h-11 items-center justify-center rounded-full bg-[#0B3622] px-5 text-xs font-semibold text-white transition-colors hover:bg-[#14532D]"
          >
            Try it with your own week →
          </Link>
        </div>
      </div>

      <div className="flex flex-col items-center justify-between gap-1 border-t border-[#E3EFE7] bg-[#F7FBF8] px-5 py-2.5 text-[11px] text-[#557063] sm:flex-row sm:px-7">
        <span>Illustrative preview — sample Economics &amp; Media Studies week.</span>
        <span>Not money. Real trade-offs in time and goals.</span>
      </div>
    </div>
  );
}
