"use client";

/**
 * Persistent read-only "Preview as a team-member role" banner.
 *
 * Mounted once in the authenticated app shell (components/layout/AppLayout.tsx),
 * BESIDE the View-as ImpersonationBanner. The `rc_preview_role` cookie is
 * httpOnly, so usePreviewRoleStatus polls GET /api/org/preview-role/status to
 * learn whether an owner is previewing a seat, that seat's role, and the
 * previewed member's display name.
 *
 * Shares the WARNING tone with the other read-only modes (view-as, student
 * view) and is set apart by its copy, not by a private hue: the redesign gives
 * every shell banner one row primitive and one semantic tone scale
 * (components/layout/BannerRow.tsx). Only the admin act-as row, which can
 * WRITE as someone else, gets the danger tone. While previewing, the middleware blocks every
 * non-GET /api/ request (the security boundary) and requireOrgSession caps the
 * owner's effective teamRole — this banner is the visible affordance + exit.
 */
import { useCallback, useState } from "react";
import { usePathname } from "next/navigation";
import { Eye, LogOut } from "lucide-react";
import { BannerRow, BannerButton } from "@/components/layout/BannerRow";
import { usePreviewRoleStatus } from "@/lib/org/use-preview-role-status";

const EXIT_PATH = "/api/org/preview-role/exit";
const HOME_FALLBACK = "/brand/dashboard";

/** "VA" → "VA"; "HEAD_EDITOR" → "Head Editor"; "MANAGER" → "Manager". */
function roleLabel(role: string | null): string {
  if (!role) return "team member";
  if (role === "VA") return "VA";
  return role
    .toLowerCase()
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function PreviewRoleBanner() {
  // The status poll is shared with the workspace dashboards, which need the
  // previewed member's name for their greeting — see
  // lib/org/use-preview-role-status.ts.
  const pathname = usePathname();
  // Re-poll on navigation: this banner outlives route changes, and a preview
  // can be started from any of them.
  const status = usePreviewRoleStatus(pathname ?? "");
  const [exiting, setExiting] = useState(false);

  const handleExit = useCallback(async () => {
    if (exiting) return;
    setExiting(true);
    let home = status.home ?? HOME_FALLBACK;
    try {
      const res = await fetch(EXIT_PATH, { method: "POST" });
      const data = (await res.json().catch(() => null)) as { home?: unknown } | null;
      if (data && typeof data.home === "string") home = data.home;
    } catch {
      /* navigate away regardless — the cookie is cleared server-side */
    } finally {
      window.location.assign(home);
    }
  }, [exiting, status.home]);

  if (!status.previewing) return null;

  return (
    <BannerRow
      tone="warning"
      emphasis="identity"
      icon={Eye}
      testId="preview-role-banner"
      action={
        <BannerButton type="button" onClick={handleExit} disabled={exiting}>
          <LogOut className="h-3 w-3" aria-hidden="true" />
          {exiting ? "Exiting\u2026" : "Exit preview"}
        </BannerButton>
      }
    >
      Viewing as{" "}
      <span className="font-medium text-themed">
        {status.name ?? "team member"}
      </span>{" "}
      ({roleLabel(status.role)}) — read-only
    </BannerRow>
  );
}
