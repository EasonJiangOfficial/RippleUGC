"use client";

/**
 * Persistent admin "Log in as" banner.
 *
 * Mounted in the authenticated app shell (components/layout/AppLayout.tsx).
 * The `admin_impersonation` cookie is httpOnly, so this client component asks
 * GET /api/admin/impersonate/status whether a live act-as session is in
 * effect and who the target is.
 *
 * Visually DISTINCT from the warning-fill read-only community ImpersonationBanner:
 * this one is danger-fill (a full act-as session with mutations allowed deserves
 * the loudest treatment). The Exit button POSTs /api/admin/impersonate/exit,
 * which stamps the audit row's endedAt (server-side revocation) and clears
 * the cookie, then returns the admin to /admin.
 *
 * Self-contained (no provider/children wrapper) — it renders nothing when no
 * act-as session is live, so it can be mounted unconditionally.
 */
import React, { useCallback, useState } from "react";
import { ShieldAlert, LogOut } from "lucide-react";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";

const EXIT_PATH = "/api/admin/impersonate/exit";
const ADMIN_HOME = "/admin";

export function AdminImpersonationBanner() {
  const { impersonating, target } = useAdminImpersonationStatus();
  const [exiting, setExiting] = useState(false);

  const handleExit = useCallback(async () => {
    if (exiting) return;
    setExiting(true);
    let home = ADMIN_HOME;
    try {
      const res = await fetch(EXIT_PATH, { method: "POST" });
      const data = (await res.json().catch(() => null)) as {
        home?: unknown;
      } | null;
      if (data && typeof data.home === "string") home = data.home;
    } catch {
      // Even on failure, navigate away; the audit row close is what revokes
      // the session server-side, and a stale cookie simply stops validating.
    } finally {
      // Full navigation so the cleared cookie is re-read by the server and
      // the admin lands back on the admin panel as themself.
      window.location.assign(home);
    }
  }, [exiting]);

  if (!impersonating || !target) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-x-0 top-0 z-[61] flex items-center justify-center gap-3 border-b border-[color-mix(in_srgb,var(--danger-fill-label)_40%,transparent)] bg-[var(--danger-fill)] px-4 py-2 text-sm font-medium text-[var(--danger-fill-label)]"
    >
      <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="truncate">
        Logged in as{" "}
        <span className="font-semibold">
          {target.name || target.email}
        </span>{" "}
        (admin session)
      </span>
      <button
        type="button"
        onClick={handleExit}
        disabled={exiting}
        className="ml-2 inline-flex items-center gap-1.5 rounded-md bg-[var(--loud)] px-3 py-1 text-xs font-semibold text-[var(--loud-text)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
        {exiting ? "Exiting…" : "Exit"}
      </button>
    </div>
  );
}
