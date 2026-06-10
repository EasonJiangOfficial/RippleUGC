"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { BrandThemeStyle } from "@/components/brand/BrandThemeStyle";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import type { BrandThemeColors } from "@/lib/brand-theme";

/**
 * SESSION-driven brand theming for the brand/community portals (mounted in
 * `app/brand/layout.tsx` + `app/community/layout.tsx`): brand users see their
 * custom primary color everywhere blue is used, plus an optional custom page
 * background. The CSS generation lives in `lib/brand-theme.ts` and is
 * rendered through the prop-driven `BrandThemeStyle` — the SAME mount used on
 * creator-facing brand surfaces (sponsored campaign page, community member
 * view), which apply the theme WITHOUT the sidebar logo swap. The logo swap
 * is a separate, session-gated concern in `components/layout/Sidebar.tsx`.
 *
 * Listens for `brand-colors-updated` window events so settings page saves
 * apply instantly without a page refresh.
 */
export const BrandThemeInjector = () => {
  const { data: session } = useSession();

  // Admin "Log in as" (full act-as): the admin's RAW JWT carries the ADMIN'S
  // own account role (not BRAND), so keying the theme off the session alone
  // left /brand + /community unthemed while acting as an org. Resolve the
  // role the way the Sidebar does: the TARGET's role wins while a live act-as
  // session is in effect (httpOnly cookie, so the status hook supplies it).
  // The /api/brand/settings fetch below already resolves to the TARGET
  // server-side (requireSession -> lib/admin/effective-user swap), so the
  // injected colors are the target org's, exactly as if the org logged in.
  // When the act-as session ends, the hook re-resolves to "not impersonating"
  // and the effect below clears the colors — no stale CSS vars. Real org
  // logins are untouched: their raw role is BRAND, so the theme never waits
  // on the status fetch.
  const adminActAs = useAdminImpersonationStatus();
  const actingTarget = adminActAs.impersonating ? adminActAs.target : null;
  const role =
    actingTarget?.role ?? (session?.user as { role?: string })?.role;
  const isBrand = role === "BRAND";

  const [colors, setColors] = useState<BrandThemeColors | null>(null);

  useEffect(() => {
    if (!isBrand) {
      setColors(null);
      return;
    }

    const load = () => {
      fetch("/api/brand/settings")
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.brandColors) {
            setColors(data.brandColors as BrandThemeColors);
          }
        })
        .catch(() => {});
    };

    load();

    const handler = () => load();
    window.addEventListener("brand-colors-updated", handler);
    return () => window.removeEventListener("brand-colors-updated", handler);
  }, [isBrand]);

  if (!isBrand) return null;

  return <BrandThemeStyle colors={colors} />;
};
