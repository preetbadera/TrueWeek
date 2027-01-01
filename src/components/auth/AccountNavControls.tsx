"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { ServerAuthState } from "@/lib/auth/validation";
import SignOutButton from "./SignOutButton";

interface AccountNavControlsProps {
  /**
   * When provided by a Server Component (e.g. `/planner`), renders immediately
   * with zero loading flash. When omitted (e.g. static `/`), fetches verified
   * status from `/api/auth/session` with `cache: "no-store"`.
   */
  initialAuth?: ServerAuthState;
  signOutRedirectTo?: string;
  compact?: boolean;
  /** Visual variant for dark green landing page header vs light planner header. */
  variant?: "light" | "dark";
}

export default function AccountNavControls({
  initialAuth,
  signOutRedirectTo = "/sign-in?signedOut=1",
  compact = false,
  variant = "light",
}: AccountNavControlsProps) {
  const [fetchedAuth, setFetchedAuth] = useState<ServerAuthState | null>(null);

  useEffect(() => {
    if (initialAuth) return;

    let cancelled = false;
    fetch("/api/auth/session", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ServerAuthState | null) => {
        if (cancelled) return;
        if (data && typeof data.status === "string") {
          setFetchedAuth(data);
        } else {
          setFetchedAuth({ status: "unauthenticated", user: null });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFetchedAuth({ status: "unauthenticated", user: null });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [initialAuth]);

  const authState = initialAuth ?? fetchedAuth;

  if (!authState) {
    return (
      <span
        aria-live="polite"
        className={`inline-flex h-9 items-center rounded-full px-3 text-xs font-medium ${
          variant === "dark"
            ? "border border-white/15 bg-white/5 text-[#CBE5D6]"
            : "rounded-xl border border-[#E6E2D9] bg-white text-[#78716C]"
        }`}
      >
        Loading...
      </span>
    );
  }

  if (authState.status === "authenticated") {
    const displayName =
      authState.user.name?.trim() ||
      authState.user.email?.split("@")[0] ||
      "Account";

    if (variant === "dark") {
      return (
        <div className="flex items-center gap-2">
          <Link
            href="/account"
            className="inline-flex h-9 items-center justify-center gap-2 rounded-full border border-[#86EFAC]/40 bg-[#86EFAC]/15 px-4 text-xs font-semibold text-white transition-colors hover:bg-[#86EFAC]/25"
          >
            <span
              className="h-1.5 w-1.5 rounded-full bg-[#86EFAC]"
              aria-hidden="true"
            />
            <span className="max-w-[130px] truncate">{displayName}</span>
          </Link>
        </div>
      );
    }

    if (compact) {
      return (
        <Link
          href="/account"
          className="inline-flex h-9 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-semibold text-[#14532D] transition-colors hover:bg-emerald-100/70"
        >
          {displayName}
        </Link>
      );
    }

    return (
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href="/account"
          className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-semibold text-[#14532D] transition-colors hover:bg-emerald-100/70"
        >
          <span
            className="h-2 w-2 rounded-full bg-[#14532D]"
            aria-hidden="true"
          />
          <span className="max-w-[140px] truncate">{displayName}</span>
        </Link>
        <SignOutButton
          redirectTo={signOutRedirectTo}
          className="inline-flex h-10 items-center justify-center rounded-xl border border-[#D8D3C9] bg-white px-3.5 text-xs font-semibold text-[#44403C] transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-900"
        />
      </div>
    );
  }

  if (authState.status === "unavailable") {
    return (
      <span
        role="status"
        title={authState.message}
        className={`inline-flex items-center gap-1.5 font-medium ${
          variant === "dark"
            ? "h-9 rounded-full border border-amber-300/40 bg-amber-400/15 px-3.5 text-xs text-amber-100"
            : compact
              ? "h-9 rounded-xl border border-amber-200 bg-amber-50 px-3 text-xs text-amber-900"
              : "h-10 rounded-xl border border-amber-200 bg-amber-50 px-3.5 text-xs text-amber-900"
        }`}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            variant === "dark" ? "bg-amber-300" : "bg-amber-600"
          }`}
          aria-hidden="true"
        />
        <span>Session unavailable</span>
      </span>
    );
  }

  if (variant === "dark") {
    return (
      <div className="flex items-center gap-2">
        <Link
          href="/sign-in"
          className="inline-flex h-9 items-center justify-center rounded-full px-3.5 text-xs font-semibold text-white/90 transition-colors hover:bg-white/10 hover:text-white"
        >
          Log in
        </Link>
        <Link
          href="/sign-up"
          className="inline-flex h-9 items-center justify-center rounded-full bg-white px-4 text-xs font-semibold text-[#082D1C] shadow-xs transition-colors hover:bg-[#DCFCE7]"
        >
          Sign up
        </Link>
      </div>
    );
  }

  if (compact) {
    return (
      <Link
        href="/sign-in"
        className="inline-flex h-9 items-center justify-center rounded-xl border border-[#D8D3C9] bg-white px-3.5 text-xs font-semibold text-[#18181B] transition-colors hover:border-[#B9B2A6] hover:bg-[#F3F1EC]"
      >
        Sign in
      </Link>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Link
        href="/sign-in"
        className="inline-flex h-10 items-center justify-center rounded-xl border border-[#D8D3C9] bg-white px-3.5 text-xs font-semibold text-[#18181B] transition-colors hover:border-[#B9B2A6] hover:bg-[#F3F1EC]"
      >
        Sign in
      </Link>
      <Link
        href="/sign-up"
        className="hidden h-10 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-semibold text-[#14532D] transition-colors hover:bg-emerald-100/70 sm:inline-flex"
      >
        Sign up
      </Link>
    </div>
  );
}
