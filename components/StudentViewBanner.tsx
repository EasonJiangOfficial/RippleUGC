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
 * A DISTINCT success-fill tint — the View-as banner is warning-fill and the
 * preview-role banner is accent-fill — so the three read-only modes never look
 * identical.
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
    <div
      role="status"
      aria-live="polite"
      data-testid="student-view-banner"
      className="fixed inset-x-0 top-0 z-[60] border-b border-[color-mix(in_srgb,var(--success-fill-label)_40%,transparent)] bg-[var(--success-fill)] text-[var(--success-fill-label)]"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-center gap-x-3 gap-y-1.5 px-3 py-2 text-sm font-medium sm:px-4">
        <GraduationCap className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0">
          <span className="font-semibold">Student view</span>
          {status.communityName ? (
            <span className="truncate"> · {status.communityName}</span>
          ) : null}
          {/* The disambiguation, spelled out on any screen wide enough. The
              narrow-screen copy below carries the same message. */}
          <span className="hidden sm:inline">
            {" "}
            — your own preview, not real member data.
          </span>
        </span>
        <span className="shrink-0 rounded-full bg-[var(--loud)] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--loud-text)]">
          Read-only
        </span>
        <button
          type="button"
          onClick={handleExit}
          disabled={exiting}
          className="ml-1 inline-flex shrink-0 items-center gap-1.5 rounded-md bg-[var(--loud)] px-3 py-1 text-xs font-semibold text-[var(--loud-text)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          {exiting ? "Exiting…" : "Exit student view"}
        </button>
      </div>
      <p className="px-3 pb-2 text-center text-xs text-[var(--success-fill-label)] sm:hidden">
        Your own preview, not real member data.
      </p>
    </div>
  );
}
