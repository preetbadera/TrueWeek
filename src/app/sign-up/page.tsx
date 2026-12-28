import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import AuthShell from "@/components/auth/AuthShell";
import SignUpForm from "@/components/auth/SignUpForm";
import { getCurrentUser } from "@/lib/auth/server";
import { sanitizeRedirectPath } from "@/lib/auth/validation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Create account — TrueWeek",
  description:
    "Create your TrueWeek account to plan around classes, work, and real free time.",
};

interface SignUpPageProps {
  searchParams: Promise<{
    next?: string | string[];
  }>;
}

export default async function SignUpPage({ searchParams }: SignUpPageProps) {
  const params = await searchParams;
  const nextPath = sanitizeRedirectPath(params.next, "/planner");
  const authState = await getCurrentUser();

  if (authState.status === "authenticated") {
    redirect(nextPath);
  }

  return (
    <AuthShell
      badge="Get started"
      title="Create your account"
      subtitle="Sign up with your email to set up your TrueWeek account."
      footer={
        <>
          Want to try it first?{" "}
          <Link
            href="/planner"
            className="font-semibold text-[#14532D] underline-offset-2 hover:underline"
          >
            Open the planner as a guest
          </Link>
        </>
      }
    >
      <SignUpForm
        nextPath={nextPath}
        backendUnavailableMessage={
          authState.status === "unavailable" ? authState.message : undefined
        }
      />
    </AuthShell>
  );
}
