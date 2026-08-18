"use client";

/**
 * Auto Poster — the page a creator lands on after onboarding.
 *
 * Rebuilt to docs/plans/auto-poster-redesign-prd.md §4 ("THE FINAL PAGE SHAPE
 * — decided, build this"). It used to be 1,847 lines hosting FOUR tab bodies
 * (Plan / Calendar / Campaigns / Accounts), a read-only "Assign Staff" button
 * that could not assign staff, and the entire Google Drive watch-folder
 * configuration. Seventeen interactive or informational elements before a
 * single post was read, on the least experienced user we have.
 *
 * What it is now:
 *
 *   ┌────────────┐┌─────────┐┌───────────┐
 *   │ New video  ││ Planner ││ Campaigns │              [ Your accounts ]
 *   └────────────┘└─────────┘└───────────┘
 *
 *   - **New video** (default) — the composer, INLINE. Post or Plan, then one
 *     decision per screen. `components/posts/composer/NewVideoComposer.tsx`.
 *   - **Planner** — the list, with the `List ↔ Calendar` choice folded into
 *     the same Group & Sort menu (D9/D13; Calendar is a view, not a tab) and a
 *     row click that opens the existing slide-out (D8).
 *   - **Campaigns** — `components/campaigns/CampaignsPageContent`, mounted.
 *
 * ── 2026-08-02 — the owner reversed two calls, then consolidated the header
 *    and the view switch (D13) ─────────────────────────────────────────────
 *
 *   1. **Campaigns is a TAB again.** Owner, verbatim: *"add campaigns tab
 *      back"*. §4's table said "Removed outright: … the Campaigns tab"; that
 *      row is struck through in the PRD rather than deleted, so the reasoning
 *      stays legible. `components/campaigns/CampaignsPageContent` is MOUNTED
 *      here — the same component `/campaigns` renders, not a copy — so the
 *      standalone route keeps working and there is exactly one campaigns UI.
 *   2. **Google Drive got a signpost, then LOST it again (D13).** A header
 *      button briefly pointed at the Drive watcher with a state-derived label
 *      ("Set up Drive" / "Edit Drive · <folder>"). Owner, 2026-08-03: *"Combine
 *      these two buttons. Put the Google Drive thing as part of the Connect
 *      Accounts button... in the modal."* The header button and its label
 *      derivation (`lib/drive/entry-point.ts`) are DELETED — the Drive watcher
 *      stays exactly where §8.2 already put it, inside the accounts modal
 *      (`components/posts/DriveAutoPostSettings.tsx`, behind the "Posting
 *      source" row), and the ONLY way in is the "Your accounts" button.
 *   3. **The List/Calendar switch folded into Group & Sort (D13).** Owner:
 *      *"can you combine the views into the sort button as another section in
 *      it"*. The standalone segmented control is gone;
 *      `components/posts/PlannerViewMenu.tsx` now carries Group, Sort AND View
 *      as three sections of one menu (List mode), or View alone (Calendar
 *      mode, where Group/Sort don't apply but the control is still the only
 *      way back to List).
 *
 * Where the rest went, so nothing reads as silently deleted:
 *   - Accounts   → `components/posts/AccountsModal.tsx` (D5/D6). `/accounts`
 *                  the ROUTE is gone; its OAuth return target moved with it —
 *                  see `lib/accounts-surface.ts`.
 *   - Drive      → `components/posts/DriveAutoPostSettings.tsx`, inside that
 *                  modal, reachable from the single "Your accounts" button.
 *   - Assign Staff → DELETED. Its own source comment said the roster is
 *                  "read-only; editors/VAs are assigned by brand/community
 *                  leaders, not picked here" — a button promising an action
 *                  the page cannot perform (§2.1).
 *   - The subtitle → DELETED ("auto poster is pretty self-explanatory").
 *
 * The `?accounts=1` deep link opens the accounts modal — that is the OAuth
 * return target, so a completed YouTube/Instagram/TikTok connect lands back
 * here with its `?success=` toast instead of on a 404.
 */

