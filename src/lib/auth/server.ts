/**
 * TrueWeek Authentication — Server-Only Session Boundary
 *
 * Strictly server-side (`next/headers` + `@aws-amplifygen3/auth-js/server`).
 * Never import this file into Client Components or browser bundles.
 *
 * Session design (per AWS Amplify Gen 3 backend-sdk-server.md):
 * - Server Actions POST credentials to `/auth/sign-in/email` or
 *   `/auth/sign-up/email`, extract the non-empty `*amplifygen3.session_token`
 *   cookie from `Set-Cookie`, decode it once before Next.js re-encodes it, and
 *   store it as an HTTP-only cookie (`amplifygen3.session_token` locally over
 *   HTTP, `__Host-amplifygen3.session_token` on deployed HTTPS backends).
 * - All server-side identity reads go through `createServerAuth().getUser()`.
 * - No session token, JWT, password, or publishable/admin key is ever
 *   returned to client components.
 */

import { createServerAuth } from "@aws-amplifygen3/auth-js/server";
import { cookies } from "next/headers";
import {
  mapAuthErrorMessage,
  type AuthUser,
  type ServerAuthState,
} from "./validation";

const SESSION_COOKIE_SUFFIX = "amplifygen3.session_token";
const SESSION_COOKIE_NAMES = [
  "__Host-amplifygen3.session_token",
  "__Secure-amplifygen3.session_token",
  "amplifygen3.session_token",
] as const;

/**
 * Checks whether a Next.js cookie store contains a non-empty Amplify Gen 3
 * session cookie, matching `extractSessionCookieFromResponse()`.
 *
 * NOTE: TrueWeek authenticates exclusively via HTTP-only session cookies.
 * Revisit this guard if bearer-token or another authentication mechanism
 * is ever introduced.
 */
export function hasAmplifySessionCookie(
  cookieStore: Pick<Awaited<ReturnType<typeof cookies>>, "getAll">
): boolean {
  return cookieStore
    .getAll()
    .some(
      (cookie) =>
        cookie.name.endsWith(SESSION_COOKIE_SUFFIX) &&
        typeof cookie.value === "string" &&
        cookie.value.trim().length > 0
    );
}

interface BackendAuthConfig {
  backendUrl: string;
  authBaseUrl: string;
  origin: string;
  publishableKey: string;
}

interface ParsedSessionCookie {
  name: string;
  value: string;
  options: {
    httpOnly: true;
    secure: boolean;
    sameSite: "lax";
    path: "/";
    maxAge?: number;
  };
}

function getBackendAuthConfig(): BackendAuthConfig | null {
  const rawUrl = process.env.AMPLIFY_BACKEND_URL?.trim();
  const publishableKey = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY?.trim();

  if (!rawUrl || !publishableKey) {
    return null;
  }

  try {
    const parsed = new URL(rawUrl);
    const backendUrl = rawUrl.replace(/\/+$/, "");
    return {
      backendUrl,
      authBaseUrl: `${backendUrl}/auth`,
      origin: parsed.origin,
      publishableKey,
    };
  } catch {
    return null;
  }
}

