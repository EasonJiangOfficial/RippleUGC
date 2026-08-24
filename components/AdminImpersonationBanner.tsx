"use client";

/**
 * Persistent admin "Log in as" banner.
 *
 * Mounted in the authenticated app shell (components/layout/AppLayout.tsx).
 * The `admin_impersonation` cookie is httpOnly, so this client component asks
 * GET /api/admin/impersonate/status whether a live act-as session is in
 * effect and who the target is.
 *
 * Visually DISTINCT from the read-only view-as / preview / student-view rows:
 * this is the only shell banner on the DANGER tone, because it is the only one
 * where mutations actually land on someone else's account. The three read-only
 * modes share the warning tone (components/layout/BannerRow.tsx).
 * The Exit button POSTs /api/admin/impersonate/exit,
 * which stamps the audit row's endedAt (server-side revocation) and clears
 * the cookie, then returns the admin to /admin.
 *
 * Self-contained (no provider/children wrapper) — it renders nothing when no
 * act-as session is live, so it can be mounted unconditionally.
 */
import React, { useCallback, useState } from "react";
import { ShieldAlert, LogOut } from "lucide-react";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import { BannerRow, BannerButton } from "@/components/layout/BannerRow";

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
    <BannerRow
      tone="danger"
      emphasis="identity"
      icon={ShieldAlert}
      testId="admin-impersonation-banner"
      action={
        <BannerButton type="button" onClick={handleExit} disabled={exiting}>
          <LogOut className="h-3 w-3" aria-hidden="true" />
          {exiting ? "Exiting\u2026" : "Exit"}
        </BannerButton>
      }
    >
      Logged in as{" "}
      <span className="font-medium text-themed">
        {target.name || target.email}
      </span>{" "}
      (admin session)
    </BannerRow>
  );
}
