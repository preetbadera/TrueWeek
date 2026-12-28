import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import SignOutButton from "@/components/auth/SignOutButton";
import { BrandMark, CheckCircleIcon, LockIcon } from "@/components/Icons";
import { getCurrentUser } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Account — TrueWeek",
  description: "View your TrueWeek account details and session status.",
};

export default async function AccountPage() {
  const authState = await getCurrentUser();

  if (authState.status === "unauthenticated") {
    redirect("/sign-in?next=/account");
  }

  if (authState.status === "unavailable") {
    return (
      <div className="relative flex min-h-screen flex-col bg-gradient-to-b from-[#082D1C] via-[#0D3E27] to-[#14532D] text-white">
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
            <Link
              href="/planner"
              className="inline-flex h-9 items-center justify-center rounded-full border border-white/25 bg-white/10 px-4 text-xs font-semibold text-white backdrop-blur-sm transition-colors hover:bg-white/20"
            >
              Open Planner
            </Link>
          </div>
        </header>

        <main className="relative flex flex-1 items-center justify-center overflow-hidden px-4 py-12 sm:px-6">
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.06]"
            style={{
              backgroundImage:
                "linear-gradient(to right, #ffffff 1px, transparent 1px), linear-gradient(to bottom, #ffffff 1px, transparent 1px)",
              backgroundSize: "64px 64px",
            }}
            aria-hidden="true"
          />
          <div className="relative w-full max-w-lg rounded-[2rem] border border-white/20 bg-white p-7 text-[#082D1C] shadow-[0_32px_90px_-32px_rgba(0,0,0,0.6)] sm:p-8">
            <p className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-amber-900">
              Connection issue
            </p>
            <h1 className="mt-3 text-2xl font-semibold tracking-tight text-[#082D1C]">
              Unable to verify your session
            </h1>
            <p className="mt-2 text-sm leading-6 text-[#3F5E4E]">
              {authState.message}
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link
                href="/account"
                className="inline-flex h-10 items-center justify-center rounded-full bg-[#14532D] px-6 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[#0B3622]"
              >
                Try again
              </Link>
              <Link
                href="/planner"
                className="inline-flex h-10 items-center justify-center rounded-full border border-[#CFE3D6] bg-[#F6FBF7] px-5 text-xs font-semibold text-[#082D1C] transition-colors hover:bg-[#E9F3EC]"
              >
                Continue in guest planner
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const { user } = authState;
  const formattedCreatedAt = user.createdAt
    ? new Date(user.createdAt).toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
      })
    : null;

  return (
    <div className="relative flex min-h-screen flex-col bg-gradient-to-b from-[#082D1C] via-[#0D3E27] to-[#14532D] text-white">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#082D1C]/90 text-white backdrop-blur-md">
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
              Account
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <Link
              href="/planner"
              className="inline-flex h-9 items-center justify-center rounded-full bg-white px-4 text-xs font-semibold text-[#082D1C] shadow-xs transition-colors hover:bg-[#DCFCE7]"
            >
              Open Planner
            </Link>
            <SignOutButton className="inline-flex h-9 items-center justify-center rounded-full border border-white/25 bg-white/10 px-4 text-xs font-semibold text-white backdrop-blur-sm transition-colors hover:bg-white/20" />
          </div>
        </div>
      </header>

      <main className="relative flex flex-1 items-center justify-center overflow-hidden px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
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

        <div className="relative w-full max-w-2xl space-y-6">
          <div className="text-center sm:text-left">
            <p className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3.5 py-1 text-xs font-medium text-[#DCFCE7] backdrop-blur-sm">
              <span className="h-2 w-2 rounded-full bg-[#86EFAC]" />
              Your TrueWeek account
            </p>
            <h1 className="mt-4 text-3xl font-semibold tracking-tight text-white sm:text-4xl">
              Account &amp; cloud sync
            </h1>
            <p className="mt-2 text-sm leading-6 text-[#D1E7DA]">
              Your identity is verified server-side from your HTTP-only session
              cookie.
            </p>
          </div>

          <section className="rounded-[2rem] border border-white/20 bg-white p-6 text-[#082D1C] shadow-[0_32px_90px_-32px_rgba(0,0,0,0.6)] sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#DCECE1] pb-5">
              <div className="min-w-0">
                <h2 className="truncate text-xl font-semibold text-[#082D1C]">
                  {user.name || "TrueWeek student"}
                </h2>
                <p className="mt-0.5 truncate text-sm text-[#3F5E4E]">
                  {user.email || "No email on record"}
                </p>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#BBF7D0] bg-[#ECFDF5] px-3 py-1 text-xs font-semibold text-[#14532D]">
                <CheckCircleIcon className="h-3.5 w-3.5" />
                Signed in
              </span>
            </div>

            <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2">
              <div className="rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-4">
                <dt className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-[#567565]">
                  Email status
                </dt>
                <dd className="mt-1 font-semibold text-[#082D1C]">
                  {user.emailVerified ? "Verified" : "Not verified"}
                </dd>
              </div>

              <div className="rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-4">
                <dt className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-[#567565]">
                  Member since
                </dt>
                <dd className="mt-1 font-semibold text-[#082D1C]">
                  {formattedCreatedAt ?? "Active"}
                </dd>
              </div>

              <div className="rounded-2xl border border-[#DCECE1] bg-[#F6FBF7] p-4 sm:col-span-2">
                <dt className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-[#567565]">
                  Account ID
                </dt>
                <dd className="mt-1 break-all font-mono text-xs text-[#3F5E4E]">
                  {user.id}
                </dd>
              </div>
            </dl>

            <div className="mt-5 flex items-start gap-2.5 rounded-2xl border border-[#BBF7D0] bg-[#ECFDF5] px-4 py-3.5 text-xs leading-relaxed text-[#14532D]">
              <LockIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#14532D]" />
              <p>
                Your authenticated planner data — availability, fixed
                commitments, activities, progress, Week Rescue changes, and
                history — is saved to your cloud account. Any existing guest
                plan in this browser stays untouched until you choose to import
                it.
              </p>
            </div>

            <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <Link
                href="/planner"
                className="inline-flex h-11 items-center justify-center rounded-full bg-[#14532D] px-6 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#0B3622]"
              >
                Go to planner
              </Link>
              <SignOutButton
                label="Sign out of this browser"
                className="inline-flex h-11 items-center justify-center rounded-full border border-[#CFE3D6] bg-white px-6 text-xs font-semibold text-[#082D1C] transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-900"
              />
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
