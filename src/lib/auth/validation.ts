/**
 * TrueWeek Authentication — Shared Pure Validation & Safe Types
 *
 * Browser-safe and server-safe. Contains zero Node.js APIs, zero secrets,
 * and zero session token fields.
 */

export const AUTH_MIN_PASSWORD_LENGTH = 8;
export const AUTH_MAX_PASSWORD_LENGTH = 128;
export const AUTH_MIN_NAME_LENGTH = 2;
export const AUTH_MAX_NAME_LENGTH = 80;
export const AUTH_MAX_EMAIL_LENGTH = 254;

/** Minimal client-safe representation of an authenticated user. */
export interface AuthUser {
  id: string;
  email: string | null;
  name: string | null;
  emailVerified: boolean;
  createdAt: string;
}

export type ServerAuthState =
  | {
      status: "authenticated";
      user: AuthUser;
    }
  | {
      status: "unauthenticated";
      user: null;
    }
  | {
      status: "unavailable";
      user: null;
      message: string;
    };

export interface AuthFieldErrors {
  name?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
}

export interface AuthActionState {
  status: "idle" | "error" | "verification_required";
  message?: string;
  fieldErrors?: AuthFieldErrors;
  /** Non-sensitive fields preserved on validation error (never passwords). */
  values?: {
    name?: string;
    email?: string;
  };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateSignInInput(input: {
  email: string;
  password: string;
}): { ok: true; data: { email: string; password: string } } | { ok: false; fieldErrors: AuthFieldErrors; message: string } {
  const fieldErrors: AuthFieldErrors = {};
  const email = normalizeEmail(input.email);
  const password = input.password;

  if (!email) {
    fieldErrors.email = "Enter your email address.";
  } else if (email.length > AUTH_MAX_EMAIL_LENGTH || !EMAIL_RE.test(email)) {
    fieldErrors.email = "Enter a valid email address.";
  }

  if (!password) {
    fieldErrors.password = "Enter your password.";
  } else if (password.length > AUTH_MAX_PASSWORD_LENGTH) {
    fieldErrors.password = `Password must be ${AUTH_MAX_PASSWORD_LENGTH} characters or fewer.`;
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      fieldErrors,
      message: "Please check the highlighted fields and try again.",
    };
  }

  return { ok: true, data: { email, password } };
}

export function validateSignUpInput(input: {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
}): {
  ok: true;
  data: { name: string; email: string; password: string };
} | {
  ok: false;
  fieldErrors: AuthFieldErrors;
  message: string;
} {
  const fieldErrors: AuthFieldErrors = {};
  const name = input.name.trim();
  const email = normalizeEmail(input.email);
  const password = input.password;
  const confirmPassword = input.confirmPassword;

  if (!name) {
    fieldErrors.name = "Enter your name.";
  } else if (name.length < AUTH_MIN_NAME_LENGTH) {
    fieldErrors.name = `Name must be at least ${AUTH_MIN_NAME_LENGTH} characters.`;
  } else if (name.length > AUTH_MAX_NAME_LENGTH) {
    fieldErrors.name = `Name must be ${AUTH_MAX_NAME_LENGTH} characters or fewer.`;
  }

  if (!email) {
    fieldErrors.email = "Enter your email address.";
  } else if (email.length > AUTH_MAX_EMAIL_LENGTH || !EMAIL_RE.test(email)) {
    fieldErrors.email = "Enter a valid email address.";
  }

  if (!password) {
    fieldErrors.password = "Create a password.";
  } else if (password.length < AUTH_MIN_PASSWORD_LENGTH) {
    fieldErrors.password = `Password must be at least ${AUTH_MIN_PASSWORD_LENGTH} characters.`;
  } else if (password.length > AUTH_MAX_PASSWORD_LENGTH) {
    fieldErrors.password = `Password must be ${AUTH_MAX_PASSWORD_LENGTH} characters or fewer.`;
  }

  if (!confirmPassword) {
    fieldErrors.confirmPassword = "Confirm your password.";
  } else if (password !== confirmPassword) {
    fieldErrors.confirmPassword = "Passwords do not match.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      fieldErrors,
      message: "Please check the highlighted fields and try again.",
    };
  }

  return { ok: true, data: { name, email, password } };
}

/**
 * Ensures post-auth redirects stay on a safe relative path within this app.
 * Blocks protocol-relative URLs (`//evil.com`), backslashes, and control chars.
 */
export function sanitizeRedirectPath(
  raw: string | string[] | null | undefined,
  fallback = "/planner"
): string {
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  if (typeof candidate !== "string") return fallback;

  const trimmed = candidate.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return fallback;
  if (trimmed.includes("\\") || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return fallback;
  }

  // Prevent redirect loops back to auth entry pages.
  if (
    trimmed === "/sign-in" ||
    trimmed.startsWith("/sign-in?") ||
    trimmed === "/sign-up" ||
    trimmed.startsWith("/sign-up?")
  ) {
    return fallback;
  }

  return trimmed;
}

/**
 * Maps Amplify Gen 3 / BetterAuth error codes to plain, user-friendly text
 * without exposing raw server details, stack traces, or credentials.
 */
export function mapAuthErrorMessage(
  code: string | undefined,
  status?: number
): string {
  switch (code) {
    case "INVALID_EMAIL_OR_PASSWORD":
    case "invalid_credentials":
      return "Incorrect email or password. Please check your details and try again.";
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
    case "USER_ALREADY_EXISTS":
    case "email_exists":
    case "user_already_exists":
      return "An account with this email already exists. Try signing in instead.";
    case "PASSWORD_TOO_SHORT":
    case "weak_password":
      return `Password must be at least ${AUTH_MIN_PASSWORD_LENGTH} characters long.`;
    case "PASSWORD_TOO_LONG":
      return `Password must be ${AUTH_MAX_PASSWORD_LENGTH} characters or fewer.`;
    case "INVALID_EMAIL":
    case "email_address_invalid":
      return "Please enter a valid email address.";
    case "EMAIL_NOT_VERIFIED":
    case "email_not_confirmed":
      return "Please verify your email address before signing in.";
    case "BANNED_USER":
    case "user_banned":
      return "This account cannot sign in right now. Please contact support.";
    case "EMAIL_PASSWORD_SIGN_UP_DISABLED":
    case "signup_disabled":
      return "New account registration is currently disabled.";
    case "EMAIL_PASSWORD_DISABLED":
      return "Email and password sign-in is currently disabled.";
    case "over_request_rate_limit":
    case "over_email_send_rate_limit":
      return "Too many attempts. Please wait a minute and try again.";
    case "DATABASE_UNAVAILABLE":
    case "DATABASE_CONNECTION_LIMIT":
      return "The authentication service is temporarily busy. Please try again in a moment.";
    case "INVALID_ORIGIN":
    case "MISSING_OR_NULL_ORIGIN":
      return "This sign-in request could not be verified from the current origin.";
    case "VALIDATION_ERROR":
      return "Please check your details and try again.";
    default:
      if (status === 401) {
        return "Incorrect email or password. Please check your details and try again.";
      }
      if (status === 429) {
        return "Too many attempts. Please wait a minute and try again.";
      }
      if (status === 0) {
        return "Unable to connect. Please check your connection and try again.";
      }
      if (status && status >= 500) {
        return "The authentication service is temporarily unavailable. Please try again shortly.";
      }
      return "Unable to complete your request right now. Please try again.";
  }
}
