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
 * FACET GATES (manage-centric — mirrors the Sidebar isBrand/isCommunity model):
 *  - creator/account group: EVERY non-brand session (classic creators, coaches,
 *    staff — the same account settings they see on /settings today) PLUS a
 *    creator-ENABLED brand/community owner (dual account). A non-enabled BRAND
 *    owner therefore gets ONLY their org group.
 *  - brand group / community group: whoever may MANAGE the org, keyed on the
 *    org's API grant (OWNER|MANAGER) rather than primary role (#71 dual-account
 *    fix, round 2). sessionManagesBrandOrg / sessionManagesCommunityOrg admit the
 *    org's own record (role BRAND, split by orgType) AND a creator-primary
 *    session (role !== BRAND) holding an OWNER or MANAGER seat on a
 *    brand/community org — the real populated dual account (a creator ASSIGNED to
 *    a brand/community) — so it sees creator + that org group together. The gate
 *    matches the API layer on the COMMUNITY surface and the shared org routes
 *    (requireOrgSession, lib/brand-auth.ts — manager-ok): a MANAGER can save
 *    those. On the BRAND surface the match is partial — several cards are
 *    OWNER-only server-side (brand settings PATCH + delete → requireBrandOwner),
 *    so a manager sees them but they are read-only-in-effect (403 on save); a
 *    known follow-up. EDITOR / HEAD_EDITOR / VA staff seats never qualify (staff
 *    confinement); a missing orgType claim fails closed.
 *  - CreatorAccountCard (the dual-account opt-out): a creator-ENABLED org owner
 *    only. It is the DISABLE home; the enable home is the sidebar "Add creator
 *    account" button, which hides itself once enabled — so the two never overlap.
 */
import { useState } from "react";
import { useSession } from "next-auth/react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { PageHeader } from "@/components/ui/PageHeader";
import { cn } from "@/lib/utils";
import { CreatorSettingsSections } from "@/components/settings/CreatorSettingsSections";
import { BrandSettingsSections } from "@/components/settings/BrandSettingsSections";
import { CommunitySettingsSections } from "@/components/settings/CommunitySettingsSections";
import { CreatorAccountCard } from "@/components/settings/CreatorAccountCard";
import { DiscordConnectionCard } from "@/components/settings/DiscordConnectionCard";
import { PartnerCallCard } from "@/components/creator/PartnerCallCard";
import {
  sessionManagesBrandOrg,
  sessionManagesCommunityOrg,
  sessionOwnsBrandOrg,
  sessionOwnsCommunityOrg,
} from "@/lib/team/workspace";

/** The minimal session-user shape the facet gates read. */
interface SettingsSessionUser {
  role?: string;
  orgType?: string;
  isCreatorEnabled?: boolean;
  teamMemberships?: { orgType?: string; role?: string }[];
}

type SettingsFacet = "creator" | "community" | "brand";

