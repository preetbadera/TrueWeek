import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import AuthShell from "@/components/auth/AuthShell";
import SignInForm from "@/components/auth/SignInForm";
import { getCurrentUser } from "@/lib/auth/server";
import { sanitizeRedirectPath } from "@/lib/auth/validation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign in — TrueWeek",
  description:
    "Sign in to your TrueWeek account to manage your realistic weekly plan.",
};

interface SignInPageProps {
  searchParams: Promise<{
    next?: string | string[];
    signedOut?: string | string[];
  }>;
}

export default async function SignInPage({ searchParams }: SignInPageProps) {
  const params = await searchParams;
  const nextPath = sanitizeRedirectPath(params.next, "/planner");
  const signedOutNotice = params.signedOut === "1";
  const authState = await getCurrentUser();

  if (authState.status === "authenticated") {
    redirect(nextPath);
  }

  return (
    <AuthShell
      badge="Sign in"
      title="Welcome back"
      subtitle="Enter your email and password to access your TrueWeek account."
      footer={
        <>
          Just exploring?{" "}
          <Link
            href="/planner"
            className="font-semibold text-[#14532D] underline-offset-2 hover:underline"
          >
            Open the planner in guest mode
          </Link>
        </>
      }
    >
      <SignInForm
        nextPath={nextPath}
        signedOutNotice={signedOutNotice}
        redirectNotice={nextPath === "/account"}
        backendUnavailableMessage={
          authState.status === "unavailable" ? authState.message : undefined
        }
      />
    </AuthShell>
  );
}
