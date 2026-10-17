"use client";

import { useSession } from "next-auth/react";

/**
 * Who the planner's localStorage layout belongs to: `u:<userId>` for a signed-in
 * viewer, `anon` without one, and `null` while the session is still loading
 * (callers hold off reading storage until then, so a viewer never sees another
 * account's layout for a frame).
 *
 * The try/catch is deliberate: `useSession` THROWS outside a
 * `<SessionProvider>` (component tests, harness pages mounted bare). Its own
 * hook calls run in the same order on every render of a given tree, so
 * catching the throw does not break the rules of hooks — it only turns "no
 * provider" into the `anon` scope instead of a crashed planner.
 */
export function usePlannerStorageScope(): string | null {
  let session: ReturnType<typeof useSession> | null | undefined;
  try {
    session = useSession();
  } catch {
    session = null;
  }
  if (!session) return "anon";
  if (session.status === "loading") return null;
  const id = (session.data?.user as { id?: unknown } | undefined)?.id;
  return typeof id === "string" && id ? `u:${id}` : "anon";
}
