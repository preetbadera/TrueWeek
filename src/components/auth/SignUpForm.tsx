"use client";

import Link from "next/link";
import { useActionState, useState, type FormEvent } from "react";
import { signUpAction } from "@/app/auth/actions";
import { CheckCircleIcon } from "@/components/Icons";
import {
  AUTH_MIN_PASSWORD_LENGTH,
  validateSignUpInput,
  type AuthActionState,
  type AuthFieldErrors,
} from "@/lib/auth/validation";

interface SignUpFormProps {
  nextPath: string;
  backendUnavailableMessage?: string;
}

const initialState: AuthActionState = { status: "idle" };

export default function SignUpForm({
  nextPath,
  backendUnavailableMessage,
}: SignUpFormProps) {
  const [state, formAction, isPending] = useActionState(
    signUpAction,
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
    const validation = validateSignUpInput({
      name: String(formData.get("name") ?? ""),
      email: String(formData.get("email") ?? ""),
      password: String(formData.get("password") ?? ""),
      confirmPassword: String(formData.get("confirmPassword") ?? ""),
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

  if (state.status === "verification_required") {
    return (
      <div className="space-y-4">
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-2xl border border-[#BBF7D0] bg-[#ECFDF5] px-4 py-3.5 text-sm text-[#14532D]"
        >
          <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1 text-xs leading-relaxed">
            <p className="font-semibold">Check your email</p>
            <p>{state.message}</p>
          </div>
        </div>
        <Link
          href="/sign-in"
          className="inline-flex h-11 w-full items-center justify-center rounded-full bg-[#14532D] px-5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#0B3622]"
        >
          Go to sign in
        </Link>
      </div>
    );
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
          htmlFor="signup-name"
          className="block text-xs font-semibold text-[#082D1C]"
        >
          Full name
        </label>
        <input
          id="signup-name"
          name="name"
          type="text"
          autoComplete="name"
          required
          defaultValue={state.values?.name ?? ""}
          aria-invalid={Boolean(fieldErrors.name)}
          aria-describedby={fieldErrors.name ? "signup-name-error" : undefined}
          placeholder="Your name"
          onChange={() => {
            if (clientErrors.name) {
              setClientErrors((prev) => ({ ...prev, name: undefined }));
              setClientMessage(null);
            }
          }}
          className={`mt-1.5 block h-11 w-full rounded-xl border px-3.5 text-sm text-[#082D1C] placeholder:text-[#7A9888] focus:bg-white focus:outline-none focus:ring-2 ${
            fieldErrors.name
              ? "border-rose-400 bg-white focus:border-rose-500 focus:ring-rose-200"
              : "border-[#CFE3D6] bg-[#F6FBF7] focus:border-[#14532D] focus:ring-[#DCFCE7]"
          }`}
        />
        {fieldErrors.name && (
          <p
            id="signup-name-error"
            className="mt-1.5 text-xs font-medium text-rose-700"
          >
            {fieldErrors.name}
          </p>
        )}
      </div>

      <div>
        <label
          htmlFor="signup-email"
          className="block text-xs font-semibold text-[#082D1C]"
        >
          Email address
        </label>
        <input
          id="signup-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          defaultValue={state.values?.email ?? ""}
          aria-invalid={Boolean(fieldErrors.email)}
          aria-describedby={fieldErrors.email ? "signup-email-error" : undefined}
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
            id="signup-email-error"
            className="mt-1.5 text-xs font-medium text-rose-700"
          >
            {fieldErrors.email}
          </p>
        )}
      </div>

      <div>
        <div className="flex items-center justify-between">
          <label
            htmlFor="signup-password"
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
          id="signup-password"
          name="password"
          type={showPassword ? "text" : "password"}
          autoComplete="new-password"
          required
          aria-invalid={Boolean(fieldErrors.password)}
          aria-describedby={
            fieldErrors.password
              ? "signup-password-error"
              : "signup-password-hint"
          }
          placeholder={`At least ${AUTH_MIN_PASSWORD_LENGTH} characters`}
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
        {fieldErrors.password ? (
          <p
            id="signup-password-error"
            className="mt-1.5 text-xs font-medium text-rose-700"
          >
            {fieldErrors.password}
          </p>
        ) : (
          <p id="signup-password-hint" className="mt-1.5 text-[11px] text-[#567565]">
            Use {AUTH_MIN_PASSWORD_LENGTH}–128 characters.
          </p>
        )}
      </div>

      <div>
        <label
          htmlFor="signup-confirm-password"
          className="block text-xs font-semibold text-[#082D1C]"
        >
          Confirm password
        </label>
        <input
          id="signup-confirm-password"
          name="confirmPassword"
          type={showPassword ? "text" : "password"}
          autoComplete="new-password"
          required
          aria-invalid={Boolean(fieldErrors.confirmPassword)}
          aria-describedby={
            fieldErrors.confirmPassword
              ? "signup-confirm-password-error"
              : undefined
          }
          placeholder="Re-enter your password"
          onChange={() => {
            if (clientErrors.confirmPassword) {
              setClientErrors((prev) => ({
                ...prev,
                confirmPassword: undefined,
              }));
              setClientMessage(null);
            }
          }}
          className={`mt-1.5 block h-11 w-full rounded-xl border px-3.5 text-sm text-[#082D1C] placeholder:text-[#7A9888] focus:bg-white focus:outline-none focus:ring-2 ${
            fieldErrors.confirmPassword
              ? "border-rose-400 bg-white focus:border-rose-500 focus:ring-rose-200"
              : "border-[#CFE3D6] bg-[#F6FBF7] focus:border-[#14532D] focus:ring-[#DCFCE7]"
          }`}
        />
        {fieldErrors.confirmPassword && (
          <p
            id="signup-confirm-password-error"
            className="mt-1.5 text-xs font-medium text-rose-700"
          >
            {fieldErrors.confirmPassword}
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
            Creating account...
          </>
        ) : (
          "Create account"
        )}
      </button>

      <p className="pt-1 text-center text-xs text-[#3F5E4E]">
        Already have an account?{" "}
        <Link
          href={
            nextPath && nextPath !== "/planner"
              ? `/sign-in?next=${encodeURIComponent(nextPath)}`
              : "/sign-in"
          }
          className="font-semibold text-[#14532D] underline-offset-2 hover:text-[#0B3622] hover:underline"
        >
          Sign in
        </Link>
      </p>
    </form>
  );
}
