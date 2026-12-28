import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

/**
 * Returns only the verified non-sensitive user profile (or unauthenticated
 * status) for client header controls. Never returns tokens, cookies, or secrets.
 */
export async function GET() {
  const state = await getCurrentUser();
  return NextResponse.json(state, {
    status: 200,
    headers: {
      "Cache-Control": "no-store, max-age=0",
    },
  });
}