import { useState, useEffect, useCallback, useRef, Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Folders, ListVideo, Plus, Share2 } from "lucide-react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { PostCalendar } from "@/components/posts/PostCalendar";
import { PlannerViewMenu } from "@/components/posts/PlannerViewMenu";
import { AccountsModal } from "@/components/posts/AccountsModal";
import { NewVideoComposer } from "@/components/posts/composer/NewVideoComposer";
import {
  FirstRunChecklist,
  TrendingInspirationStrip,
} from "@/components/posts/PlannerEmptyState";
import { CreatorWorkspaceHub } from "@/components/creator/CreatorWorkspaceHub";
import { CampaignsPageContent } from "@/components/campaigns/CampaignsPageContent";
import { CreditBalanceCard } from "@/components/credits/CreditBalanceCard";
import { startCreditTopup } from "@/components/credits/start-topup";
import { SectionErrorBoundary } from "@/components/ui/SectionErrorBoundary";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { ACCOUNTS_SURFACE_PARAM } from "@/lib/accounts-surface";
import type { PlannerView } from "@/lib/planner/view-control";
import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";
import { useSpotlightTarget } from "@/lib/spotlight";
import { useToast } from "@/lib/toast-context";

// ─── Types ───────────────────────────────────────────────────────────────────

interface CampaignAccount {
  id: string;
  platform: string;
  username: string;
  tokenExpiresAt: string | null;
  /** Posting provider. "YOUTUBE_DIRECT" is the only one that honors the
   *  YouTube category field; PFM accounts ignore it. */
  provider?: string | null;
}

interface Campaign {
  id: string;
  name: string;
  color: string | null;
  dailyVideos?: number;
  defaultHashtags?: string | null;
  connectedAccounts: CampaignAccount[];
  /** Brand-set required platforms. Absent on stale payloads → no requirement. */
  requiredPlatforms?: string[];
  brandId?: string | null;
  brand?: {
    id: string;
    brandName: string | null;
    name?: string | null;
    /** "COMMUNITY" marks a metrics-only program a creator can view but NOT
     *  post to. Drives the postable-campaign filter. */
    orgType?: "BRAND" | "COMMUNITY" | null;
  } | null;
  /**
   * ⛳ IS THIS A BOOSTED CAMPAIGN? (owner, 2026-08-12). `/api/campaigns`
   * spreads the raw Prisma row, which already carries `fulfilment` — this
   * just names it on the wire type. Stamps the campaign rail downstream.
   */
  fulfilment?: "NORMAL" | "BOOSTED" | null;
}

/**
 * THREE tabs since 2026-08-02 (owner: "add campaigns tab back"). Calendar is
 * still not one of them — it is a VIEW inside Planner (D9), and that has not
 * changed. Accounts is still a modal (D5/D6).
 */
type AutoPosterTab = "new" | "planner" | "campaigns";

// ─── Page ────────────────────────────────────────────────────────────────────

