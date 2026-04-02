import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { NextResponse } from "next/server";

/**
 * Checks whether the currently logged-in user has adminRole === "ADMIN".
 *
 * The JWT callback in lib/auth.ts must forward `adminRole` onto the token
 * (see the patch applied there). This function reads it from the session.
 */
export async function requireAdmin(): Promise<{
  userId: string | null;
  error: NextResponse | null;
}> {
  const session = await getServerSession(authOptions);

  if (!session?.user) {
    return {
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  const user = session.user as { id: string; adminRole?: string };

  if (user.adminRole !== "ADMIN") {
    return {
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    };
  }

  return { userId: user.id, error: null };
}

/**
 * Backward-compatible helper — returns true only when the session user is an
 * ADMIN. Replaces the old HMAC-cookie approach.
 */
export async function isAdminAuthenticated(): Promise<boolean> {
  const { error } = await requireAdmin();
  return error === null;
}
