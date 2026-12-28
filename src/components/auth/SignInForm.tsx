"use client";

import Link from "next/link";
import { useActionState, useState, type FormEvent } from "react";
import { signInAction } from "@/app/auth/actions";
import { CheckCircleIcon } from "@/components/Icons";
import {
  validateSignInInput,
  type AuthActionState,
  type AuthFieldErrors,
} from "@/lib/auth/validation";

interface SignInFormProps {
  nextPath: string;
  signedOutNotice?: boolean;
  redirectNotice?: boolean;
  backendUnavailableMessage?: string;
}

const initialState: AuthActionState = { status: "idle" };

export default function SignInForm({
  nextPath,
  signedOutNotice = false,
  redirectNotice = false,
  backendUnavailableMessage,
}: SignInFormProps) {
  const [state, formAction, isPending] = useActionState(
    signInAction,
    initialState
  );
  const [showPassword, setShowPassword] = useState(false);
  const [clientErrors, setClientErrors] = useState<AuthFieldErrors>({});
  const [clientMessage, setClientMessage] = useState<string | null>(null);

  const fieldErrors =
    Object.keys(clientErrors).length > 0
      ? clientErrors
      : state.fieldErrors ?? {};
  const bannerMessage =
    clientMessage ?? (state.status === "error" ? state.message : null);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const formData = new FormData(event.currentTarget);
    const validation = validateSignInInput({
      email: String(formData.get("email") ?? ""),
      password: String(formData.get("password") ?? ""),
    });

    if (!validation.ok) {
      event.preventDefault();
      setClientErrors(validation.fieldErrors);
      setClientMessage(validation.message);
      return;
    }

    setClientErrors({});
    setClientMessage(null);
  }

  return (
    <form action={formAction} onSubmit={handleSubmit} noValidate className="space-y-4">
      <input type="hidden" name="next" value={nextPath} />

      {backendUnavailableMessage && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-950"
        >
          <p className="font-semibold">Local auth backend unavailable</p>
          <p className="mt-1">{backendUnavailableMessage}</p>
        </div>
      )}

      {signedOutNotice && !bannerMessage && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-2xl border border-[#BBF7D0] bg-[#ECFDF5] px-4 py-3 text-xs leading-relaxed text-[#14532D]"
        >
          <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <p>You have been signed out. Your local browser planner data is still safe.</p>
        </div>
      )}

      {redirectNotice && !signedOutNotice && !bannerMessage && (
        <div
          role="status"
          className="rounded-2xl border border-[#CFE3D6] bg-[#F6FBF7] px-4 py-3 text-xs leading-relaxed text-[#3F5E4E]"
        >
          Sign in to continue to your account page.
        </div>
      )}

      {bannerMessage && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-950"
        >
          {bannerMessage}
        </div>
      )}

      <div>
        <label
          htmlFor="signin-email"
          className="block text-xs font-semibold text-[#082D1C]"
        >
          Email address
        </label>
        <input
          id="signin-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          defaultValue={state.values?.email ?? ""}
          aria-invalid={Boolean(fieldErrors.email)}
          aria-describedby={fieldErrors.email ? "signin-email-error" : undefined}
          placeholder="you@university.edu"
          onChange={() => {
            if (clientErrors.email) {
              setClientErrors((prev) => ({ ...prev, email: undefined }));
              setClientMessage(null);
            }
          }}
          className={`mt-1.5 block h-11 w-full rounded-xl border px-3.5 text-sm text-[#082D1C] placeholder:text-[#7A9888] focus:bg-white focus:outline-none focus:ring-2 ${
            fieldErrors.email
              ? "border-rose-400 bg-white focus:border-rose-500 focus:ring-rose-200"
              : "border-[#CFE3D6] bg-[#F6FBF7] focus:border-[#14532D] focus:ring-[#DCFCE7]"
          }`}
        />
        {fieldErrors.email && (
          <p
            id="signin-email-error"
            className="mt-1.5 text-xs font-medium text-rose-700"
          >
            {fieldErrors.email}
          </p>
        )}
      </div>

      <div>
        <div className="flex items-center justify-between">
          <label
            htmlFor="signin-password"
            className="block text-xs font-semibold text-[#082D1C]"
          >
            Password
          </label>
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            className="text-xs font-medium text-[#14532D] hover:text-[#0B3622] hover:underline cursor-pointer"
          >
            {showPassword ? "Hide" : "Show"}
          </button>
        </div>
        <input
          id="signin-password"
          name="password"
          type={showPassword ? "text" : "password"}
          autoComplete="current-password"
          required
          aria-invalid={Boolean(fieldErrors.password)}
          aria-describedby={
            fieldErrors.password ? "signin-password-error" : undefined
          }
          placeholder="Enter your password"
          onChange={() => {
            if (clientErrors.password) {
              setClientErrors((prev) => ({ ...prev, password: undefined }));
              setClientMessage(null);
            }
          }}
          className={`mt-1.5 block h-11 w-full rounded-xl border px-3.5 text-sm text-[#082D1C] placeholder:text-[#7A9888] focus:bg-white focus:outline-none focus:ring-2 ${
            fieldErrors.password
              ? "border-rose-400 bg-white focus:border-rose-500 focus:ring-rose-200"
              : "border-[#CFE3D6] bg-[#F6FBF7] focus:border-[#14532D] focus:ring-[#DCFCE7]"
          }`}
        />
        {fieldErrors.password && (
          <p
            id="signin-password-error"
            className="mt-1.5 text-xs font-medium text-rose-700"
          >
            {fieldErrors.password}
          </p>
        )}
      </div>

      <button
        type="submit"
        disabled={isPending}
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#14532D] px-5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#0B3622] disabled:cursor-not-allowed disabled:opacity-65 cursor-pointer"
      >
        {isPending ? (
          <>
            <span
              className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
              aria-hidden="true"
            />
            Signing in...
          </>
        ) : (
          "Sign in"
        )}
      </button>

      <p className="pt-1 text-center text-xs text-[#3F5E4E]">
        New to TrueWeek?{" "}
        <Link
          href={
            nextPath && nextPath !== "/planner"
              ? `/sign-up?next=${encodeURIComponent(nextPath)}`
              : "/sign-up"
          }
          className="font-semibold text-[#14532D] underline-offset-2 hover:text-[#0B3622] hover:underline"
        >
          Create an account
        </Link>
      </p>
    </form>
  );
}
