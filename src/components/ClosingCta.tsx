import Link from "next/link";

export default function ClosingCta() {
  return (
    <section
      id="get-started"
      className="mx-auto max-w-6xl scroll-mt-20 px-4 py-16 sm:px-6 sm:py-24 lg:px-8"
    >
      <div className="relative overflow-hidden rounded-[2.5rem] bg-gradient-to-br from-[#082D1C] via-[#0F442B] to-[#166534] px-6 py-16 text-center text-white shadow-[0_30px_80px_-30px_rgba(8,45,28,0.55)] sm:px-14 sm:py-24">
        <div
          className="pointer-events-none absolute -top-28 left-1/2 h-80 w-[560px] -translate-x-1/2 rounded-full bg-[#4ADE80]/20 blur-3xl"
          aria-hidden="true"
        />

        <div className="relative mx-auto max-w-2xl">
          <p className="font-mono text-xs font-medium uppercase tracking-[0.2em] text-[#86EFAC]">
            Make room for what matters.
          </p>
          <h2 className="mt-4 text-4xl font-semibold leading-[1.04] tracking-[-0.035em] text-white sm:text-5xl lg:text-6xl">
            Ready for a week that actually fits?
          </h2>
          <p className="mx-auto mt-5 max-w-lg text-base leading-7 text-[#D1E7DA] sm:text-lg">
            Plan around your real schedule in minutes — and stay calm when
            unexpected changes happen.
          </p>

          <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              href="/planner"
              className="inline-flex h-13 w-full items-center justify-center rounded-full bg-white px-8 text-sm font-semibold text-[#082D1C] shadow-lg transition-all hover:-translate-y-0.5 hover:bg-[#DCFCE7] sm:w-auto"
            >
              Start planning free
            </Link>
            <Link
              href="/sign-up"
              className="inline-flex h-13 w-full items-center justify-center rounded-full border border-white/30 bg-white/10 px-7 text-sm font-semibold text-white transition-colors hover:bg-white/20 sm:w-auto"
            >
              Create an account
            </Link>
          </div>
          <p className="mt-5 text-xs text-[#B7DEC7]">
            No sign-up needed to try guest mode · Built for every discipline
          </p>
        </div>
      </div>
    </section>
  );
}