function safeDecodeCookieValue(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Extracts the active (non-empty) `session_token` cookie from the backend's
 * `Set-Cookie` headers. Skips stale empty `Max-Age=0` clearing headers emitted
 * by deployed backends before the real cookie.
 */
function extractSessionCookieFromResponse(
  response: Response
): ParsedSessionCookie | null {
  const lines = response.headers.getSetCookie();
  for (const line of lines) {
    const [pair, ...attributes] = line.split(";");
    const eqIdx = pair.indexOf("=");
    if (eqIdx <= 0) continue;

    const name = pair.slice(0, eqIdx).trim();
    const rawValue = pair.slice(eqIdx + 1);
    if (!name.endsWith(SESSION_COOKIE_SUFFIX) || !rawValue) {
      continue;
    }

    const maxAgeAttr = attributes.find((attr) =>
      attr.trim().toLowerCase().startsWith("max-age=")
    );
    const parsedMaxAge = maxAgeAttr
      ? Number(maxAgeAttr.split("=")[1]?.trim())
      : undefined;
    if (parsedMaxAge === 0) {
      continue;
    }

    return {
      name,
      value: safeDecodeCookieValue(rawValue),
      options: {
        httpOnly: true,
        secure: name.startsWith("__"),
        sameSite: "lax",
        path: "/",
        maxAge:
          parsedMaxAge !== undefined &&
          Number.isFinite(parsedMaxAge) &&
          parsedMaxAge > 0
            ? parsedMaxAge
            : undefined,
      },
    };
  }

  return null;
}

async function readErrorCode(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "code" in body) {
      const code = (body as { code?: unknown }).code;
      return typeof code === "string" ? code : undefined;
    }
  } catch {
    // Non-JSON error response; fall back to HTTP status mapping.
  }
  return undefined;
}

function toSafeAuthUser(user: {
  id: string;
  email?: string;
  name?: string;
  emailVerified?: boolean;
  created_at: string;
}): AuthUser {
  return {
    id: user.id,
    email: typeof user.email === "string" ? user.email : null,
    name: typeof user.name === "string" ? user.name : null,
    emailVerified: Boolean(user.emailVerified),
    createdAt: user.created_at,
  };
}

/**
 * Verifies the incoming request's session against the Amplify Gen 3 auth
 * backend using `createServerAuth().getUser()`. Never trusts client-supplied
 * user IDs or unvalidated cookies.
 */
export async function getCurrentUser(): Promise<ServerAuthState> {
  let cookieStore: Awaited<ReturnType<typeof cookies>>;
  try {
    cookieStore = await cookies();
    // Cookie-less requests cannot carry an Amplify HTTP-only session, so
    // classify them as anonymous guests before checking backend config or
    // contacting the auth service. Revisit if bearer-token or header auth
    // is ever introduced.
    if (!hasAmplifySessionCookie(cookieStore)) {
      return { status: "unauthenticated", user: null };
    }
  } catch {
    return {
      status: "unavailable",
      user: null,
      message: "Unable to verify your session right now.",
    };
  }

  const config = getBackendAuthConfig();
  if (!config) {
    return {
      status: "unavailable",
      user: null,
      message:
        "Authentication backend is not configured for this server process.",
    };
  }

  try {
    const auth = createServerAuth({
      baseUrl: config.authBaseUrl,
      publishableKey: config.publishableKey,
      cookies: cookieStore,
    });

    const { data, error } = await auth.getUser();

    if (error) {
      const isNetworkOrUnavailable =
        error.status === 0 || (error.status !== undefined && error.status >= 500);
      if (isNetworkOrUnavailable) {
        return {
          status: "unavailable",
          user: null,
          message: mapAuthErrorMessage(error.code, error.status),
        };
      }
      return { status: "unauthenticated", user: null };
    }

    if (!data?.user?.id) {
      return { status: "unauthenticated", user: null };
    }

    return {
      status: "authenticated",
      user: toSafeAuthUser(data.user),
    };
  } catch {
    return {
      status: "unavailable",
      user: null,
      message: "Unable to verify your session right now.",
    };
  }
}

/**
 * Convenience guard for server code that needs an authenticated user ID.
 * Returns `null` when unauthenticated or when the backend is unavailable.
 */
export async function requireAuthenticatedUser(): Promise<AuthUser | null> {
  const state = await getCurrentUser();
  return state.status === "authenticated" ? state.user : null;
}

export type ServerCredentialResult =
  | { ok: true; sessionEstablished: true }
  | { ok: true; sessionEstablished: false }
  | { ok: false; code?: string; status?: number; message: string };

/**
 * Signs an existing user in via the Amplify Gen 3 backend and writes the
 * backend's HTTP-only `session_token` cookie onto the Next.js response.
 */