function AutoPosterPageInner() {
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // ─── Tab state — URL-driven (?tab=new|planner) ────────────────────────────
  // Unknown/absent → "new". Creating is the front door; the list is second.
  const tabParam = searchParams.get("tab");
  const activeTab: AutoPosterTab =
    tabParam === "planner" || tabParam === "campaigns" ? tabParam : "new";
  const setActiveTab = useCallback(
    (next: AutoPosterTab) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("tab", next);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const [plannerView, setPlannerView] = useState<PlannerView>("list");

  // ─── Accounts modal ───────────────────────────────────────────────────────
  // `?accounts=1` is the OAuth return target (lib/accounts-surface.ts), so the
  // modal must open from the URL, not only from the button.
  //
  // D13: the header's standalone Drive button (and the `"posting-source"`
  // initial section it used to request) is gone — the accounts modal is now
  // reachable only through "Your accounts", which always opens on the default
  // "accounts" section. The collapsed "Posting source" row inside is still
  // there (AccountsModal.tsx), just one click further than it briefly was.
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [accountsSection, setAccountsSection] = useState<
    "accounts" | "posting-source"
  >("accounts");
  const accountsParam = searchParams.get(ACCOUNTS_SURFACE_PARAM);
  useEffect(() => {
    if (accountsParam) setAccountsOpen(true);
  }, [accountsParam]);
  const openAccounts = useCallback(() => {
    setAccountsSection("accounts");
    setAccountsOpen(true);
  }, []);
  const openDriveAutoPost = useCallback(() => {
    setAccountsSection("posting-source");
    setAccountsOpen(true);
  }, []);

  // ─── `?post=<id>` — open the row slideout straight from a link ────────────
  // Owner, 2026-08-08: "editing shouldnt be it's own page. this should be built
  // into the plan post flow and also the auto poster slideout when I click on a
  // row." Editing therefore lives in that slideout — so the creator
  // notifications about an edit request (delivered / re-offered / cancelled)
  // must be able to OPEN it, not merely land near it. `creatorEditRequestLink`
  // (lib/editor/notifications.ts) builds exactly this URL.
  //
  // Campaign props are left empty on purpose: for an existing post the slideout
  // fetches GET /api/posts/[id] and renders that post's OWN campaign, so a link
  // does not need to know one. Runs once per id — a creator who closes the
  // slideout must not have it reopened by a re-render.
  const postParam = searchParams.get("post");
  const openedPostParamRef = useRef<string | null>(null);
  useEffect(() => {
    if (!postParam || openedPostParamRef.current === postParam) return;
    openedPostParamRef.current = postParam;
    setSlideoutCampaignId("");
    setSlideoutDate("");
    setSlideoutSlotIndex(0);
    setSlideoutPostId(postParam);
    setSlideoutOpen(true);
  }, [postParam]);

  const { roadmap } = useCreatorOnboardingRoadmap();

  // The onboarding checklist's "Connect posting source" CTA lands here and
  // flashes this control. The posting source now lives INSIDE the accounts
  // modal, so this button is the thing that leads to it — spotlighting it
  // keeps onboarding step ② pointing at a real, visible target.
  const { ref: accountsSpotlightRef } =
    useSpotlightTarget<HTMLButtonElement>("connect-posting-source");

  // ─── Plan status ──────────────────────────────────────────────────────────
  // Hyper Credits gate (lib/credits/plans.ts `isCreditMeteredPlan`, surfaced
  // on `getPlanStatus` as `creditMetered`) — drives the credit balance card.
  // There is no daily video cap any more (owner, V2: "for video counter theres
  // no max limit anymore so remove it"), so `uploads.today/limit` is no longer
  // read here at all; the credit balance is the only "how much can I post"
  // number on this page.
  const [creditMetered, setCreditMetered] = useState(false);
  const [creditUnlimited, setCreditUnlimited] = useState(false);
  /**
   * Does this creator's TIER have editing? Drives whether the composer's
   * editing step is IN THE FLOW at all (owner, 2026-08-08: LITE's must not be).
   *
   * ⚠️ `undefined` UNTIL THE FETCH RESOLVES, AND PASSED THROUGH AS `undefined`.
   * Not `false`. Starting at `false` would give every creator a shorter flow
   * for a moment and then grow a step under them; starting at `true` would
   * flash a step LITE never gets. `undefined` means "not known yet", and
   * `stepsForPath` treats that as "show it" — the fail-safe direction, since the
   * step itself still refuses politely and the server refuses authoritatively.
   * A failed fetch stays `undefined` for the same reason.
   */
  const [editingAvailable, setEditingAvailable] = useState<boolean | undefined>(
    undefined,
  );
  useEffect(() => {
    fetch("/api/user/plan")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        setCreditMetered(Boolean(data?.creditMetered));
        setCreditUnlimited(Boolean(data?.creditUnlimited));
        // Only narrowed once the field actually arrives — an older cached
        // bundle or a 404 leaves it unknown rather than asserting `false`.
        if (typeof data?.editingAvailable === "boolean") {
          setEditingAvailable(data.editingAvailable);
        }
      })
      .catch(() => {});
  }, []);

  // ─── Campaigns ────────────────────────────────────────────────────────────
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignsLoaded, setCampaignsLoaded] = useState(false);
  // A FAILED fetch is not the same as "no campaigns". Without this flag the
  // catch below left `campaigns` at `[]`, which reads downstream as a
  // brand-new creator — see `setupUnknown`.
  const [campaignsFailed, setCampaignsFailed] = useState(false);
  const fetchCampaigns = useCallback(() => {
    fetch("/api/campaigns")
      .then((res) => {
        if (!res.ok) throw new Error(`Campaigns API error: ${res.status}`);
        return res.json();
      })
      .then((data: Campaign[]) => {
        // Communities (owning brand orgType === COMMUNITY) are metrics-only —
        // you can't post videos "for" a community, so they must never appear
        // in any campaign picker on this page.
        setCampaigns(data.filter((c) => c.brand?.orgType !== COMMUNITY_ORG_TYPE));
        setCampaignsFailed(false);
      })
      .catch(() => setCampaignsFailed(true))
      .finally(() => setCampaignsLoaded(true));
  }, []);
  useEffect(() => {
    fetchCampaigns();
  }, [fetchCampaigns]);

  // ─── Connected accounts — USER-scoped, deliberately not campaign-scoped ───
  //
  // `hasAccount` used to be `campaigns.some(c => c.connectedAccounts.length)`,
  // and `/api/campaigns` returns `connectedAccounts` as a Prisma RELATION on
  // Campaign — only rows whose `campaignId` matches. But the first-run
  // checklist's own step-2 CTA opens the accounts modal, and the ACCOUNT-LEVEL
  // connect deliberately writes NO campaignId (lib/oauth-pfm-pending-attach.ts
  // is explicit that it "must never write a campaignId"). So the exact path the
  // checklist tells a new creator to take produced an account that satisfied
  // nothing: step 2 stayed unticked, `showFirstRun` stayed true, and the
  // checklist kept replacing BOTH the composer and the Planner table — the
  // whole Auto Poster, locked, with the only escape a per-account campaign
  // <select> buried in the modal that nothing points at.
  //
  // `/api/accounts` is the user-scoped source of truth ("does this creator have
  // a connected account at all"), which is precisely the question step 2 asks.
  // Attaching an account to a campaign is a LATER step, and the composer's
  // destination picker already handles it honestly ("No live accounts on this
  // campaign yet." + a Connect button) instead of blanking the page.
  const [accountCount, setAccountCount] = useState(0);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [accountsFailed, setAccountsFailed] = useState(false);
  const fetchAccountCount = useCallback(() => {
    fetch("/api/accounts")
      .then((res) => {
        if (!res.ok) throw new Error(`Accounts API error: ${res.status}`);
        return res.json();
      })
      .then((data: unknown) => {
        setAccountCount(Array.isArray(data) ? data.length : 0);
        setAccountsFailed(false);
      })
      .catch(() => setAccountsFailed(true))
      .finally(() => setAccountsLoaded(true));
  }, []);
  useEffect(() => {
    fetchAccountCount();
  }, [fetchAccountCount]);

  /** Re-read everything the first-run gate depends on. */
  const refreshSetupState = useCallback(() => {
    fetchCampaigns();
    fetchAccountCount();
  }, [fetchCampaigns, fetchAccountCount]);

  // ─── Planner slide-out (D8 — a row click opens this, not a page) ──────────
  const [slideoutOpen, setSlideoutOpen] = useState(false);
  const [slideoutCampaignId, setSlideoutCampaignId] = useState("");
  const [slideoutDate, setSlideoutDate] = useState("");
  const [slideoutPostId, setSlideoutPostId] = useState<string | undefined>();
  const [slideoutSlotIndex, setSlideoutSlotIndex] = useState<number>(0);
  const [plannerKey, setPlannerKey] = useState(0);

  useEffect(() => {
    const handler = () => setPlannerKey((k) => k + 1);
    window.addEventListener("ripple:planner-refresh", handler);
    return () => window.removeEventListener("ripple:planner-refresh", handler);
  }, []);

  // ─── Empty-state situation (§4: SITUATIONAL, not one generic card) ────────
  const hasAccount = accountCount > 0;
  const hasCampaign = campaigns.length > 0;
  /**
   * ⛳ THE ACCOUNTS GATE (owner, 2026-08-14): "if theres no connected
   * accounts obviously dont allow posting or planning, there need to be at
   * least 1 campaign with linked accounts."
   *
   * NOT `hasAccount`. `hasAccount` is user-scoped ("does a connection exist
   * anywhere"), which is deliberately what step 2 of the checklist below
   * means — but it is the WRONG predicate for "can this creator post or
   * plan": an account connected at the account level with no campaign
   * (`lib/oauth-pfm-pending-attach.ts` never writes a campaignId) satisfies
   * `hasAccount` while satisfying nothing the server will actually let
   * through — see `lib/posts/require-linked-account-campaign.ts`, the
   * authoritative server-side version of this same check.
   *
   * `campaigns` here already carries `connectedAccounts` filtered to LIVE
   * ones only (GET /api/campaigns: `disconnectedAt: null`) — the exact same
   * shape the server checks, so this can never disagree with it about
   * "linked". No new fetch needed.
   *
   * NO DEADLOCK: the "Your accounts" button in the header (below) and the
   * per-account campaign picker inside that modal (components/accounts/
   * AccountsContent.tsx) are NEVER gated by this flag — they are how a
   * creator satisfies it in the first place, exactly as they always were.
   */
  const hasLinkedAccountCampaign = campaigns.some(
    (c) => (c.connectedAccounts?.length ?? 0) > 0,
  );
  const [plannerIsEmpty, setPlannerIsEmpty] = useState(false);
  useEffect(() => {
    fetch("/api/posts")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: unknown) => {
        if (Array.isArray(data)) setPlannerIsEmpty(data.length === 0);
      })
      .catch(() => {});
  }, [plannerKey]);

  const setupLoaded = campaignsLoaded && accountsLoaded;
  // We asked, and we did not get an answer. That is NOT evidence of a
  // brand-new creator, and it must never be rendered as one: on a 500 or a
  // dropped connection the old gate showed "Let's get your first video posting
  // automatically" on BOTH tabs to someone with three campaigns and 140
  // scheduled posts — their work looked deleted, with no error and no retry.
  // Unknown ⇒ show the real surfaces plus a retry, never the onboarding story.
  const setupUnknown = campaignsFailed || accountsFailed;

  // `plannerIsEmpty` is REQUIRED, not decorative. Keying the onboarding story
  // on `!hasLinkedAccountCampaign` ALONE reproduced the very bug the comment
  // above describes, through the other door: a creator with 140 scheduled
  // posts who loses their last connected account had their entire Planner
  // replaced by "Let's get your first video posting automatically" — work
  // looking deleted, no error, no way back. That is production-reachable and
  // not rare: `instagram-deauth` (app/api/auth/instagram-deauth/route.ts)
  // stamps `disconnectedAt` whenever a user revokes Ripple in Instagram's own
  // settings, brand removal does the same, and so does any delete-then-
  // reconnect.
  //
  // Someone with posts is BY DEFINITION not on their first run. They get the
  // real surfaces plus the reconnect prompt below. `plannerIsEmpty` defaults
  // false, so an unknown planner also falls to the real surfaces — the
  // fail-safe direction, since hiding a creator's work is far worse than
  // showing a checklist one render late.
  //
  // ⛳ ACCOUNTS GATE (owner, 2026-08-14): the predicate is
  // `hasLinkedAccountCampaign`, not `hasAccount` — see its docblock above.
  // This is what blocks CREATING for a brand-new creator (nothing to view
  // yet, so replacing the composer/planner with the checklist loses no
  // work) while `showReconnectPrompt` below still only WARNS an established
  // creator, never hides their planner — the server is the real backstop
  // for "create" there (lib/posts/require-linked-account-campaign.ts).
  const showFirstRun =
    setupLoaded && !setupUnknown && !hasLinkedAccountCampaign && plannerIsEmpty;

  // An established creator with no linked-account campaign still needs
  // telling — their posts cannot publish and new ones will be refused — but
  // as a banner ABOVE their work, never instead of it.
  const showReconnectPrompt =
    setupLoaded && !setupUnknown && !hasLinkedAccountCampaign && !plannerIsEmpty;

  const showTrendingStrip = setupLoaded && hasLinkedAccountCampaign && plannerIsEmpty;

  // ─── The Planner tab's body ───────────────────────────────────────────────
  // Lifted out of the JSX verbatim (same four branches, same order, same
  // markup) so the tab's `SectionErrorBoundary` wraps ONE expression instead
  // of a four-deep ternary — the alternative was three copies of the boundary
  // or a wrapper that changes the layout. Nothing about which branch renders
  // has changed.
  const plannerBody = showFirstRun ? (
    <FirstRunChecklist
      hasCampaign={hasCampaign}
      // ⛳ ACCOUNTS GATE: "done" means LINKED, not merely connected — a raw
      // `hasAccount` here would show step 2 checked while the campaign gate
      // (hasLinkedAccountCampaign) is still what's blocking the composer/
      // planner, which reads as "both steps done, why am I still stuck".
      hasAccount={hasLinkedAccountCampaign}
      // See `hasUnlinkedAccount`'s docblock: a live account with no campaign
      // leaves this step unticked, and silence there was the second dead end.
      hasUnlinkedAccount={hasAccount && !hasLinkedAccountCampaign}
      onConnectAccounts={openAccounts}
      onStartVideo={() => setActiveTab("new")}
    />
  ) : plannerView === "calendar" ? (
    <div className="space-y-4">
      {/* D13: the standalone List/Calendar segmented control is gone — the
          same PlannerViewMenu the table uses lives here too, reduced to
          its View section only (no groupMode/sortMode: neither applies to
          a month grid). It is the only way back to List, so it must exist
          here even though PostPlannerTable — which owns the full menu — is
          unmounted while this branch renders. */}
      <div className="flex justify-end">
        <PlannerViewMenu view="calendar" onViewChange={setPlannerView} />
      </div>
      {/* PostCalendar's month grid + its footer legend are wider than a
          390px viewport, and unwrapped they made the PAGE BODY scroll
          sideways — the legend rendered outside the card, past the edge of
          the screen. Contain the overflow in its own box instead: the
          calendar scrolls, the page does not. The component itself is
          untouched (it is shared with other surfaces). */}
      <div className="-mx-2 overflow-x-auto px-2">
        <div className="min-w-[22rem]">
          <PostCalendar />
        </div>
      </div>
    </div>
  ) : (
    <div data-tutorial="post-planner">
      <PostPlannerTable
        key={plannerKey}
        refreshKey={plannerKey}
        onViewChange={setPlannerView}
        onRowClick={(campaignId, date, postId, slotIndex) => {
          setSlideoutCampaignId(campaignId);
          setSlideoutDate(date);
          setSlideoutPostId(postId);
          setSlideoutSlotIndex(slotIndex ?? 0);
          setSlideoutOpen(true);
        }}
      />
    </div>
  );

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="max-w-7xl mx-auto space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header — a title and one button. No subtitle, and no daily counter:
          there is no max limit any more, so the meter measured nothing. The
          credit balance card below is the only posting-budget number here. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-themed">Auto Poster</h1>

        {/* Accounts AND Google Drive auto-posting — ONE button (D13, owner:
            "combine these two buttons... put the Google Drive thing as part
            of the Connect Accounts button"). Drive setup/edit lives inside
            the modal this opens, behind its collapsed "Posting source" row
            — see components/posts/AccountsModal.tsx.
            The old wrapper existed because the counter plus two buttons blew
            past a 390px viewport and pushed the page into a sideways scroll;
            with one control left, `flex-wrap` on the header row covers it. */}
        <Button
          ref={accountsSpotlightRef}
          type="button"
          variant="secondary"
          size="sm"
          onClick={openAccounts}
        >
          <Share2 className="w-4 h-4 mr-1.5" />
          Your accounts
        </Button>
      </div>

      {/* Credits used to render as a CARD here (owner spec Q6: "visible before
          composing"). The owner has since ruled twice that credits belong in
          the nav and nowhere else — "theres no such thing as a card, it should
          be a usage bar in the nav bar" — so the card is gone and
          `components/credits/SidebarCredits` is the single surface. It is
          persistent chrome, so the balance is visible before composing on THIS
          page and every other one, which is strictly more of what Q6 asked
          for. Guarded by app/posts/create/__tests__ — do not re-add a
          page-level balance card here. */}
      {/* ─── Three tabs. Campaigns came back 2026-08-02 by owner request. ───
          It wraps at 390px rather than scrolling sideways, so nothing is
          reachable only by a horizontal drag. */}
      <div className="sticky top-0 z-10 -mx-2 px-2 py-2 backdrop-blur-md bg-[color-mix(in_srgb,var(--background)_70%,transparent)] border-b border-themed">
        <div
          role="tablist"
          aria-label="Auto Poster"
          className="flex flex-wrap items-center gap-1 surface-secondary border border-themed rounded-xl p-1 w-fit max-w-full"
        >
          {([
            { key: "new" as const, label: "New video", icon: Plus },
            { key: "planner" as const, label: "Planner", icon: ListVideo },
            { key: "campaigns" as const, label: "UGC Deals", icon: Folders },
          ]).map(({ key, label, icon: Icon }) => {
            const isActive = activeTab === key;
            return (
              <button
                key={key}
                role="tab"
                type="button"
                onClick={() => setActiveTab(key)}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                  isActive
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-themed-muted hover:text-themed hover:bg-black/5 dark:hover:bg-white/5"
                }`}
                aria-selected={isActive}
                aria-pressed={isActive}
              >
                <Icon className="w-4 h-4" />
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* No campaign has a linked account, but this creator HAS posts — so
          they are not on their first run. Warn them (nothing can publish,
          and new posts/planner rows are refused) without taking their
          Planner away. See `showReconnectPrompt`. */}
      {showReconnectPrompt && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3"
        >
          <p className="text-sm text-themed">
            No campaign has a connected account: your scheduled posts can&apos;t
            publish, and you can&apos;t plan or post more, until you link one.
            Your existing posts are safe.
          </p>
          <Button
            type="button"
            size="sm"
            onClick={openAccounts}
          >
            Connect an account
          </Button>
        </div>
      )}

      {/* Setup state couldn't be read. Say so, offer a retry, and let the real
          surfaces below render anyway — the Planner fetches its own posts and
          is unaffected by this failure. */}
      {setupUnknown && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3"
        >
          <p className="text-sm text-themed">
            We couldn&apos;t load your campaigns and accounts. Your scheduled
            posts are safe. This is just the setup check.
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={refreshSetupState}
          >
            Retry
          </Button>
        </div>
      )}

      {/* ─── Tab bodies, each behind its OWN boundary (2026-08-09) ─────────
          A creator reported this page rendering nothing but "Something went
          wrong". The three panels below fetch independently and share nothing
          but this page, so one of them meeting an unexpected payload must cost
          the creator that panel and not the whole Auto Poster — the composer
          is how they work, and a white card is indistinguishable from data
          loss. The boundaries also name the failing section in telemetry
          (components/ui/SectionErrorBoundary.tsx). They are a floor, not a
          licence: an unguarded payload is still a bug to fix at the source. */}
      {activeTab === "campaigns" ? (
        /* Owner 2026-08-02: "add campaigns tab back". The SAME component
           `/campaigns` renders — mounted, not copied — so the standalone route
           keeps working and there is one campaigns UI to maintain, not two.
           `hideHeading` only drops its <h1>: this page already has one, and the
           New Campaign / Join Brand buttons stay. */
        <div data-testid="campaigns-tab-panel">
          <SectionErrorBoundary name="campaigns" label="your campaigns">
            <CampaignsPageContent hideHeading />
          </SectionErrorBoundary>
        </div>
      ) : activeTab === "new" ? (
        <SectionErrorBoundary name="composer" label="the composer">
          {showFirstRun ? (
            <FirstRunChecklist
              hasCampaign={hasCampaign}
              // See the identical note on the Planner-tab FirstRunChecklist above.
              hasAccount={hasLinkedAccountCampaign}
              // A connection exists but nothing is on a campaign — step 2 then
              // names the real blocker instead of asking for a second account.
              hasUnlinkedAccount={hasAccount && !hasLinkedAccountCampaign}
              onConnectAccounts={openAccounts}
              onStartVideo={() => setActiveTab("new")}
            />
          ) : (
            <NewVideoComposer
              campaigns={campaigns.map((c) => ({
                id: c.id,
                name: c.name,
                defaultHashtags: c.defaultHashtags ?? null,
                // Carried for the SAME reason the slide-out branch below
                // carries it: a brand-owned deal's approval is the brand's
                // decision, so the batch panel must not offer a creator toggle
                // the server will ignore (lib/approval/gate.ts).
                brandId: c.brandId ?? null,
                // ⛳ Campaign rail stamp — premium
                // posting only exists inside a boosted campaign (2026-08-12).
                fulfilment: c.fulfilment ?? null,
                // `?? []` — the same guard the slide-out branch below has
                // always had. `/api/campaigns` includes the relation today, so
                // this is belt-and-braces; the two branches reading the SAME
                // field with different levels of trust is the drift that makes
                // one of them the next outage.
                connectedAccounts: (c.connectedAccounts ?? []).map((a) => ({
                  id: a.id,
                  platform: a.platform,
                  username: a.username,
                  tokenExpiresAt: a.tokenExpiresAt,
                })),
              }))}
              onCreated={() => {
                setPlannerKey((k) => k + 1);
                setActiveTab("planner");
              }}
              onConnectAccounts={openAccounts}
              onOpenDriveAutoPost={openDriveAutoPost}
              editingAvailable={editingAvailable}
            />
          )}
        </SectionErrorBoundary>
      ) : (
        <SectionErrorBoundary name="planner" label="your planner">
          {plannerBody}
        </SectionErrorBoundary>
      )}

      {/* ── INSPIRATION IS A FOOTNOTE TO THE PLANNER, NOT A STAND-IN ────────
          Owner 2026-08: "for nothing scheduled yet i dont want a placeholder i
          just want the people to see the post planner empty and ready to add
          more rows."

          This strip used to sit in the tab body's `showTrendingStrip ? ... :`
          arm, which meant a fully set-up creator with zero posts got the strip
          INSTEAD of the planner — the planner was never mounted, so the grid
          they were asking to see did not exist on the page at all. It is the
          same complaint as the in-table placeholder, one level up.

          The strip itself is worth keeping (it is the only route from an empty
          queue to an idea), so it moved rather than being deleted: the planner
          renders, empty and ready, and the strip sits BELOW it as a nudge. Same
          gate as before — `showTrendingStrip` is unchanged — only its position
          in the tree. Not shown in the calendar view, which has its own month
          grid and no row to add. */}
      {activeTab === "planner" && showTrendingStrip && plannerView !== "calendar" && (
        <TrendingInspirationStrip />
      )}

      {/* Roadmap + to-dos/weekly-goals hub — BELOW the Planner, and ONLY on
          the Planner tab.
          It used to sit between the header and the tabs. Seen rendered, that
          was the old problem wearing new clothes: for a fully-onboarded
          creator the hub is ~600px of to-do and progress-log chrome, so the
          Post/Plan choice — the primary action this redesign exists to
          surface — started below the fold on desktop AND mobile. §1's third
          mechanism was "the primary action is missing… the user must scroll";
          shipping a version where you scroll past a to-do list to reach it
          would have re-created that with extra steps.
          It stays on the Planner tab (still fully self-gating: focus mode and
          the org/creator hide prefs are its own), because that is the working
          surface where a to-do list belongs. */}
      {activeTab === "planner" && <CreatorWorkspaceHub />}

      {/* Row slide-out — everything that left the table (platforms, reference,
          per-platform settings) is adjustable in here. */}
      {slideoutOpen && (() => {
        const campaign = slideoutCampaignId
          ? campaigns.find((c) => c.id === slideoutCampaignId)
          : null;
        return (
          <PlannerSlideout
            open={slideoutOpen}
            onClose={() => {
              setSlideoutOpen(false);
              // Bump plannerKey so the table refetches in case a post was
              // edited but the user dismissed instead of saving (the
              // ripple:planner-refresh event fires only on explicit changes).
              setPlannerKey((k) => k + 1);
            }}
            campaignId={campaign?.id ?? ""}
            campaignName={campaign?.name ?? ""}
            campaignColor={campaign?.color ?? "#6366f1"}
            campaignDefaultHashtags={campaign?.defaultHashtags ?? undefined}
            campaignAccounts={(campaign?.connectedAccounts ?? []).map((a) => ({
              id: a.id,
              platform: a.platform,
              username: a.username,
              tokenExpiresAt: a.tokenExpiresAt,
              provider: a.provider ?? null,
            }))}
            campaigns={campaigns.map((c) => ({
              id: c.id,
              name: c.name,
              color: c.color ?? "#6366f1",
              defaultHashtags: c.defaultHashtags ?? undefined,
              connectedAccounts: (c.connectedAccounts ?? []).map((a) => ({
                id: a.id,
                platform: a.platform,
                username: a.username,
                tokenExpiresAt: a.tokenExpiresAt,
                provider: a.provider ?? null,
              })),
              brandId: c.brandId ?? null,
              brandName: c.brand?.brandName ?? c.brand?.name ?? null,
              // Forward the owning brand's orgType so the slideout can filter
              // out COMMUNITY programs (metrics-only, not postable) from the
              // "Campaign" picker.
              brand: c.brand ? { orgType: c.brand.orgType ?? null } : null,
              // Required platforms — forces on the matching destination
              // checkboxes in the slideout.
              requiredPlatforms: c.requiredPlatforms ?? [],
              // ⛳ Campaign rail — premium posting only exists
              // inside a boosted campaign (2026-08-12).
              fulfilment: c.fulfilment ?? null,
            }))}
            prefillDate={slideoutDate}
            existingPostId={slideoutPostId}
            slotIndex={slideoutSlotIndex}
            onPostCreated={() => {
              setSlideoutOpen(false);
              setPlannerKey((k) => k + 1);
            }}
            onPostUpdated={() => {
              setPlannerKey((k) => k + 1);
            }}
          />
        );
      })()}

      <AccountsModal
        open={accountsOpen}
        onClose={() => {
          setAccountsOpen(false);
          // Drop `?accounts=1` so a refresh doesn't reopen the modal, and so
          // the OAuth return URL doesn't linger in the address bar.
          if (accountsParam) {
            const params = new URLSearchParams(searchParams.toString());
            params.delete(ACCOUNTS_SURFACE_PARAM);
            const qs = params.toString();
            router.replace(qs ? `${pathname}?${qs}` : pathname, {
              scroll: false,
            });
          }
          // Re-read ACCOUNTS too, not just campaigns: an account connected in
          // this modal carries no campaignId, so a campaigns-only refetch
          // could never observe it and the first-run gate never released.
          refreshSetupState();
        }}
        roadmapSteps={roadmap?.steps ?? []}
        roadmapNavRules={roadmap?.navRules}
        nextStep={roadmap?.nextStep ?? null}
        discordGate={roadmap?.discord}
        onAccountsChanged={refreshSetupState}
        initialSection={accountsSection}
      />
    </div>
  );
}

/**
 * Default export wraps the page in Suspense: the inner component reads
 * useSearchParams() for the ?tab / ?accounts deep links, which Next requires
 * under a Suspense boundary for prerendering.
 */
export default function AutoPosterPage() {
  return (
    <Suspense
      fallback={
        <div className="relative flex h-[50vh] items-center justify-center">
          <RippleLoader variant="drop" className="absolute" />
        </div>
      }
    >
      <AutoPosterPageInner />
    </Suspense>
  );
}
