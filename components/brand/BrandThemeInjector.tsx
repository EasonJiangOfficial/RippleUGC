"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { BrandThemeStyle } from "@/components/brand/BrandThemeStyle";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import type { BrandThemeColors } from "@/lib/brand-theme";
import {
  sessionHasBrandAccess,
  sessionHasCommunityAccess,
  type WorkspaceSessionUser,
} from "@/lib/team/workspace";

interface BrandThemeInjectorProps {
  /**
   * Which workspace this injector is mounted in. Selects BOTH the settings
   * endpoint AND the access rule, so a TEAM-MEMBER MANAGER (session role
   * CREATOR) of the org is themed to the ORG THEY MANAGE — not their own
   * account. `app/brand/layout.tsx` passes "brand"; `app/community/layout.tsx`
   * passes "community".
   */
  workspace: "brand" | "community";
}

/**
 * Brand theming for the brand/community portals (mounted in
 * `app/brand/layout.tsx` + `app/community/layout.tsx`): everyone who may
 * operate the org here sees its custom primary color everywhere blue is used,
 * plus an optional custom page background. The CSS generation lives in
 * `lib/brand-theme.ts` and is rendered through the prop-driven
 * `BrandThemeStyle` — the SAME mount used on creator-facing brand surfaces
 * (sponsored campaign page, community member view), which apply the theme
 * WITHOUT the sidebar logo swap. The logo swap is a separate concern in
 * `components/layout/Sidebar.tsx`.
 *
 * Eligibility follows the shared workspace rule (lib/team/workspace.ts): the
 * role-BRAND org OWNER, OR a team-member MANAGER whose membership matches this
 * workspace kind — the previous role==="BRAND" gate left a
 * creator-who-also-manages unthemed. The matching /api/{brand,community}/
 * settings fetch resolves the managed org SERVER-SIDE (requireBrandSession /
 * requireCommunityLeader map a team member to their org row), so the injected
 * colors are the managed org's, and no client-supplied org id is trusted.
 *
 * Admin "Log in as" (full act-as): the httpOnly cookie is unreadable
 * client-side, so the status hook supplies the TARGET's claims — its role /
 * teamMemberships drive the same eligibility check, and the settings fetch
 * resolves to the target server-side (lib/admin/effective-user swap). When the
 * act-as session ends the effect clears the colors — no stale CSS vars.
 *
 * Listens for `brand-colors-updated` window events so settings page saves
 * apply instantly without a page refresh.
 */
export const BrandThemeInjector = ({ workspace }: BrandThemeInjectorProps) => {
  const { data: session } = useSession();

  const adminActAs = useAdminImpersonationStatus();
  const actingTarget = adminActAs.impersonating ? adminActAs.target : null;
  const workspaceUser: WorkspaceSessionUser | undefined = actingTarget
    ? actingTarget
    : (session?.user as WorkspaceSessionUser | undefined);

  const hasAccess =
    workspace === "community"
      ? sessionHasCommunityAccess(workspaceUser)
      : sessionHasBrandAccess(workspaceUser);

  const endpoint =
    workspace === "community"
      ? "/api/community/settings"
      : "/api/brand/settings";

  const [colors, setColors] = useState<BrandThemeColors | null>(null);

  useEffect(() => {
    if (!hasAccess) {
      setColors(null);
      return;
    }

    const load = () => {
      fetch(endpoint)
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
  }, [hasAccess, endpoint]);

  if (!hasAccess) return null;

  return <BrandThemeStyle colors={colors} />;
};
