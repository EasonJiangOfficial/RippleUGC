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
import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { cn } from "@/lib/utils";
import { CreatorSettingsSections } from "@/components/settings/CreatorSettingsSections";
import { BrandSettingsSections } from "@/components/settings/BrandSettingsSections";
import { CommunitySettingsSections } from "@/components/settings/CommunitySettingsSections";
import { CreatorAccountCard } from "@/components/settings/CreatorAccountCard";
import { DiscordConnectionCard } from "@/components/settings/DiscordConnectionCard";
import { AiConnectionsCard } from "@/components/settings/AiConnectionsCard";
import { REQUIRE_APPROVAL_DEFAULT_SETTINGS_ID } from "@/lib/posts/new-post-defaults";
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

  // Unsubscribe emails land on /settings#emails, and every "Require approval
  // before publishing" switch's "Change default in Settings" on
  // /settings#require-approval-default. Both live in the creator facet, so
  // force it (each card scrolls itself into view).
  useEffect(() => {
    const hash = window.location.hash;
    if (hash !== "#emails" && hash !== `#${REQUIRE_APPROVAL_DEFAULT_SETTINGS_ID}`) return;
    setFacet("creator");
  }, []);

  // The Discord bot install for the community "Inspo channel" card lands on
  // /settings?inspo=<status>. Open the Community facet so the card that
  // announces it is the one on screen.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("inspo")) setFacet("community");
  }, []);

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

  useEffect(() => {
    if (window.location.hash !== "#emails") return;
    if (status === "loading") return;
    if (active !== "creator") return;
    document.getElementById("emails")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [active, status]);

  // The sidebar's "Connect Claude" bubble links to /settings#ai. The card sits
  // outside every facet, so this only scrolls; it never picks a facet.
  useEffect(() => {
    if (window.location.hash !== "#ai") return;
    if (status === "loading") return;
    document.getElementById("ai")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [status]);

  if (status === "loading") {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  return (
    <div
      data-testid="settings-page"
      className="mx-auto w-full max-w-6xl space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-500"
    >
      <div>
        <h1 className="text-heading-3 text-themed">Settings</h1>
        <p className="mt-1.5 text-body-sm text-themed-muted">
          Manage your account and workspace settings.
        </p>
      </div>

      {/* Mounted ONCE, above the facet tabs, and outside every facet gate.
          app/api/oauth/discord/link/callback redirects EVERY authenticated
          session to /settings?discord=<status>, including a brand owner with no
          creator facet, so a gated mount would hide the outcome from the person
          who just caused it. One mount site also means it cannot render twice
          on a dual account. */}
      <DiscordConnectionCard />

      {/* AI connections (Claude / ChatGPT). Page level and outside every facet
          gate, like Discord above. `empty:hidden` drops the anchor when the
          card renders nothing, so it leaves no gap. */}
      <div id="ai" className="scroll-mt-6 empty:hidden">
        <AiConnectionsCard />
      </div>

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
                /* Compact tab (spec §4: 8/12px), 13px label, and the accent
                   left ONLY on the active underline — the tab itself never
                   takes a fill (spec §6, the same rule the sidebar's active
                   row follows). `min-h-11` keeps the 44px touch target. */
                className={cn(
                  "-mb-px min-h-11 cursor-pointer px-3 py-2 text-control font-medium",
                  "border-b-2 transition-colors duration-state ease-state",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
                  selected
                    ? "border-[var(--color-primary)] text-themed"
                    : "border-transparent text-themed-muted hover:text-themed",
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
