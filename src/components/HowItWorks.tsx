import {
  BookIcon,
  BriefcaseIcon,
  CalendarIcon,
  HeartIcon,
  LockIcon,
  RocketIcon,
} from "@/components/Icons";

export default function HowItWorks() {
  return (
    <section
      id="how-it-works"
      className="relative overflow-hidden bg-[#0B3622] py-20 text-white sm:py-28 scroll-mt-16"
    >
      {/* Subtle botanical light & grid */}
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.06]"
        style={{
          backgroundImage:
            "linear-gradient(to right, #ffffff 1px, transparent 1px), linear-gradient(to bottom, #ffffff 1px, transparent 1px)",
          backgroundSize: "56px 56px",
        }}
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -top-24 right-1/4 h-[340px] w-[540px] rounded-full bg-emerald-400/15 blur-3xl"
        aria-hidden="true"
      />

      <div className="relative mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl">
            <p className="font-mono text-xs font-medium uppercase tracking-[0.18em] text-[#86EFAC]">
              How it works
            </p>
            <h2 className="mt-3 text-4xl font-semibold leading-[1.08] tracking-[-0.03em] text-white sm:text-5xl">
              Four simple steps.
              <br />
              <span className="text-[#86EFAC]">Zero busywork.</span>
            </h2>
          </div>
          <p className="max-w-sm text-sm leading-6 text-[#CBE5D6] sm:text-base sm:leading-7">
            Set up once, stay flexible every week, and see the honest cost
            whenever your schedule changes.
          </p>
        </div>

        <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {/* Step 1 */}
          <article className="group flex flex-col rounded-3xl border border-white/15 bg-white/[0.06] p-6 backdrop-blur-sm transition-all duration-200 hover:-translate-y-1 hover:border-[#86EFAC]/50 hover:bg-white/[0.09]">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs font-semibold text-[#86EFAC]">
                01
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-[10px] font-medium text-white/90">
                <LockIcon className="h-2.5 w-2.5" />
                Locked
              </span>
            </div>

            <div className="mt-5 rounded-2xl border border-white/10 bg-[#082618]/80 p-3.5 min-h-[108px] flex flex-col justify-center gap-2">
              <div className="flex items-center justify-between rounded-xl bg-white/10 px-3 py-2 text-[11px]">
                <span className="flex items-center gap-1.5 font-semibold text-white">
                  <CalendarIcon className="h-3.5 w-3.5 text-[#86EFAC]" />
                  Economics
                </span>
                <span className="font-mono text-[10px] text-[#CBE5D6]">9–11</span>
              </div>
              <div className="flex items-center justify-between rounded-xl bg-white/10 px-3 py-2 text-[11px]">
                <span className="flex items-center gap-1.5 font-semibold text-white">
                  <LockIcon className="h-3 w-3 text-[#FDE68A]" />
                  Library Shift
                </span>
                <span className="font-mono text-[10px] text-[#CBE5D6]">2–5</span>
              </div>
            </div>

            <h3 className="mt-6 text-lg font-semibold text-white">
              Lock what can’t move
            </h3>
            <p className="mt-2 text-sm leading-6 text-[#CBE5D6]">
              Add classes, work shifts, breaks, and free hours. TrueWeek keeps
              them frozen.
            </p>
          </article>

          {/* Step 2 */}
          <article className="group flex flex-col rounded-3xl border border-white/15 bg-white/[0.06] p-6 backdrop-blur-sm transition-all duration-200 hover:-translate-y-1 hover:border-[#86EFAC]/50 hover:bg-white/[0.09]">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs font-semibold text-[#86EFAC]">
                02
              </span>
              <span className="rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-[10px] font-medium text-white/90">
                Any major
              </span>
            </div>

            <div className="mt-5 flex min-h-[108px] flex-wrap content-center gap-1.5 rounded-2xl border border-white/10 bg-[#082618]/80 p-3.5">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#FEF3C7] px-2.5 py-1 text-[10px] font-semibold text-[#78350F]">
                <BookIcon className="h-3 w-3" /> Readings
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-[#FFEDD5] px-2.5 py-1 text-[10px] font-semibold text-[#7C2D12]">
                <RocketIcon className="h-3 w-3" /> Essays
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-[#CCFBF1] px-2.5 py-1 text-[10px] font-semibold text-[#134E4A]">
                <BriefcaseIcon className="h-3 w-3" /> Internships
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-[#E0E7FF] px-2.5 py-1 text-[10px] font-semibold text-[#312E81]">
                Clubs
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-[#DCFCE7] px-2.5 py-1 text-[10px] font-semibold text-[#14532D]">
                <HeartIcon className="h-3 w-3" /> Rest
              </span>
            </div>

            <h3 className="mt-6 text-lg font-semibold text-white">
              Add your goals
            </h3>
            <p className="mt-2 text-sm leading-6 text-[#CBE5D6]">
              Study, projects, applications, sports, or downtime — all side by
              side.
            </p>
          </article>

          {/* Step 3 */}
          <article className="group flex flex-col rounded-3xl border border-white/15 bg-white/[0.06] p-6 backdrop-blur-sm transition-all duration-200 hover:-translate-y-1 hover:border-[#86EFAC]/50 hover:bg-white/[0.09]">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs font-semibold text-[#86EFAC]">
                03
              </span>
              <span className="rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-[10px] font-medium text-white/90">
                Your pace
              </span>
            </div>

            <div className="mt-5 flex min-h-[108px] flex-col justify-center gap-2 rounded-2xl border border-white/10 bg-[#082618]/80 p-3.5">
              <div className="flex items-center justify-between rounded-xl bg-white/10 px-3 py-2 text-[11px]">
                <span className="font-medium text-white">Policy essay</span>
                <span className="rounded-full bg-[#FDBA74] px-2 py-0.5 text-[9px] font-bold text-[#431407]">
                  Fixed
                </span>
              </div>
              <div className="flex items-center justify-between rounded-xl bg-white/10 px-3 py-2 text-[11px]">
                <span className="font-medium text-white">4 chapters / wk</span>
                <span className="rounded-full bg-[#FDE68A] px-2 py-0.5 text-[9px] font-bold text-[#451A03]">
                  Minimum
                </span>
              </div>
              <div className="flex items-center justify-between rounded-xl bg-white/10 px-3 py-2 text-[11px]">
                <span className="font-medium text-white">Debate prep</span>
                <span className="rounded-full bg-[#86EFAC] px-2 py-0.5 text-[9px] font-bold text-[#052E16]">
                  Flexible
                </span>
              </div>
            </div>

            <h3 className="mt-6 text-lg font-semibold text-white">
              Choose what bends
            </h3>
            <p className="mt-2 text-sm leading-6 text-[#CBE5D6]">
              Mark goals Fixed, Minimum, or Flexible so TrueWeek knows what to
              protect first.
            </p>
          </article>

          {/* Step 4 */}
          <article className="group flex flex-col rounded-3xl border border-[#86EFAC]/35 bg-gradient-to-b from-[#166534]/50 to-[#0D3E27]/80 p-6 backdrop-blur-sm transition-all duration-200 hover:-translate-y-1 hover:border-[#86EFAC]/70">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs font-semibold text-[#86EFAC]">
                04
              </span>
              <span className="rounded-full bg-[#86EFAC] px-2.5 py-0.5 text-[10px] font-bold text-[#052E16]">
                Week Rescue
              </span>
            </div>

            <div className="mt-5 flex min-h-[108px] flex-col justify-center gap-2.5 rounded-2xl border border-[#86EFAC]/25 bg-[#082618]/85 p-3.5">
              <div className="grid grid-cols-5 gap-1.5">
                {[
                  ["bg-white/30", "bg-[#FDE68A]", "bg-[#86EFAC]"],
                  ["bg-white/30", "bg-[#FDBA74]", "bg-white/15"],
                  ["bg-white/30", "bg-[#86EFAC]", "bg-[#5EEAD4]"],
                  ["bg-white/30", "bg-[#FDBA74]", "bg-[#86EFAC]"],
                  ["bg-[#FDBA74]", "bg-[#FDE68A]", "bg-white/15"],
                ].map((cols, idx) => (
                  <div key={idx} className="space-y-1">
                    <div className={`h-3.5 rounded-sm ${cols[0]}`} />
                    <div className={`h-5 rounded-sm ${cols[1]}`} />
                    <div className={`h-2.5 rounded-sm ${cols[2]}`} />
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between text-[10px]">
                <span className="font-semibold text-[#86EFAC]">
                  Compare trade-offs
                </span>
                <span className="font-mono text-[#CBE5D6]">Undo ready</span>
              </div>
            </div>

            <h3 className="mt-6 text-lg font-semibold text-white">
              Rescue when life shifts
            </h3>
            <p className="mt-2 text-sm leading-6 text-[#D8F0E2]">
              Pick the recovery plan that fits best. Undo safely anytime if you
              change your mind.
            </p>
          </article>
        </div>
      </div>
    </section>
  );
}
