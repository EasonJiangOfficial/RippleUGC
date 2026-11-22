import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { NextResponse } from "next/server";
import { resolveEffectiveSession } from "@/lib/admin/effective-user";
import { currentMcpActor } from "@/lib/mcp/actor";
import { isShutDown, shutdownResponse } from "@/lib/shutdown";

export async function requireSession() {
  const actor = currentMcpActor();
  if (actor)
    return {
      session: actor.session,
      userId: actor.userId,
      actingAsTarget: false,
      error: null,
    };
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return {
      session: null,
      userId: null,
      actingAsTarget: false,
      // Shutdown mode drops every non-admin session (lib/auth.ts), so a
      // missing session then answers 503 "Ripple has shut down", not 401.
      error: (await isShutDown())
        ? shutdownResponse()
        : NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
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
