"use client";

import { useFormStatus } from "react-dom";
import { signOutAction } from "@/app/auth/actions";

interface SignOutButtonProps {
  redirectTo?: string;
  className?: string;
  label?: string;
  pendingLabel?: string;
}

function SubmitButton({
  className,
  label,
  pendingLabel,
}: {
  className: string;
  label: string;
  pendingLabel: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className={`${className} disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer`}
    >
      {pending ? pendingLabel : label}
    </button>
  );
}

export default function SignOutButton({
  redirectTo = "/sign-in?signedOut=1",
  className = "inline-flex h-10 items-center justify-center rounded-xl border border-[#D8D3C9] bg-white px-4 text-xs font-semibold text-[#18181B] transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-900",
  label = "Sign out",
  pendingLabel = "Signing out...",
}: SignOutButtonProps) {
  return (
    <form action={signOutAction} className="inline-flex">
      <input type="hidden" name="redirectTo" value={redirectTo} />
      <SubmitButton
        className={className}
        label={label}
        pendingLabel={pendingLabel}
      />
    </form>
  );
}
