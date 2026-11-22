/**
 * Shutdown mode. Owner, 2026-11-22: "Pause all posting and prevent people from
 * logging into their accounts. I am shutting down Ripple."
 *
 * The switch is `SiteSettings.maintenanceMode` (admin → Settings, "Shut down
 * Ripple"). While it is on, only FULL admins (`adminRole === "ADMIN"`, the same
 * bar as bare `requireAdmin()`) may sign in or keep a session. Scoped admins
 * (partner grants) are not full admins and are shut out too.
 *
 * Where it is enforced (each one is a separate entry point):
 *   - lib/auth.ts `signIn` + `authorizeCredentials` — no new sign-in.
 *   - lib/auth.ts `jwt`/`session` — an existing non-admin cookie yields no
 *     session, so every `getServerSession` caller sees a signed-out user.
 *   - lib/shutdown-edge.ts (middleware) — pages redirect to /shutdown, APIs 503.
 *   - /api/auth/2fa/start, /api/auth/register, lib/mcp/auth.ts, the Discord
 *     interactions webhook, lib/review-link/resolve.ts.
 * Webhooks and crons are not logins and keep working.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { SHUTDOWN_MESSAGE } from "@/lib/shutdown-edge";

export { SHUTDOWN_MESSAGE, SHUTDOWN_PAGE_PATH } from "@/lib/shutdown-edge";
/** How long one read of the switch is trusted, per server instance. */
export const SHUTDOWN_CACHE_MS = 30_000;
/** After a failed read, retry this soon instead of waiting a full cache window. */
const SHUTDOWN_ERROR_RETRY_MS = 5_000;

let cached: { value: boolean; expiresAt: number } | null = null;

/**
 * Whether Ripple is shut down. Never throws. On a failed read it returns the
 * last value it saw, else `false` (a cold instance with no database cannot
 * serve a session anyway, so `false` opens nothing).
 */
export async function isShutDown(now: number = Date.now()): Promise<boolean> {
  if (cached && now < cached.expiresAt) return cached.value;
  try {
    const row = await prisma.siteSettings.findUnique({
      where: { id: "default" },
      select: { maintenanceMode: true },
    });
    cached = { value: row?.maintenanceMode === true, expiresAt: now + SHUTDOWN_CACHE_MS };
  } catch (err) {
    console.error(
      "[shutdown] SiteSettings read failed, keeping the last value:",
      err instanceof Error ? err.message : "unknown error",
    );
    cached = { value: cached?.value ?? false, expiresAt: now + SHUTDOWN_ERROR_RETRY_MS };
  }
  return cached.value;
}

/** Drop the cache (the admin toggle calls this so its own instance flips at once). */
export function resetShutdownCache(): void {
  cached = null;
}

/** The one admin bar that survives a shutdown. */
export function isFullAdmin(adminRole: unknown): boolean {
  return adminRole === "ADMIN";
}

/** True when Ripple is shut down AND this account is not a full admin. */
export async function isShutOut(adminRole: unknown): Promise<boolean> {
  if (isFullAdmin(adminRole)) return false;
  return isShutDown();
}

/** The API answer for a shut-out caller. */
export function shutdownResponse(): NextResponse {
  return NextResponse.json({ error: SHUTDOWN_MESSAGE }, { status: 503 });
}
