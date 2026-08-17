"use client";

/**
 * Persistent read-only "Preview as a team-member role" banner.
 *
 * Mounted once in the authenticated app shell (components/layout/AppLayout.tsx),
 * BESIDE the View-as ImpersonationBanner. The `rc_preview_role` cookie is
 * httpOnly, so this polls GET /api/org/preview-role/status to learn whether an
 * owner is previewing a seat's permission surface, the seat's role, and the
 * previewed member's display name.
 *
 * A DISTINCT accent-fill tint (the View-as banner is warning-fill) so the two
 * read-only modes never look identical. While previewing, the middleware blocks every
 * non-GET /api/ request (the security boundary) and requireOrgSession caps the
 * owner's effective teamRole — this banner is the visible affordance + exit.
 */
import { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Eye, LogOut } from "lucide-react";

interface PreviewStatus {
  previewing: boolean;
  role: string | null;
  name: string | null;
  home: string | null;
}

const STATUS_PATH = "/api/org/preview-role/status";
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
  const pathname = usePathname();
  const [status, setStatus] = useState<PreviewStatus>({
    previewing: false,
    role: null,
    name: null,
    home: null,
  });
  const [exiting, setExiting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(STATUS_PATH, { cache: "no-store" });
      if (!res.ok) {
        setStatus({ previewing: false, role: null, name: null, home: null });
        return;
      }
      const data = (await res.json()) as Partial<PreviewStatus>;
      setStatus({
        previewing: data.previewing === true,
        role: typeof data.role === "string" ? data.role : null,
        name: typeof data.name === "string" ? data.name : null,
        home: typeof data.home === "string" ? data.home : null,
      });
    } catch {
      setStatus({ previewing: false, role: null, name: null, home: null });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, pathname]);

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
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-x-0 top-0 z-[60] flex items-center justify-center gap-3 border-b border-[color-mix(in_srgb,var(--accent-fill-label)_40%,transparent)] bg-[var(--accent-fill)] px-4 py-2 text-sm font-medium text-[var(--accent-fill-label)]"
    >
      <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="truncate">
        Viewing as{" "}
        <span className="font-semibold">{status.name ?? "team member"}</span> (
        {roleLabel(status.role)}) — read-only
      </span>
      <button
        type="button"
        onClick={handleExit}
        disabled={exiting}
        className="ml-2 inline-flex items-center gap-1.5 rounded-md bg-[var(--loud)] px-3 py-1 text-xs font-semibold text-[var(--loud-text)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
        {exiting ? "Exiting…" : "Exit preview"}
      </button>
    </div>
  );
}
