"use client";

/**
 * The ONE canonical settings page (feature #71).
 *
 * A single route (/settings) that composes the account's settings out of FACET
 * groups, showing only the groups the session is entitled to and stacking them
 * creator → brand → community (the #820 creator-first order). A joint account
 * (e.g. a brand owner who also enabled a creator account) grows extra groups on
 * the SAME page — no second route, no duplicate page.
 *
 * WHY /settings is canonical: it is the existing account/settings surface, is
 * already listed in the middleware CREATOR_ROUTE_PREFIXES, and has no restrictive
 * layout guard, so a small wall carve-out (middleware.ts) lets a role=BRAND owner
 * reach it while every editor/VA confinement stays intact. The legacy
 * /brand/settings and /community/settings routes now redirect here server-side.
 *
 * FACET GATES (owner-centric — mirrors the Sidebar isBrand/isCommunity model):
 *  - creator/account group: EVERY non-brand session (classic creators, coaches,
 *    staff — the same account settings they see on /settings today) PLUS a
 *    creator-ENABLED brand/community owner (dual account). A non-enabled BRAND
 *    owner therefore gets ONLY their org group.
 *  - brand group / community group: the org OWNER only (session role BRAND, split
 *    by orgType). Keying on role==="BRAND" excludes EVERY team member — VAs,
 *    editors AND coaches — so staff confinement holds by construction: no staff
 *    seat is ever role BRAND. (sessionHasBrandAccess / sessionHasCommunityAccess
 *    are permissive for team members, so they are AND-ed with role==="BRAND".)
 *  - CreatorAccountCard (the dual-account opt-out): a creator-ENABLED org owner
 *    only. It is the DISABLE home; the enable home is the sidebar "Add creator
 *    account" button, which hides itself once enabled — so the two never overlap.
 */
import { useSession } from "next-auth/react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { CreatorSettingsSections } from "@/components/settings/CreatorSettingsSections";
import { BrandSettingsSections } from "@/components/settings/BrandSettingsSections";
import { CommunitySettingsSections } from "@/components/settings/CommunitySettingsSections";
import { CreatorAccountCard } from "@/components/settings/CreatorAccountCard";
import {
  sessionHasBrandAccess,
  sessionHasCommunityAccess,
} from "@/lib/team/workspace";

/** The minimal session-user shape the facet gates read. */
interface SettingsSessionUser {
  role?: string;
  orgType?: string;
  isCreatorEnabled?: boolean;
  teamMemberships?: { orgType?: string; role?: string }[];
}

export default function SettingsPage() {
  const { data: session, status } = useSession();

  if (status === "loading") {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  const user = session?.user as SettingsSessionUser | undefined;
  const role = user?.role;

  // Broad on purpose (orchestrator DECISION): any non-brand session sees the
  // account/creator group exactly as it does on today's /settings, plus a
  // creator-enabled org owner. A non-enabled BRAND owner is the only session
  // that does NOT get it.
  const showCreator =
    !!user && (role !== "BRAND" || user.isCreatorEnabled === true);
  // Owner-only. `role === "BRAND" &&` is load-bearing: it strips the permissive
  // team-member branch of the predicate so no VA / editor / coach is admitted.
  const showBrand = role === "BRAND" && sessionHasBrandAccess(user);
  const showCommunity = role === "BRAND" && sessionHasCommunityAccess(user);
  // Disable-home for the creator opt-in — only when already enabled.
  const showCreatorAccountCard = role === "BRAND" && user?.isCreatorEnabled === true;

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold text-themed">Settings</h1>
        <p className="mt-2 text-themed-muted">
          Manage your account and workspace settings.
        </p>
      </div>

      {showCreator && <CreatorSettingsSections />}
      {showCreatorAccountCard && <CreatorAccountCard />}
      {showBrand && <BrandSettingsSections />}
      {showCommunity && <CommunitySettingsSections />}
    </div>
  );
}