export async function signInOnServer(
  email: string,
  password: string
): Promise<ServerCredentialResult> {
  const config = getBackendAuthConfig();
  if (!config) {
    return {
      ok: false,
      status: 0,
      message:
        "Authentication backend is not configured. Start the app with `aws amplifygen3 local run`.",
    };
  }

  let response: Response;
  try {
    response = await fetch(`${config.authBaseUrl}/sign-in/email`, {
      method: "POST",
      headers: {
        apikey: config.publishableKey,
        "content-type": "application/json",
        origin: config.origin,
      },
      body: JSON.stringify({ email, password }),
      cache: "no-store",
    });
  } catch {
    return {
      ok: false,
      status: 0,
      message: mapAuthErrorMessage(undefined, 0),
    };
  }

  if (!response.ok) {
    const code = await readErrorCode(response);
    return {
      ok: false,
      code,
      status: response.status,
      message: mapAuthErrorMessage(code, response.status),
    };
  }

  const parsedCookie = extractSessionCookieFromResponse(response);
  if (!parsedCookie) {
    return {
      ok: false,
      code: "NO_SESSION_COOKIE",
      status: response.status,
      message: "Sign-in succeeded, but no session cookie was issued.",
    };
  }

  const cookieStore = await cookies();
  cookieStore.set(parsedCookie.name, parsedCookie.value, parsedCookie.options);
  return { ok: true, sessionEstablished: true };
}

/**
 * Registers a new email/password account via the Amplify Gen 3 backend.
 * When email verification is disabled (default), immediately establishes the
 * HTTP-only session cookie. When enabled, returns `sessionEstablished: false`.
 */
export async function signUpOnServer(
  name: string,
  email: string,
  password: string
): Promise<ServerCredentialResult> {
  const config = getBackendAuthConfig();
  if (!config) {
    return {
      ok: false,
      status: 0,
      message:
        "Authentication backend is not configured. Start the app with `aws amplifygen3 local run`.",
    };
  }

  let response: Response;
  try {
    response = await fetch(`${config.authBaseUrl}/sign-up/email`, {
      method: "POST",
      headers: {
        apikey: config.publishableKey,
        "content-type": "application/json",
        origin: config.origin,
      },
      body: JSON.stringify({ name, email, password }),
      cache: "no-store",
    });
  } catch {
    return {
      ok: false,
      status: 0,
      message: mapAuthErrorMessage(undefined, 0),
    };
  }

  if (!response.ok) {
    const code = await readErrorCode(response);
    return {
      ok: false,
      code,
      status: response.status,
      message: mapAuthErrorMessage(code, response.status),
    };
  }

  const parsedCookie = extractSessionCookieFromResponse(response);
  if (!parsedCookie) {
    // Email verification is enabled: account created (or duplicate masked), no session yet.
    return { ok: true, sessionEstablished: false };
  }

  const cookieStore = await cookies();
  cookieStore.set(parsedCookie.name, parsedCookie.value, parsedCookie.options);
  return { ok: true, sessionEstablished: true };
}

/**
 * Revokes the current session on the Amplify Gen 3 backend (when reachable)
 * and clears all Amplify session cookies on this origin.
 */
export async function signOutOnServer(): Promise<void> {
  const cookieStore = await cookies();
  const config = getBackendAuthConfig();

  const cookiePairs: string[] = [];
  for (const name of SESSION_COOKIE_NAMES) {
    const entry = cookieStore.get(name);
    if (entry?.value) {
      cookiePairs.push(`${name}=${encodeURIComponent(entry.value)}`);
    }
  }

  if (config && cookiePairs.length > 0) {
    try {
      await fetch(`${config.authBaseUrl}/sign-out`, {
        method: "POST",
        headers: {
          apikey: config.publishableKey,
          origin: config.origin,
          cookie: cookiePairs.join("; "),
        },
        cache: "no-store",
      });
    } catch {
      // Still clear local cookies below so the user is signed out on this browser.
    }
  }

  for (const name of SESSION_COOKIE_NAMES) {
    cookieStore.set(name, "", {
      httpOnly: true,
      secure: name.startsWith("__"),
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
  }
}
