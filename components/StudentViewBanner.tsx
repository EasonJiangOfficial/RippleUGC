"use client";

/**
 * Persistent read-only "Student view" banner.
 *
 * Mounted once in the authenticated app shell (components/layout/AppLayout.tsx),
 * BESIDE the View-as ImpersonationBanner and the PreviewRoleBanner. The
 * `rc_student_view` cookie is httpOnly, so this polls
 * GET /api/community/student-view/status to learn whether a preview is live and
 * which community it is bound to.
 *
 * Shares the WARNING tone with the other two read-only modes; the redesign gives
 * every shell banner one row primitive and one semantic tone scale
 * (components/layout/BannerRow.tsx), so what distinguishes the three is their
 * copy and icon rather than a private hue. The "Read-only" chip stays: it is the
 * one signal a viewer must be able to catch without reading a sentence.
 *
 * The mobile-only duplicate of the disambiguation sentence is gone. It existed
 * because the sentence was hidden below `sm`; the row now carries the SAME full
 * sentence at every width, so the copy is unchanged and the duplicate DOM is not.
 *
 * WHY IT IS APP-WIDE, not scoped to the community page: while the cookie is
 * present the middleware blocks every non-GET /api/ request app-wide. A viewer
 * who wanders off to another page must still see that they are read-only and be
 * able to leave, or their next save anywhere 403s for no visible reason.
 *
 * The copy is deliberately blunt about the one thing a viewer must never have to
 * wonder: whether they are looking at real member data or their own preview.
 */
import { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { GraduationCap, LogOut } from "lucide-react";
import { BannerRow, BannerButton } from "@/components/layout/BannerRow";

interface StudentViewStatus {
  previewing: boolean;
  communityName: string | null;
}

const STATUS_PATH = "/api/community/student-view/status";
const EXIT_PATH = "/api/community/student-view/exit";
const HOME_FALLBACK = "/dashboard";

export function StudentViewBanner() {
  const pathname = usePathname();
  const [status, setStatus] = useState<StudentViewStatus>({
    previewing: false,
    communityName: null,
  });
  const [exiting, setExiting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(STATUS_PATH, { cache: "no-store" });
      if (!res.ok) {
        setStatus({ previewing: false, communityName: null });
        return;
      }
      const data = (await res.json()) as Partial<StudentViewStatus>;
      setStatus({
        previewing: data.previewing === true,
        communityName:
          typeof data.communityName === "string" ? data.communityName : null,
      });
    } catch {
      setStatus({ previewing: false, communityName: null });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, pathname]);

  const handleExit = useCallback(async () => {
    if (exiting) return;
    setExiting(true);
    let home = HOME_FALLBACK;
    try {
      const res = await fetch(EXIT_PATH, { method: "POST" });
      const data = (await res.json().catch(() => null)) as { home?: unknown } | null;
      if (data && typeof data.home === "string") home = data.home;
    } catch {
      /* navigate away regardless — the cookie is cleared server-side */
    } finally {
      window.location.assign(home);
    }
  }, [exiting]);

  if (!status.previewing) return null;

  return (
    <BannerRow
      tone="warning"
      emphasis="identity"
      icon={GraduationCap}
      testId="student-view-banner"
      action={
        <>
          <span className="shrink-0 rounded-sm border border-themed-strong px-1.5 py-0.5 text-micro uppercase text-themed-muted">
            Read-only
          </span>
          <BannerButton type="button" onClick={handleExit} disabled={exiting}>
            <LogOut className="h-3 w-3" aria-hidden="true" />
            {exiting ? "Exiting\u2026" : "Exit student view"}
          </BannerButton>
        </>
      }
    >
      <span className="font-medium text-themed">Student view</span>
      {status.communityName ? ` \u00b7 ${status.communityName}` : ""} — your own
      preview, not real member data.
    </BannerRow>
  );
}
