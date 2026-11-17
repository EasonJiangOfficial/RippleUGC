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
 * ── 2026-11-14 — views are TABS, and the page got compact ────────────────
 *
 *   Owner: *"The calendar and the board view should show up in this navbar.
 *   It shouldn't be hidden Then remove it from the organizing orgnaize
 *   button"*. The tab bar is New video | Planner | Board | Calendar | UGC
 *   Deals; "Planner" is the List view, and all three planner views are
 *   `?tab=planner&view=list|board|calendar`. Item 3 above (views inside the
 *   Group & Sort menu) is SUPERSEDED: `PlannerViewMenu` is Group & Sort only,
 *   List only. The earnings calendar left the top of the page for the
 *   Calendar view, a status strip sits above the planner, and the title row
 *   and tab bar are one sticky row.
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

import { useState, useEffect, useCallback, useMemo, useRef, Suspense, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { CalendarDays, Columns3, Folders, ListVideo, Lock, Plus, Share2 } from "lucide-react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { PostCalendar } from "@/components/posts/PostCalendar";
import { AccountsModal } from "@/components/posts/AccountsModal";
import { NewVideoComposer } from "@/components/posts/composer/NewVideoComposer";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { SLIDEOUT_EXIT_MS } from "@/components/ui/SlideoutPanel";
// ⛔ The retired first-run checklist from PlannerEmptyState is deliberately NOT
// imported here, and its NAME is not spelled anywhere in this file — the guard
// in lib/creator/__tests__/publish-never-gates.test.ts is a raw source scan, so
// even a comment mentioning it turns that test red.
//
// ⛔ NEITHER IS THE ROADMAP CARD, SINCE 2026-08-26. Owner: *"then move the
// onboarding component onto the page instead having it be everywhere in auto
// poster page"*. It renders on `/roadmap` and nowhere else. Auto Poster is a
// working surface again; what it shows an un-onboarded creator is a LOCK on the
// two feature tabs (below) plus the sidebar Roadmap row, not a checklist.
import { TrendingInspirationStrip } from "@/components/posts/PlannerEmptyState";
import { CreatorWorkspaceHub } from "@/components/creator/CreatorWorkspaceHub";
import { CampaignsPageContent } from "@/components/campaigns/CampaignsPageContent";
import { startCreditTopup } from "@/components/credits/start-topup";
import { SectionErrorBoundary } from "@/components/ui/SectionErrorBoundary";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { ACCOUNTS_SURFACE_PARAM } from "@/lib/accounts-surface";
import {
  CREATOR_ROADMAP_PATH,
  navLockStep,
  PLANNING_SURFACE_PATH,
  POSTING_SURFACE_PATH,
  type CreatorOnboardingStep,
} from "@/lib/creator/onboarding-roadmap-shared";
import { parsePlannerView, type PlannerView } from "@/lib/planner/view-control";
import type { CreativePhase } from "@/lib/planner/creative-phase";
import { PlannerStatusStrip } from "@/components/posts/PlannerStatusStrip";
import { PlannerBoard } from "@/components/posts/PlannerBoard";
import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";
import { useSpotlightTarget } from "@/lib/spotlight";
import { useToast } from "@/lib/toast-context";
import { deriveCounterView, type UploadLimit } from "@/lib/planner/upload-counter";
import type { SwelloLinkState } from "@/lib/swello/unavailable-copy";
import { isTrackingOnlyAccount } from "@/lib/connected-account/rails";
import { TrackingOnlyNotice } from "@/components/posts/AccountReconnectBanner";

// ─── Types ───────────────────────────────────────────────────────────────────

/** A GET /api/accounts row added by username (`trackingOnly: true`). */
interface TrackingAccount {
  id: string;
  username: string | null;
  trackingOnly: true;
}

interface CampaignAccount {
  swelloTikTokDefaultsAvailable?: boolean;
  swelloYouTubeDefaultsAvailable?: boolean;
  swelloInstagramAvailable?: boolean;
  swelloFacebookCrosspostAvailable?: boolean;
  swelloTrialReelAvailable?: boolean;
  swelloLinkState?: SwelloLinkState | null;
  boostedFacebookCrosspost?: boolean | null;
  id: string;
  platform: string;
  username: string;
  tokenExpiresAt: string | null;
  /** Posting provider. "YOUTUBE_DIRECT" is the only one that honors the
   *  YouTube category field; PFM accounts ignore it. */
  provider?: string | null;
  /** Server-computed staleness — see lib/accounts/token-expired.ts. The
   *  composer refuses to offer an account carrying this flag as a publishing
   *  target. Optional so a cached payload from before the field existed reads
   *  as healthy. */
  tokenExpired?: boolean;
}

interface Campaign {
  id: string;
  name: string;
  color: string | null;
  /** Signed display URL for the campaign's own logo, from `/api/campaigns`. */
  logoUrl?: string | null;
  dailyVideos?: number;
  defaultHashtags?: string | null;
  connectedAccounts: CampaignAccount[];
  /** Brand-set required platforms. Absent on stale payloads → no requirement. */
  requiredPlatforms?: string[];
  brandId?: string | null;
  /** Brand approval policy is evaluated per row by the composer using the
   * same helper as the POST route. */
  requireApproval?: boolean | null;
  approvalMode?: string | null;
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
  /** ⛳ OWNER 2026-10-19: `false` when the plan no longer covers Boosted posting here. */
  boostedPostingCovered?: boolean | null;
  boostedPostingUncoveredReason?: "PLAN" | "UNPAID" | null;
  /**
   * ⛳ PICKED AS BOOSTED, AWAITING THE PARTNER CALL (owner, 2026-08-27).
   * `fulfilment` is still NORMAL and nothing has been charged. `/api/campaigns`
   * uses `include:`, so this scalar is already on the wire — it just was not
   * named here, which left the composer's and the slideout's boosted marks
   * reading `undefined` and behaving exactly like the old raw check.
   * Forwarded to both child surfaces below; read only through
   * `isPartnerRailCampaign`.
   */
  // ⛔ `boostRequestedAt` WAS DECLARED HERE AND WAS REMOVED 2026-08-31.
  // Nothing displays a pending boost any more (owner: *"what is pending
  // boost ... that shoudlnt be a thing"*); `isPartnerRailCampaign` reads
  // `fulfilment` alone. Re-declaring it here is how the false "Boosted"
  // badge comes back. Guarded by __tests__/boosted-label-reads-fulfilment.test.ts.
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
      if (next !== "new") params.delete("review");
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  // ─── Planner view — URL-driven too (?view=list|board|calendar) ───────────
  // Same `router.replace` idiom as `?tab=`, never a push, so a view switch
  // adds no history entry. Missing or unknown reads as List.
  const plannerView: PlannerView = parsePlannerView(searchParams.get("view"));

  // The status strip's focus (2026-11-14). In Board it focuses that column;
  // in Calendar it dims the other phases. List has no use for it, so going
  // back to List clears it.
  const [focusPhase, setFocusPhase] = useState<CreativePhase | null>(null);
  const setPlannerView = useCallback(
    (next: PlannerView) => {
      if (next === "list") setFocusPhase(null);
      const params = new URLSearchParams(searchParams.toString());
      params.set("tab", "planner");
      params.set("view", next);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams],
  );
  /** A status click: the active one clears; any other focuses, and List jumps to Board. */
  const handleStatusClick = useCallback(
    (phase: CreativePhase) => {
      if (focusPhase === phase) {
        setFocusPhase(null);
        return;
      }
      setFocusPhase(phase);
      if (plannerView === "list") setPlannerView("board");
    },
    [focusPhase, plannerView, setPlannerView],
  );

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

  // ═══ POSTING AND PLANNING ARE GATED ON A CONNECTED ACCOUNT ════════════════
  // Owner, 2026-08-26: *"same with posting"* … *"and planning"*, both gated on
  // *"connected the social media accounts"*. The rule table is NAV_RULES (see
  // POSTING_SURFACE_PATH / PLANNING_SURFACE_PATH); `navLockStep` is its ONE
  // reader, so this padlock and the sidebar's can never disagree about whether
  // a surface is locked or about which step to name.
  //
  // ⚠️ THE TABS, NOT THE PAGE. `/posts/create` itself is ungateable — it is
  // where the accounts modal lives, so locking it would put the remedy behind
  // the padlock. The third tab (UGC Deals) and the "Your accounts" button are
  // both ungated, which is what a locked creator uses to get out.
  //
  // ⚠️ FAILS OPEN while the roadmap loads (`steps` empty ⇒ `navLockStep` finds
  // no unmet prerequisite), so a slow fetch never flashes a false padlock —
  // the same direction the sidebar's `applyOnboardingLock` fails.
  const roadmapSteps = useMemo(() => roadmap?.steps ?? [], [roadmap?.steps]);
  const tabLocks = useMemo(
    () => ({
      new: navLockStep(POSTING_SURFACE_PATH, roadmapSteps, roadmap?.navRules),
      planner: navLockStep(PLANNING_SURFACE_PATH, roadmapSteps, roadmap?.navRules),
      campaigns: null as CreatorOnboardingStep | null,
    }),
    [roadmapSteps, roadmap?.navRules],
  );
  const activeLock = tabLocks[activeTab];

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
  // Videos-today counter. Same /api/user/plan payload, so it rides the one
  // fetch below rather than opening a second.
  const [uploadLimit, setUploadLimit] = useState<UploadLimit | null>(null);
  useEffect(() => {
    fetch("/api/user/plan")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.uploads) setUploadLimit(data.uploads);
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
        if (!res.ok) throw new Error(`UGC Deals API error: ${res.status}`);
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
  // Added by username (GET /api/accounts `trackingOnly`): counted above, but
  // they cannot post, so the no-account prompt names them instead.
  const [trackingAccounts, setTrackingAccounts] = useState<TrackingAccount[]>([]);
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
        setTrackingAccounts(
          Array.isArray(data)
            ? data.filter((a): a is TrackingAccount => a?.trackingOnly === true)
            : [],
        );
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

  /**
   * MOUNTED is not the same thing as OPEN.
   *
   * `slideoutOpen` used to be both, via `{slideoutOpen && <PlannerSlideout/>}`.
   * That destroyed the panel — and the `AnimatePresence` inside
   * `SlideoutPanel` that owns its slide-out — in the same commit that set
   * `open` to false, so the exit animation never had a component to play on
   * and the panel just disappeared (owner, 2026-08-23: *"when I click off of
   * it theres no animation that goes back into the side of the screen"*).
   *
   * So: `slideoutOpen` drives the animation, `slideoutMounted` outlives it by
   * the exit's duration. The panel is still NOT mounted before its first open
   * — it owns a live EventSource and a mount-time plan fetch, neither of
   * which should run on a planner the user never opened a row on.
   */
  const [slideoutMounted, setSlideoutMounted] = useState(false);
  const slideoutExitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearSlideoutExitTimer = () => {
    if (slideoutExitTimer.current !== null) {
      clearTimeout(slideoutExitTimer.current);
      slideoutExitTimer.current = null;
    }
  };

  const openSlideout = useCallback(() => {
    // Re-opening inside the exit window cancels the pending unmount, so a fast
    // click → dismiss → click never tears down a panel that is open again.
    clearSlideoutExitTimer();
    setSlideoutMounted(true);
    setSlideoutOpen(true);
  }, []);

  const closeSlideout = useCallback(() => {
    setSlideoutOpen(false);
    clearSlideoutExitTimer();
    slideoutExitTimer.current = setTimeout(() => {
      slideoutExitTimer.current = null;
      setSlideoutMounted(false);
    }, SLIDEOUT_EXIT_MS + 60);
  }, []);

  useEffect(() => clearSlideoutExitTimer, []);

  // The page's sticky header (title + tabs) is ~90px tall at 390. Anything
  // else that sticks inside the planner (the calendar agenda's day headers)
  // must stick BELOW it, not slide under it, so its live height is published
  // as `--auto-poster-sticky-h` on the page root.
  const stickyHeaderRef = useRef<HTMLDivElement>(null);
  const [stickyHeaderH, setStickyHeaderH] = useState(0);
  useEffect(() => {
    const el = stickyHeaderRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setStickyHeaderH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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
  // A tracking-only account (added by username) cannot post, so it does not
  // satisfy the gate — the server asks the same with `sameRailWhere(true)`.
  const hasLinkedAccountCampaign = campaigns.some((c) =>
    (c.connectedAccounts ?? []).some((a) => !isTrackingOnlyAccount(a)),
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

  // ═══ EARNINGS: OFF THE TOP, INTO THE CALENDAR VIEW (owner, 2026-11-14) ═══
  // The big `EarningsCalendar` used to sit ABOVE the tabs on every tab
  // (2026-10-19). Owner, 2026-11-14: *"the big calendar component is kind of
  // out of place on the planner ... Maybe combine that into the calendar view
  // Like right now, it's just sitting on top of everything, which is kind of
  // like bad UI"*. It is no longer mounted on this page; `/finances` still
  // mounts it. This gate stays: it decides whether the Planner's Calendar view
  // shows daily earnings (`showEarnings`). `/api/creator/finances-access` runs
  // the Finances guard's exact decision and FAILS CLOSED. Asked once per page
  // load; onboarding tab locks do not touch it.
  const [financesOpen, setFinancesOpen] = useState(false);
  useEffect(() => {
    let live = true;
    fetch("/api/creator/finances-access")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { open?: unknown } | null) => {
        if (live) setFinancesOpen(data?.open === true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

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
  // A board card or calendar post opens the SAME slide-out a table row does.
  // An existing post, so slot 0.
  const openPostSlideout = useCallback(
    (campaignId: string, date: string, postId: string) => {
      setSlideoutCampaignId(campaignId);
      setSlideoutDate(date);
      setSlideoutPostId(postId);
      setSlideoutSlotIndex(0);
      openSlideout();
    },
    [openSlideout],
  );

  // The views are TABS (owner, 2026-11-14: "The calendar and the board view
  // should show up in this navbar. It shouldn't be hidden Then remove it from
  // the organizing orgnaize button"). Board and Calendar carry no Organize
  // button: Group & Sort is List-only, inside PostPlannerTable.
  // WAI-ARIA tabs: Left/Right wrap, Home/End jump; the new tab takes focus and
  // is activated through its own click, so a locked tab refuses it as before.
  const onTabListKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const from = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (from < 0) return;
    const to =
      e.key === "ArrowRight" ? (from + 1) % tabs.length
      : e.key === "ArrowLeft" ? (from - 1 + tabs.length) % tabs.length
      : e.key === "Home" ? 0
      : e.key === "End" ? tabs.length - 1
      : -1;
    if (to < 0) return;
    e.preventDefault();
    tabs[to].focus();
    tabs[to].click();
  };

  const plannerBody = plannerView === "board" ? (
    <PlannerBoard
      refreshKey={plannerKey}
      focusPhase={focusPhase}
      onCardClick={openPostSlideout}
    />
  ) : plannerView === "calendar" ? (
    /* NO overflow wrapper any more. The old month grid made the page scroll
       sideways at 390, so it sat in an `overflow-x-auto` box; the rebuilt
       calendar switches to an agenda below 640px instead, and an overflow box
       would become the scroll container that breaks the agenda's sticky day
       headers. */
    <PostCalendar
      onPostClick={openPostSlideout}
      showEarnings={financesOpen}
      focusPhase={focusPhase}
      refreshKey={plannerKey}
    />
  ) : (
    <div data-tutorial="post-planner">
      {/*
        NO `key={plannerKey}` here. It used to sit beside `refreshKey` and the
        two did the same job by opposite means: `refreshKey` asks the mounted
        table to refetch and MERGE, while `key` threw the table away and built
        a new one — which reset `posts` to [], collapsed the page to a fraction
        of its height for a frame, and let the browser clamp the window's
        scroll to 0. That is the second half of the owner's report ("it goes to
        the top of the planner ... it should stay put"). The refetch is not
        lost: PostPlannerTable watches `refreshKey` and calls `fetchData()`.
      */}
      <PostPlannerTable
        refreshKey={plannerKey}
        onRowClick={(campaignId, date, postId, slotIndex) => {
          setSlideoutCampaignId(campaignId);
          setSlideoutDate(date);
          setSlideoutPostId(postId);
          setSlideoutSlotIndex(slotIndex ?? 0);
          openSlideout();
        }}
      />
      {/* The "Your editors" roster cards used to hang HERE, below the planner
          table, and rendered ONCE PER ORG — the owner saw two stacked copies
          (2026-08-18: *"dont have cards for editors at the bottom of post
          planner, they should be in the post planner slideout and in the
          planning flow itself"*). The hand-off control now lives where the
          work is: components/posts/SendClipsToEditorButton.tsx, rendered by
          BOTH slide-out branches and the composer's video step.
          components/editor/CreatorEditorRoster.tsx stays in the tree — the
          editor-roster API and its review harness still use it — it is just
          no longer mounted on the planner. */}
    </div>
  );

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <SendClipsAccessProvider>
    <div
      className="max-w-7xl mx-auto space-y-3 animate-in fade-in slide-in-from-bottom-4 duration-500"
      style={{ "--auto-poster-sticky-h": `${stickyHeaderH}px` } as CSSProperties}
    >
      {/* Credits used to render as a CARD here (owner spec Q6: "visible before
          composing"). The owner has since ruled twice that credits belong in
          the nav and nowhere else — "theres no such thing as a card, it should
          be a usage bar in the nav bar" — so the card is gone and
          `components/credits/SidebarCredits` is the single surface. It is
          persistent chrome, so the balance is visible before composing on THIS
          page and every other one, which is strictly more of what Q6 asked
          for. Guarded by app/posts/create/__tests__ — do not re-add a
          page-level balance card here. */}
      {/* ─── ONE sticky header row (2026-11-14 compact pass) ──────────────────
          Owner: *"just make it more compact and minimal and make the UI make
          more sense on the auto poster page"*. The title row (title, upload
          counter, "Your accounts") and the sticky tab bar used to be two
          rows; they are one now. Wide: title · tabs · counter + button.
          At 390 the tabs drop to their own full-width line under the title
          row (`order-last`), so nothing scrolls sideways and every tab stays
          reachable without a horizontal drag. DOM order is the wide order,
          so keyboard focus runs title → tabs → accounts.

          Three tabs (Campaigns came back 2026-08-02 by owner request). No
          subtitle. */}
      <div
        ref={stickyHeaderRef}
        className="sticky top-0 z-10 -mx-2 px-2 py-1.5 bg-[var(--background)] border-b border-themed"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-[17px] font-medium tracking-[-0.012em] text-themed sm:mr-1">Auto Poster</h1>
          <div
            role="tablist"
            aria-label="Auto Poster"
            onKeyDown={onTabListKeyDown}
            className="order-last flex w-full flex-wrap items-center gap-0.5 sm:order-none sm:w-fit max-w-full"
          >
          {/* FIVE tabs since 2026-11-14. "Planner" is the List view; Board and
              Calendar are the other two planner views, promoted out of the
              Organize menu (owner: "The calendar and the board view should
              show up in this navbar. It shouldn't be hidden"). All three are
              `?tab=planner` plus `?view=`, so they share the Planner tab's
              lock, strip, slide-out and refresh key. Below sm the icons hide
              and the padding drops to 6px so all five fit one line at 390
              (measured); the row still wraps, never scrolls, if a padlock
              makes it wider. */}
          {([
            { key: "new" as const, tab: "new" as const, label: "New video", icon: Plus },
            { key: "list" as const, tab: "planner" as const, view: "list" as const, label: "Planner", icon: ListVideo },
            { key: "board" as const, tab: "planner" as const, view: "board" as const, label: "Board", icon: Columns3 },
            { key: "calendar" as const, tab: "planner" as const, view: "calendar" as const, label: "Calendar", icon: CalendarDays },
            { key: "campaigns" as const, tab: "campaigns" as const, label: "UGC Deals", icon: Folders },
          ] satisfies ReadonlyArray<{
            key: string;
            tab: AutoPosterTab;
            view?: PlannerView;
            label: string;
            icon: typeof Plus;
          }>).map(({ key, tab, view, label, icon: Icon }) => {
            const isActive = activeTab === tab && (!view || plannerView === view);
            const lock = tabLocks[tab];
            return (
              <button
                key={key}
                role="tab"
                type="button"
                /* GREYED AND BLOCKED, NEVER HIDDEN — the standing owner rule
                   for onboarding gates ("grey it out and explain what to do").
                   `aria-disabled` rather than `disabled` so the tab keeps its
                   place in the tab ring and a screen reader reads the reason;
                   the click is refused in the handler instead. */
                onClick={() => {
                  if (lock) return;
                  if (view) setPlannerView(view);
                  else setActiveTab(tab);
                }}
                aria-disabled={lock ? true : undefined}
                title={lock ? `Locked: ${lock.title} to unlock` : undefined}
                /* Active tab = the `/editing` tab idiom: a raised neutral
                   plate with an inset hairline, accent on the LABEL only.
                   Blue may mark an active nav state; it may not be the
                   loudest FILL on the view, which is what a solid
                   --color-primary tab was while the real row actions below
                   it were quiet green and amber tints. */
                className={`flex min-h-11 sm:min-h-0 items-center gap-1.5 px-1.5 sm:px-2.5 py-1.5 rounded-md text-[13px] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] ${
                  lock
                    ? "text-themed-muted opacity-50 cursor-not-allowed"
                    : isActive
                      ? "bg-[var(--surface-secondary)] text-[var(--color-primary)] shadow-[inset_0_0_0_1px_var(--glass-border)]"
                      : "text-themed-muted hover:text-themed hover:bg-[var(--surface-hover)]"
                }`}
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
              >
                {lock ? (
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Icon className="hidden w-3.5 h-3.5 sm:block" aria-hidden="true" />
                )}
                {label}
              </button>
            );
          })}
          </div>
          <div className="ml-auto flex min-w-0 items-center justify-end gap-x-3">
          {/* Upload limit (the plan's daily upload cap). It reads as a LIMIT,
              "3/10 used" or "Unlimited", never as a count of today's videos:
              "Videos today" and then "Uploads today" both read as the
              calendar's "Published today", a different count (owner,
              2026-10-20: one figure per label; review B-F5). KEPT, but quiet: small grey text, and the bar only
              appears once the creator is actually near a limit (§4/Q5). An
              unlimited (ADMIN) plan has no cap, so there is nothing to fill
              and it must never render as a maxed-out red bar. */}
          {uploadLimit && (() => {
            const counter = deriveCounterView(uploadLimit);
            const nearLimit =
              !counter.unlimited &&
              (counter.atOrOverLimit ||
                counter.barColor === "amber" ||
                counter.barColor === "red");
            return (
              <div className="flex items-center gap-2" title="Upload limit">
                {/* Visually dropped below sm so the title, the counter and
                    the accounts button share one line at 390px; screen
                    readers still hear it. */}
                <span className="sr-only text-xs text-themed-dim whitespace-nowrap sm:not-sr-only">
                  Upload limit
                </span>
                {nearLimit && (
                  <div className="w-20 h-1 rounded-full bg-[var(--surface-hover)] overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        counter.barColor === "red" ? "bg-[var(--color-danger)]" : "bg-[var(--color-warning)]"
                      }`}
                      style={{ width: `${counter.barWidthPct ?? 0}%` }}
                    />
                  </div>
                )}
                <span
                  className={`text-xs tabular-nums whitespace-nowrap ${
                    counter.atOrOverLimit
                      ? "font-semibold text-[var(--color-danger)]"
                      : "text-themed-dim"
                  }`}
                >
                  {counter.unlimited ? "Unlimited" : `${counter.label} used`}
                </span>
              </div>
            );
          })()}

          {/* Accounts AND Google Drive auto-posting — ONE button (D13, owner:
              "combine these two buttons... put the Google Drive thing as part
              of the Connect Accounts button"). Drive setup/edit lives inside
              the modal this opens, behind its collapsed "Posting source" row
              — see components/posts/AccountsModal.tsx. */}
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
        </div>
      </div>

      {/* No campaign has a linked account, but this creator HAS posts — so
          they are not on their first run. Warn them (nothing can publish,
          and new posts/planner rows are refused) without taking their
          Planner away. See `showReconnectPrompt`. */}
      {/* Same prompt for a creator whose only accounts were added by
          username: they have accounts, so "No connected account" would be
          false. The notice names them and says what to do. */}
      {showReconnectPrompt && trackingAccounts.length > 0 ? (
        <TrackingOnlyNotice accounts={trackingAccounts} onConnect={openAccounts} />
      ) : showReconnectPrompt && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-3 py-2"
        >
          <p className="text-[13px] text-themed">
            No connected account. Your scheduled posts can&apos;t publish until
            you reconnect one, and your posts are safe.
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
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-3 py-2"
        >
          <p className="text-[13px] text-themed">
            We couldn&apos;t load your UGC deals and accounts. Your scheduled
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
      {/* ═══ THE LOCKED TAB BODY ═════════════════════════════════════════════
          Rendered INSTEAD of the composer/planner when their prerequisite is
          unmet, so a creator who arrives with `?tab=new` in the URL (a
          bookmark, an OAuth return, the default tab) gets the explanation
          rather than the feature. The tab padlock above only stops CLICKS.

          ⚠️ CHROME, NOT ENFORCEMENT. Everything real behind these tabs is
          re-checked server-side: `POST /api/posts/*` and the planner's
          ensure-daily already refuse a creator with no live account, and
          `redirectIfCreatorNavLocked` guards the routes. This panel is the
          honest explanation of a refusal that happens anyway. */}
      {activeLock ? (
        <div
          data-testid="auto-poster-tab-locked"
          role="status"
          className="flex flex-col items-start gap-3 rounded-lg border border-themed bg-[var(--surface-secondary)] px-4 py-6"
        >
          <div className="flex items-center gap-2 text-themed">
            <Lock className="w-4 h-4" aria-hidden="true" />
            <h2 className="text-sm font-semibold">
              {activeTab === "new" ? "Posting" : "Planning"} is locked
            </h2>
          </div>
          <p className="text-[13px] text-themed-muted">
            {activeLock.title} to unlock. {activeLock.description}
          </p>
          {/* The accounts step's destination is a MODAL on this very page, so
              it opens rather than navigates — a <Link> to `?accounts=1` would
              work too, but this keeps the creator's tab state. Every other
              step is a real route. */}
          {activeLock.id === "accounts" ? (
            <Button type="button" size="sm" onClick={openAccounts}>
              Connect an account
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              onClick={() => router.push(activeLock.href)}
            >
              Go to {activeLock.title}
            </Button>
          )}
          <Link
            href={CREATOR_ROADMAP_PATH}
            className="text-[13px] underline text-themed-muted hover:text-themed"
          >
            See your full roadmap
          </Link>
        </div>
      ) : activeTab === "campaigns" ? (
        /* Owner 2026-08-02: "add campaigns tab back". The SAME component
           `/campaigns` renders — mounted, not copied — so the standalone route
           keeps working and there is one campaigns UI to maintain, not two.
           `hideHeading` only drops its <h1>: this page already has one, and the
           New Campaign / Join Brand buttons stay. */
        <div data-testid="campaigns-tab-panel">
          <SectionErrorBoundary name="campaigns" label="your UGC deals">
            <CampaignsPageContent hideHeading />
          </SectionErrorBoundary>
        </div>
      ) : activeTab === "new" ? (
        <SectionErrorBoundary name="composer" label="the composer">
            <NewVideoComposer
              reviewId={searchParams.get("review")}
              campaigns={campaigns.map((c) => ({
                id: c.id,
                name: c.name,
                // Owner, 2026-08-23: *"show the camapign lgoo and the color
                // somewhere on each component"*. Both were already fetched and
                // neither reached the composer, so its campaign step could
                // only ever render a name.
                color: c.color ?? null,
                logoUrl: c.logoUrl ?? null,
                defaultHashtags: c.defaultHashtags ?? null,
                // Carried for the SAME reason the slide-out branch below
                // carries it: a brand-owned deal's approval is the brand's
                // decision, so the batch panel must not offer a creator toggle
                // the server will ignore (lib/approval/gate.ts).
                brandId: c.brandId ?? null,
                requireApproval: c.requireApproval ?? false,
                approvalMode: c.approvalMode ?? "NONE",
                brand: c.brand ? { orgType: c.brand.orgType ?? null } : null,
                // ⛳ Campaign rail stamp — premium
                // posting only exists inside a boosted campaign (2026-08-12).
                fulfilment: c.fulfilment ?? null,
                boostedPostingCovered: c.boostedPostingCovered ?? null,
                boostedPostingUncoveredReason: c.boostedPostingUncoveredReason ?? null,
                // ⛳ And the PENDING half of the same fact, so the picker's
                // boosted mark covers a deal whose partner call has not landed
                // yet. Display only — the premium-rail flag still reads
                // `fulfilment`.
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
                  // FORWARD THESE. This mapping re-spells the wire shape
                  // field by field, so a flag the server started sending
                  // stops here unless it is named — which is exactly how the
                  // composer went on offering dead accounts while the API
                  // already knew better.
                  tokenExpired: a.tokenExpired,
                  // ⛳ THE RAIL MARKER. Without it every account reads as a
                  // normal-rail account and the boosted half of the toggle
                  // shows an empty list — see `accountMatchesRail`.
                  provider: a.provider ?? null,
                  swelloTikTokDefaultsAvailable: a.swelloTikTokDefaultsAvailable,
                  swelloYouTubeDefaultsAvailable: a.swelloYouTubeDefaultsAvailable,
                  swelloInstagramAvailable: a.swelloInstagramAvailable,
                  swelloFacebookCrosspostAvailable: a.swelloFacebookCrosspostAvailable,
                  swelloTrialReelAvailable: a.swelloTrialReelAvailable,
                  swelloLinkState: a.swelloLinkState ?? null,
                  boostedFacebookCrosspost: a.boostedFacebookCrosspost,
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
        </SectionErrorBoundary>
      ) : (
        <SectionErrorBoundary name="planner" label="your planner">
          <div className="space-y-3">
            {/* The status strip: directly above the planner toolbar, in all
                three views. It hides itself on error or with no videos. */}
            <PlannerStatusStrip
              refreshKey={plannerKey}
              focusPhase={focusPhase}
              onPhaseClick={handleStatusClick}
            />
            {plannerBody}
          </div>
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
          in the tree. Shown in the List view only: Board and Calendar have no
          row to add. */}
      {activeTab === "planner" && showTrendingStrip && plannerView === "list" && (
        <TrendingInspirationStrip />
      )}

      {activeTab === "planner" && <CreatorWorkspaceHub />}

      {/* Row slide-out — everything that left the table (platforms, reference,
          per-platform settings) is adjustable in here. */}
      {slideoutMounted && (() => {
        const campaign = slideoutCampaignId
          ? campaigns.find((c) => c.id === slideoutCampaignId)
          : null;
        return (
          /*
            Its OWN Suspense boundary, and this is the first half of the
            "it goes to the top of the planner" bug.

            The whole page already sits under one Suspense (see the default
            export — `useSearchParams` needs it). The slide-out subtree pulls
            `next/dynamic` chunks (the inspiration picker, the reference-video
            cell). When one of those suspends, React hides EVERY node inside
            the nearest boundary with `display: none !important` and swaps in
            the fallback. With the page-level boundary as the nearest one that
            meant the planner — 1,200px of it — went to `display: none` for a
            frame, the document collapsed to the viewport height, and the
            browser clamped `window.scrollY` to 0. The content came back; the
            scroll position did not.

            Catching the suspension here keeps it inside the portal-rendered
            panel. `fallback={null}` because the panel animates in over the
            page anyway — there is nothing to hold a place for.
          */
          <Suspense fallback={null}>
          <PlannerSlideout
            open={slideoutOpen}
            onClose={() => {
              closeSlideout();
              // Bump plannerKey so the table refetches in case a post was
              // edited but the user dismissed instead of saving (the
              // ripple:planner-refresh event fires only on explicit changes).
              setPlannerKey((k) => k + 1);
            }}
            campaignId={campaign?.id ?? ""}
            campaignName={campaign?.name ?? ""}
            campaignColor={campaign?.color ?? "var(--color-primary)"}
            campaignDefaultHashtags={campaign?.defaultHashtags ?? undefined}
            campaignAccounts={(campaign?.connectedAccounts ?? []).map((a) => ({
              swelloTikTokDefaultsAvailable: a.swelloTikTokDefaultsAvailable === true,
              swelloYouTubeDefaultsAvailable: a.swelloYouTubeDefaultsAvailable === true,
              swelloInstagramAvailable: a.swelloInstagramAvailable === true,
              swelloFacebookCrosspostAvailable: a.swelloFacebookCrosspostAvailable === true,
              swelloTrialReelAvailable: a.swelloTrialReelAvailable === true,
              boostedFacebookCrosspost: a.boostedFacebookCrosspost ?? null,
              id: a.id,
              platform: a.platform,
              username: a.username,
              tokenExpiresAt: a.tokenExpiresAt,
              provider: a.provider ?? null,
            }))}
            campaigns={campaigns.map((c) => ({
              id: c.id,
              name: c.name,
              color: c.color ?? "var(--color-primary)",
              defaultHashtags: c.defaultHashtags ?? undefined,
              connectedAccounts: (c.connectedAccounts ?? []).map((a) => ({
                swelloTikTokDefaultsAvailable: a.swelloTikTokDefaultsAvailable === true,
                swelloYouTubeDefaultsAvailable: a.swelloYouTubeDefaultsAvailable === true,
                swelloInstagramAvailable: a.swelloInstagramAvailable === true,
                swelloFacebookCrosspostAvailable: a.swelloFacebookCrosspostAvailable === true,
                swelloTrialReelAvailable: a.swelloTrialReelAvailable === true,
                boostedFacebookCrosspost: a.boostedFacebookCrosspost ?? null,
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
              boostedPostingCovered: c.boostedPostingCovered ?? null,
              boostedPostingUncoveredReason: c.boostedPostingUncoveredReason ?? null,
              // ⛳ The PENDING half. `PlannerSlideout.CampaignOption` has read
              // this since its own conversion, but this map never sent it — so
              // the field was always `undefined` there and the converted
              // predicate collapsed straight back to the old raw check. That is
              // the silent-no-op class the sweep is meant to close.
            }))}
            prefillDate={slideoutDate}
            existingPostId={slideoutPostId}
            slotIndex={slideoutSlotIndex}
            onPostCreated={() => {
              closeSlideout();
              setPlannerKey((k) => k + 1);
            }}
            onPostUpdated={() => {
              setPlannerKey((k) => k + 1);
            }}
          />
          </Suspense>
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
    </SendClipsAccessProvider>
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
