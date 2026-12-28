import Link from "next/link";
import type { ReactNode } from "react";
import { BrandMark, CheckCircleIcon, LockIcon, UndoIcon } from "@/components/Icons";

interface AuthShellProps {
  title: string;
  subtitle: string;
  badge?: string;
  children: ReactNode;
  footer?: ReactNode;
}

export default function AuthShell({
  title,
  subtitle,
  badge = "TrueWeek Account",
  children,
  footer,
}: AuthShellProps) {
  return (
    <div className="relative flex min-h-screen flex-col bg-gradient-to-b from-[#082D1C] via-[#0D3E27] to-[#14532D] text-white">
      {/* Header matching the approved landing-page forest-green bar */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#082D1C]/90 text-white backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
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

          <Link
            href="/planner"
            className="inline-flex h-9 items-center justify-center rounded-full border border-white/25 bg-white/10 px-4 text-xs font-semibold text-white backdrop-blur-sm transition-colors hover:bg-white/20"
          >
            Continue as guest
          </Link>
        </div>
      </header>

      <main className="relative flex flex-1 items-center justify-center overflow-hidden px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
        {/* Same subtle architectural grid & emerald spotlight as the approved hero */}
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

        <div className="relative grid w-full max-w-4xl gap-8 lg:grid-cols-12 lg:items-center lg:gap-10">
          {/* Brand context panel on desktop */}
          <div className="hidden space-y-5 lg:col-span-5 lg:block">
            <p className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-1.5 text-xs font-medium text-[#DCFCE7] backdrop-blur-sm">
              <span className="h-2 w-2 rounded-full bg-[#86EFAC]" />
              Make room for what matters.
            </p>
            <h1 className="text-[2rem] font-semibold leading-[1.12] tracking-[-0.03em] text-white">
              Plan realistically across{" "}
              <span className="text-[#86EFAC]">
                classes, work, and life.
              </span>
            </h1>
            <p className="text-sm leading-6 text-[#D1E7DA]">
              A calm TrueWeek account for students in any discipline. Save your
              week securely and pick up where you left off.
            </p>

            <ul className="space-y-3 pt-2 text-xs font-medium text-[#CBE5D6]">
              <li className="flex items-center gap-2.5">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/10 text-[#86EFAC]">
                  <LockIcon className="h-3.5 w-3.5" />
                </span>
                Fixed classes stay locked and protected
              </li>
              <li className="flex items-center gap-2.5">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/10 text-[#86EFAC]">
                  <CheckCircleIcon className="h-3.5 w-3.5" />
                </span>
                Guest planner mode stays available anytime
              </li>
              <li className="flex items-center gap-2.5">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/10 text-[#86EFAC]">
                  <UndoIcon className="h-3.5 w-3.5" />
                </span>
                Your local browser plan is never overwritten
              </li>
            </ul>
          </div>

          {/* Clean white form card floating over the forest-green hero */}
          <section
            aria-label={title}
            className="w-full max-w-md justify-self-center rounded-[2rem] border border-white/20 bg-white p-6 text-[#082D1C] shadow-[0_32px_90px_-32px_rgba(0,0,0,0.6)] sm:p-8 lg:col-span-7 lg:max-w-none"
          >
            <div className="mb-6">
              <p className="inline-flex items-center gap-1.5 rounded-full border border-[#BBF7D0] bg-[#ECFDF5] px-3 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#14532D]">
                {badge}
              </p>
              <h2 className="mt-3 text-2xl font-semibold tracking-tight text-[#082D1C] sm:text-[1.7rem]">
                {title}
              </h2>
              <p className="mt-1.5 text-sm leading-6 text-[#3F5E4E]">
                {subtitle}
              </p>
            </div>

            {children}

            {footer && (
              <div className="mt-6 border-t border-[#DCECE1] pt-5 text-center text-xs text-[#3F5E4E]">
                {footer}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
