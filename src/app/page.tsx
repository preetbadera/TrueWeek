import Link from "next/link";
import AccountNavControls from "@/components/auth/AccountNavControls";
import ClosingCta from "@/components/ClosingCta";
import HowItWorks from "@/components/HowItWorks";
import {
  BookIcon,
  BrandMark,
  BriefcaseIcon,
  CalendarIcon,
  CheckCircleIcon,
  HeartIcon,
  LockIcon,
  RocketIcon,
  UndoIcon,
} from "@/components/Icons";
import SchedulePreview from "@/components/SchedulePreview";

const DISCIPLINE_PILLS = [
  {
    name: "Classes & Shifts",
    examples: "Lectures, labs, exams & part-time work",
    tag: "Always locked",
    icon: <CalendarIcon className="h-5 w-5 text-[#0B3622]" />,
    bg: "bg-white border-[#CFE3D6]",
    badge: "bg-[#0B3622] text-[#86EFAC]",
  },
  {
    name: "Coursework",
    examples: "Readings, notes & exam preparation",
    tag: "Steady pace",
    icon: <BookIcon className="h-5 w-5 text-amber-700" />,
    bg: "bg-amber-50/75 border-amber-200",
    badge: "bg-amber-100 text-amber-900",
  },
  {
    name: "Essays & Projects",
    examples: "Papers, studios, research & presentations",
    tag: "Deadline-aware",
    icon: <RocketIcon className="h-5 w-5 text-orange-700" />,
    bg: "bg-orange-50/75 border-orange-200",
    badge: "bg-orange-100 text-orange-900",
  },
  {
    name: "Internships",
    examples: "Applications, interviews & tasks",
    tag: "Fits between class",
    icon: <BriefcaseIcon className="h-5 w-5 text-teal-700" />,
    bg: "bg-teal-50/75 border-teal-200",
    badge: "bg-teal-100 text-teal-900",
  },
  {
    name: "Clubs & Rest",
    examples: "Societies, sports, hobbies & real breaks",
    tag: "Protected room",
    icon: <HeartIcon className="h-5 w-5 text-emerald-700" />,
    bg: "bg-emerald-50/90 border-emerald-200",
    badge: "bg-emerald-100 text-[#0B3622]",
  },
];

