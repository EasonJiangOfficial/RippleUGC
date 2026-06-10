"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { BrandThemeStyle } from "@/components/brand/BrandThemeStyle";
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
  const role = (session?.user as { role?: string })?.role;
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