export default function SettingsPage() {
  const { data: session, status } = useSession();
  const [facet, setFacet] = useState<SettingsFacet | null>(null);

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
  // Keyed on who may MANAGE the org (OWNER or MANAGER) rather than primary role
  // (#71 dual-account fix, round 2). The two populated "dual account" shapes:
  //   (a) a creator ASSIGNED to a brand/community — a MANAGER seat — and
  //   (b) a brand/community owner who enabled a creator account (role BRAND)
  // both now see their org group. On the COMMUNITY surface and the shared org
  // routes this matches the API layer (requireOrgSession → teamRole OWNER|MANAGER,
  // manager-ok), so a manager can actually save. On the BRAND surface the match
  // is partial: brand settings PATCH + delete are OWNER-only server-side
  // (requireBrandOwner → 403 for managers), so those cards render read-only-in-
  // effect for a manager — a known follow-up, not a gate defect. EDITOR /
  // HEAD_EDITOR / VA staff seats still never qualify — sessionManages* excludes
  // them — so staff confinement holds; a missing orgType fails closed.
  const showBrand = sessionManagesBrandOrg(user);
  const showCommunity = sessionManagesCommunityOrg(user);
  // Owner-vs-manager WITHIN the shown group (authorization-UX fix, 2026-07-22):
  // several brand/community cards stay OWNER-only server-side even though the
  // group itself now renders for MANAGER seats too (showBrand/showCommunity
  // above). sessionOwnsBrandOrg / sessionOwnsCommunityOrg are the exact ownership
  // mirrors of sessionManagesBrandOrg / sessionManagesCommunityOrg — computed
  // per-org-kind so a session that owns one org and only manages the other (a
  // real dual-membership shape) gets the right answer for EACH group
  // independently. Passed down so each facet group can disable (not hide — see
  // OwnerOnlyBadge) the cards its own API layer 403s a manager on.
  const isBrandOwner = sessionOwnsBrandOrg(user);
  const isCommunityOwner = sessionOwnsCommunityOrg(user);
  // Disable-home for the creator opt-in — only when already enabled.
  const showCreatorAccountCard = role === "BRAND" && user?.isCreatorEnabled === true;

  const facets: { id: SettingsFacet; label: string }[] = [];
  if (showCreator) facets.push({ id: "creator", label: "Creator" });
  if (showCommunity) facets.push({ id: "community", label: "Community" });
  if (showBrand) facets.push({ id: "brand", label: "Brand" });
  // Editor tab omitted: there are no editor settings cards (do not invent,
  // do not show an empty tab).

  const active =
    facet && facets.some((f) => f.id === facet) ? facet : (facets[0]?.id ?? null);

  return (
<<<<<<< HEAD
    <div className="max-w-3xl space-y-8">
      <PageHeader
        title="Settings"
        description="Manage your account and workspace settings."
      />

      {/* ── Discord account link ────────────────────────────────────────────
          UNGATED, and mounted here rather than inside a facet group, because
          this page is the DESTINATION the Discord backend already chose:
          app/api/oauth/discord/link/callback redirects EVERY authenticated
          session to /settings?discord=<status> on all nine of its outcomes.
          A facet-gated mount would leave a brand/community owner who finished
          (or failed) the flow staring at a page that says nothing about it.
          One mount site also means it can never render twice on a dual
          account. See the component docblock for the full argument. */}
      <DiscordConnectionCard />

      {/* ── Partner onboarding call ─────────────────────────────────────────
          The second forced onboarding step from the same 2026-08-08 directive,
          mounted beside the first for the same three reasons (one mount site,
          above the fold, on a page that is not itself nav-locked). It is
          SELF-HIDING: the component renders null unless the session's plan
          actually hands off to a human AND a booking URL is configured, so a
          LITE/FREE creator, a brand owner, and every deployment with the
          setting blanked see nothing at all. */}
      <PartnerCallCard />
=======
    <div className="mx-auto w-full space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div>
        <h1 className="text-2xl font-bold text-themed">Settings</h1>
        <p className="mt-2 text-themed-muted">
          Manage your account and workspace settings.
        </p>
      </div>
>>>>>>> origin/main

      {facets.length > 1 && (
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex flex-wrap gap-1 border-b border-themed"
        >
          {facets.map((f) => {
            const selected = active === f.id;
            return (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setFacet(f.id)}
                className={cn(
                  "min-h-11 cursor-pointer px-4 py-2.5 text-sm font-medium transition-colors",
                  selected
                    ? "border-b-2 border-[var(--color-primary)] text-themed"
                    : "border-b-2 border-transparent text-themed-muted hover:text-themed",
                )}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      )}

      {active === "creator" && (
        <>
          {showCreator && <CreatorSettingsSections />}
          {showCreatorAccountCard && <CreatorAccountCard />}
        </>
      )}
      {active === "community" && showCommunity && (
        <CommunitySettingsSections isOwner={isCommunityOwner} />
      )}
      {active === "brand" && showBrand && (
        <BrandSettingsSections isOwner={isBrandOwner} />
      )}
    </div>
  );
}