export default function Home() {
  return (
    <div className="min-h-screen bg-[#F2F8F3] text-[#082D1C]">
      {/* Minimal Forest-Green Header */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#082D1C]/90 text-white backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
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

          <nav
            aria-label="Primary"
            className="hidden items-center gap-6 text-xs font-medium text-[#CBE5D6] md:flex"
          >
            <a
              href="#rescue"
              className="transition-colors hover:text-white"
            >
              Week Rescue
            </a>
            <a
              href="#how-it-works"
              className="transition-colors hover:text-white"
            >
              How it works
            </a>
          </nav>

          <AccountNavControls variant="dark" signOutRedirectTo="/" />
        </div>
      </header>

      <main>
        {/* HERO — Deep Forest Green Canvas with Oversized White Typography */}
        <section className="relative overflow-hidden bg-gradient-to-b from-[#082D1C] via-[#0D3E27] to-[#14532D] text-white">
          {/* Subtle architectural grid & soft emerald spotlight */}
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.06]"
            style={{
              backgroundImage:
                "linear-gradient(to right, #ffffff 1px, transparent 1px), linear-gradient(to bottom, #ffffff 1px, transparent 1px)",
              backgroundSize: "64px 64px",
            }}
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute -top-36 left-1/2 h-[440px] w-[820px] -translate-x-1/2 rounded-full bg-[#4ADE80]/18 blur-3xl"
            aria-hidden="true"
          />

          <div className="relative mx-auto max-w-6xl px-4 pt-14 pb-20 sm:px-6 sm:pt-20 sm:pb-24 lg:px-8">
            <div className="mx-auto max-w-4xl text-center tw-fade-up">
              <p className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-1.5 text-xs font-medium text-[#DCFCE7] backdrop-blur-sm">
                <span className="h-2 w-2 rounded-full bg-[#86EFAC]" />
                Make room for what matters.
              </p>

              <h1 className="mt-7 text-[2.75rem] font-semibold leading-[1.02] tracking-[-0.04em] text-white sm:text-6xl lg:text-[4.85rem]">
                Your week just broke.
                <br />
                <span className="text-[#86EFAC]">
                  See what it costs to fix it.
                </span>
              </h1>

              <p className="mx-auto mt-6 max-w-2xl text-base leading-7 text-[#D1E7DA] sm:text-lg sm:leading-8">
                A calm weekly planner for students across every subject. Keep
                classes locked, balance your goals, and rescue lost time without
                guessing.
              </p>

              <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
                <Link
                  href="/planner"
                  className="inline-flex h-13 w-full items-center justify-center rounded-full bg-white px-8 text-sm font-semibold text-[#082D1C] shadow-lg transition-all hover:-translate-y-0.5 hover:bg-[#DCFCE7] sm:w-auto"
                >
                  Start planning
                </Link>
                <a
                  href="#rescue"
                  className="inline-flex h-13 w-full items-center justify-center rounded-full border border-white/25 bg-white/10 px-7 text-sm font-semibold text-white backdrop-blur-sm transition-colors hover:bg-white/20 sm:w-auto"
                >
                  See Week Rescue ↓
                </a>
              </div>
            </div>

            {/* Hero Visual Representation of a Student's Week */}
            <div className="mx-auto mt-14 max-w-4xl tw-fade-up">
              <div className="rounded-[2rem] border border-white/20 bg-white/[0.08] p-3 shadow-[0_32px_90px_-32px_rgba(0,0,0,0.6)] backdrop-blur-md sm:p-4">
                <div className="rounded-[1.5rem] bg-[#072417]/95 p-5 sm:p-7">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
                    <div className="flex items-center gap-2.5">
                      <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#86EFAC]/15 text-[#86EFAC]">
                        <CalendarIcon className="h-4 w-4" />
                      </span>
                      <div>
                        <p className="text-xs font-semibold text-white">
                          Wednesday just changed
                        </p>
                        <p className="text-[11px] text-[#CBE5D6]">
                          Sample recovery snapshot · Cost in time &amp; goals
                        </p>
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[#86EFAC] px-3 py-1 text-[11px] font-bold text-[#052E16]">
                      <LockIcon className="h-3 w-3" />
                      0 classes moved
                    </span>
                  </div>

                  {/* Mini 5-day visual bars */}
                  <div className="mt-5 grid grid-cols-5 gap-2 sm:gap-3">
                    {[
                      { day: "Mon", blocks: ["bg-white/25", "bg-[#FDE68A]", "bg-[#86EFAC]"] },
                      { day: "Tue", blocks: ["bg-white/25", "bg-[#FDBA74]", "bg-[#5EEAD4]"] },
                      { day: "Wed", blocks: ["bg-white/25", "bg-amber-400/90 ring-2 ring-[#FDE68A]", "bg-[#FDBA74]"], alert: true },
                      { day: "Thu", blocks: ["bg-white/25", "bg-[#FDE68A]/80", "bg-[#5EEAD4]/80"] },
                      { day: "Fri", blocks: ["bg-white/25", "bg-[#FDBA74]", "bg-[#86EFAC]"] },
                    ].map((col) => (
                      <div key={col.day} className="space-y-1.5">
                        <p
                          className={`text-center font-mono text-[10px] font-semibold uppercase tracking-wider ${
                            col.alert ? "text-[#FDE68A]" : "text-[#CBE5D6]"
                          }`}
                        >
                          {col.day}
                        </p>
                        <div className="space-y-1.5 rounded-xl border border-white/10 bg-white/[0.04] p-1.5 sm:p-2">
                          {col.blocks.map((color, idx) => (
                            <div
                              key={idx}
                              className={`h-4 rounded-md sm:h-6 ${color}`}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* 3 quick trade-off pills */}
                  <div className="mt-5 grid gap-2.5 sm:grid-cols-3">
                    <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.05] px-3.5 py-2.5 text-xs">
                      <CheckCircleIcon className="h-4 w-4 shrink-0 text-[#86EFAC]" />
                      <span className="text-white">
                        <strong className="font-semibold">Policy essay</strong>{" "}
                        <span className="text-[#CBE5D6]">back on track</span>
                      </span>
                    </div>
                    <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.05] px-3.5 py-2.5 text-xs">
                      <BookIcon className="h-4 w-4 shrink-0 text-[#FDE68A]" />
                      <span className="text-white">
                        <strong className="font-semibold">Readings</strong>{" "}
                        <span className="text-[#CBE5D6]">minimum kept</span>
                      </span>
                    </div>
                    <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.05] px-3.5 py-2.5 text-xs">
                      <UndoIcon className="h-4 w-4 shrink-0 text-[#5EEAD4]" />
                      <span className="text-white">
                        <strong className="font-semibold">Flexible goal</strong>{" "}
                        <span className="text-[#CBE5D6]">1h trimmed · undoable</span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* PRODUCT DEMONSTRATION — Interactive Week Rescue */}
        <section
          id="rescue"
          className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6 sm:py-26 lg:px-8"
        >
          <div className="mb-10 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl">
              <p className="font-mono text-xs font-medium uppercase tracking-[0.18em] text-[#14532D]">
                Week Rescue
              </p>
              <h2 className="mt-2.5 text-4xl font-semibold leading-[1.06] tracking-[-0.03em] text-[#082D1C] sm:text-5xl">
                Plans change.
                <br />
                Your week recovers calmly.
              </h2>
            </div>
            <p className="max-w-sm text-sm leading-6 text-[#3F5E4E] sm:text-base">
              Toggle the preview below to see how TrueWeek shifts flexible goals
              without touching your fixed classes or hiding shortfalls.
            </p>
          </div>

          <SchedulePreview />
        </section>

        {/* HOW IT WORKS — Vibrant Forest Green Visual Storytelling */}
        <HowItWorks />

        {/* BUILT FOR EVERY STUDENT */}
        <section className="mx-auto max-w-6xl px-4 pt-20 pb-4 sm:px-6 sm:pt-24 lg:px-8">
          <div className="max-w-2xl">
            <p className="font-mono text-xs font-medium uppercase tracking-[0.18em] text-[#14532D]">
              Every discipline
            </p>
            <h2 className="mt-2.5 text-3xl font-semibold tracking-[-0.03em] text-[#082D1C] sm:text-4xl">
              One calm space for your whole week.
            </h2>
            <p className="mt-3 text-base leading-7 text-[#3F5E4E]">
              Humanities, sciences, business, medicine, arts, or engineering —
              everything you care about fits into one realistic plan.
            </p>
          </div>

          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {DISCIPLINE_PILLS.map((item) => (
              <div
                key={item.name}
                className={`flex flex-col justify-between rounded-3xl border p-5 transition-transform duration-200 hover:-translate-y-0.5 ${item.bg}`}
              >
                <div>
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-2xl bg-white shadow-2xs border border-black/5">
                    {item.icon}
                  </span>
                  <h3 className="mt-4 text-base font-semibold text-[#082D1C]">
                    {item.name}
                  </h3>
                  <p className="mt-1 text-xs leading-5 text-[#4C6B5B]">
                    {item.examples}
                  </p>
                </div>
                <span
                  className={`mt-5 inline-flex self-start rounded-full px-2.5 py-1 text-[10px] font-semibold ${item.badge}`}
                >
                  {item.tag}
                </span>
              </div>
            ))}
          </div>
        </section>

        {/* CLOSING CTA */}
        <ClosingCta />
      </main>

      {/* Minimal Forest-Green Footer */}
      <footer className="border-t border-white/10 bg-[#062215] text-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-10 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#86EFAC] text-[#082D1C]">
              <BrandMark className="h-4 w-4" />
            </span>
            <span className="font-semibold">TrueWeek</span>
            <span className="text-white/30">•</span>
            <span className="text-xs text-[#CBE5D6]">
              Make room for what matters.
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-xs font-medium text-[#CBE5D6]">
            <Link href="/planner" className="hover:text-white">
              Planner
            </Link>
            <Link href="/sign-in" className="hover:text-white">
              Log in
            </Link>
            <Link href="/sign-up" className="hover:text-white">
              Sign up
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
