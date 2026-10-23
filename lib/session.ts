import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { NextResponse } from "next/server";
import { resolveEffectiveSession } from "@/lib/admin/effective-user";

export async function requireSession() {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return {
      session: null,
      userId: null,
      actingAsTarget: false,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  // Admin "Log in as": when a fully validated act-as claim is live, serve the
  // TARGET user's identity (shared chokepoint — lib/admin/effective-user.ts).
  // With no claim this returns the original session untouched.
  const effective = await resolveEffectiveSession(session);
  return {
    session: effective.session,
    userId:
      effective.userId ?? (effective.session.user as { id: string }).id,
    /** True while an admin "Log in as" swap is live — `userId` is the target. */
    actingAsTarget: effective.actingAsTarget,
    error: null,
  };
}
