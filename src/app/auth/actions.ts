"use server";

/**
 * TrueWeek Authentication — Next.js Server Actions
 *
 * Strictly exports only `async` functions at runtime (Next.js 16 `use server`
 * rules). Credentials are validated server-side, exchanged directly with the
 * Amplify Gen 3 backend, and stored strictly in HTTP-only session cookies.
 * Never logs passwords, tokens, or secrets.
 */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  signInOnServer,
  signOutOnServer,
  signUpOnServer,
} from "@/lib/auth/server";
import {
  sanitizeRedirectPath,
  validateSignInInput,
  validateSignUpInput,
  type AuthActionState,
} from "@/lib/auth/validation";

export async function signInAction(
  _prevState: AuthActionState,
  formData: FormData
): Promise<AuthActionState> {
  const rawEmail = String(formData.get("email") ?? "");
  const rawPassword = String(formData.get("password") ?? "");
  const nextPath = sanitizeRedirectPath(
    typeof formData.get("next") === "string"
      ? String(formData.get("next"))
      : null,
    "/planner"
  );

  const validation = validateSignInInput({
    email: rawEmail,
    password: rawPassword,
  });

  if (!validation.ok) {
    return {
      status: "error",
      message: validation.message,
      fieldErrors: validation.fieldErrors,
      values: { email: rawEmail.trim() },
    };
  }

  const result = await signInOnServer(
    validation.data.email,
    validation.data.password
  );

  if (!result.ok) {
    return {
      status: "error",
      message: result.message,
      values: { email: validation.data.email },
    };
  }

  revalidatePath("/");
  revalidatePath("/planner");
  revalidatePath("/account");
  redirect(nextPath);
}

export async function signUpAction(
  _prevState: AuthActionState,
  formData: FormData
): Promise<AuthActionState> {
  const rawName = String(formData.get("name") ?? "");
  const rawEmail = String(formData.get("email") ?? "");
  const rawPassword = String(formData.get("password") ?? "");
  const rawConfirmPassword = String(formData.get("confirmPassword") ?? "");
  const nextPath = sanitizeRedirectPath(
    typeof formData.get("next") === "string"
      ? String(formData.get("next"))
      : null,
    "/planner"
  );

  const validation = validateSignUpInput({
    name: rawName,
    email: rawEmail,
    password: rawPassword,
    confirmPassword: rawConfirmPassword,
  });

  if (!validation.ok) {
    return {
      status: "error",
      message: validation.message,
      fieldErrors: validation.fieldErrors,
      values: {
        name: rawName.trim(),
        email: rawEmail.trim(),
      },
    };
  }

  const result = await signUpOnServer(
    validation.data.name,
    validation.data.email,
    validation.data.password
  );

  if (!result.ok) {
    return {
      status: "error",
      message: result.message,
      values: {
        name: validation.data.name,
        email: validation.data.email,
      },
    };
  }

  if (!result.sessionEstablished) {
    return {
      status: "verification_required",
      message:
        "Check your email for a verification link to finish activating your account, then sign in.",
      values: { email: validation.data.email },
    };
  }

  revalidatePath("/");
  revalidatePath("/planner");
  revalidatePath("/account");
  redirect(nextPath);
}

export async function signOutAction(formData?: FormData): Promise<void> {
  const rawRedirect = formData?.get("redirectTo");
  const redirectTo = sanitizeRedirectPath(
    typeof rawRedirect === "string" ? rawRedirect : null,
    "/sign-in?signedOut=1"
  );

  await signOutOnServer();
  revalidatePath("/");
  revalidatePath("/planner");
  revalidatePath("/account");
  redirect(redirectTo);
}
