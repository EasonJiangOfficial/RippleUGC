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
 *   │ New video  ││ Planner ││ Campaigns │   [ Set up Drive ] [ Your accounts ]
 *   └────────────┘└─────────┘└───────────┘
 *
 *   - **New video** (default) — the composer, INLINE. Post or Plan, then one
 *     decision per screen. `components/posts/composer/NewVideoComposer.tsx`.
 *   - **Planner** — the list, with a `List ↔ Calendar` toggle INSIDE it (D9;
 *     Calendar is a view, not a tab) and a row click that opens the existing
 *     slide-out (D8).
 *   - **Campaigns** — `components/campaigns/CampaignsPageContent`, mounted.
 *
 * ── 2026-08-02 — the owner reversed two of those calls ──────────────────────
 *
 *   1. **Campaigns is a TAB again.** Owner, verbatim: *"add campaigns tab
 *      back"*. §4's table said "Removed outright: … the Campaigns tab"; that
 *      row is struck through in the PRD rather than deleted, so the reasoning
 *      stays legible. `components/campaigns/CampaignsPageContent` is MOUNTED
 *      here — the same component `/campaigns` renders, not a copy — so the
 *      standalone route keeps working and there is exactly one campaigns UI.
 *   2. **Google Drive gets a signpost.** Owner: *"add an option to edit or
 *      setup google drive autoposting"*. The Drive watcher stays where §8.2
 *      put it (inside the accounts modal — it is still an ops feature), but a
 *      header button now points at it and, crucially, SAYS WHICH STATE YOU ARE
 *      IN: "Set up Drive" when no folder is configured, "Edit Drive" plus the
 *      folder name when one is being watched. See `lib/drive/entry-point.ts`.
 *
 * Where the rest went, so nothing reads as silently deleted:
 *   - Accounts   → `components/posts/AccountsModal.tsx` (D5/D6). `/accounts`
 *                  the ROUTE is gone; its OAuth return target moved with it —
 *                  see `lib/accounts-surface.ts`.
 *   - Drive      → `components/posts/DriveAutoPostSettings.tsx`, inside that
 *                  modal, now reachable in one click from the header button
 *                  described above.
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

import { useState, useEffect, useCallback, Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  CalendarDays,
  Folders,
  HardDrive,
  ListVideo,
  Plus,
  Share2,
} from "lucide-react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { PostCalendar } from "@/components/posts/PostCalendar";
import { AccountsModal } from "@/components/posts/AccountsModal";
import { NewVideoComposer } from "@/components/posts/composer/NewVideoComposer";
import {
  FirstRunChecklist,
  TrendingInspirationStrip,
} from "@/components/posts/PlannerEmptyState";
import { CreatorWorkspaceHub } from "@/components/creator/CreatorWorkspaceHub";
import { CampaignsPageContent } from "@/components/campaigns/CampaignsPageContent";
import { deriveDriveEntryPoint } from "@/lib/drive/entry-point";
import { deriveCounterView, type UploadLimit } from "@/lib/planner/upload-counter";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { ACCOUNTS_SURFACE_PARAM } from "@/lib/accounts-surface";
import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";
import { useSpotlightTarget } from "@/lib/spotlight";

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
  /**
   * Google Drive watch folder, if this campaign has one. `GET /api/campaigns`
   * returns the flag plus the folder's display name — no tokens, no ids.
   * Drives the header's "Set up Drive" / "Edit Drive · <folder>" label.
   */
  driveWatchFolder?: { isActive: boolean; folderName?: string | null } | null;
  brandId?: string | null;
  brand?: {
    id: string;
    brandName: string | null;
    name?: string | null;
    /** "COMMUNITY" marks a metrics-only program a creator can view but NOT
     *  post to. Drives the postable-campaign filter. */
    orgType?: "BRAND" | "COMMUNITY" | null;
  } | null;
}

/**
 * THREE tabs since 2026-08-02 (owner: "add campaigns tab back"). Calendar is
 * still not one of them — it is a VIEW inside Planner (D9), and that has not
 * changed. Accounts is still a modal (D5/D6).
 */
type AutoPosterTab = "new" | "planner" | "campaigns";
/** Calendar is a VIEW inside Planner, never a tab (D9). */
type PlannerView = "list" | "calendar";

// ─── Page ────────────────────────────────────────────────────────────────────

function AutoPosterPageInner() {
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
  const [accountsOpen, setAccountsOpen] = useState(false);
  // Which section the modal lands on. "posting-source" is set only by the
  // Drive button below; everything else (header button, OAuth return) keeps
  // the default so the Drive panel stays collapsed for people who did not ask
  // for it.
  const [accountsSection, setAccountsSection] = useState<
    "accounts" | "posting-source"
  >("accounts");
  const accountsParam = searchParams.get(ACCOUNTS_SURFACE_PARAM);
  useEffect(() => {
    if (accountsParam) {
      setAccountsSection("accounts");
      setAccountsOpen(true);
    }
  }, [accountsParam]);
  const openAccounts = useCallback(() => {
    setAccountsSection("accounts");
    setAccountsOpen(true);
  }, []);
  const openDriveSettings = useCallback(() => {
    setAccountsSection("posting-source");
    setAccountsOpen(true);
  }, []);

  const { roadmap } = useCreatorOnboardingRoadmap();

  // The onboarding checklist's "Connect posting source" CTA lands here and
  // flashes this control. The posting source now lives INSIDE the accounts
  // modal, so this button is the thing that leads to it — spotlighting it
  // keeps onboarding step ② pointing at a real, visible target.
  const { ref: accountsSpotlightRef } =
    useSpotlightTarget<HTMLButtonElement>("connect-posting-source");

  // ─── Plan status ──────────────────────────────────────────────────────────
  const [uploadLimit, setUploadLimit] = useState<UploadLimit | null>(null);
  useEffect(() => {
    fetch("/api/user/plan")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.uploads) setUploadLimit(data.uploads);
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
  // on `!hasAccount` ALONE reproduced the very bug the comment above describes,
  // through the other door: a creator with 140 scheduled posts who loses their
  // last connected account had their entire Planner replaced by "Let's get your
  // first video posting automatically" — work looking deleted, no error, no way
  // back. That is production-reachable and not rare: `instagram-deauth`
  // (app/api/auth/instagram-deauth/route.ts) stamps `disconnectedAt` whenever a
  // user revokes Ripple in Instagram's own settings, brand removal does the
  // same, and so does any delete-then-reconnect.
  //
  // Someone with posts is BY DEFINITION not on their first run. They get the
  // real surfaces plus the reconnect prompt below. `plannerIsEmpty` defaults
  // false, so an unknown planner also falls to the real surfaces — the
  // fail-safe direction, since hiding a creator's work is far worse than
  // showing a checklist one render late.
  const showFirstRun =
    setupLoaded && !setupUnknown && !hasAccount && plannerIsEmpty;

  // An established creator with no account still needs telling — their posts
  // cannot publish — but as a banner ABOVE their work, never instead of it.
  const showReconnectPrompt =
    setupLoaded && !setupUnknown && !hasAccount && !plannerIsEmpty;

  const showTrendingStrip = setupLoaded && hasAccount && plannerIsEmpty;

  // ─── Google Drive entry point (owner 2026-08-02) ──────────────────────────
  // The label is derived, never fixed: "Set up Drive" on an account that is
  // already watching a folder would read as "you have nothing", and "Edit
  // Drive" on an account with none promises a config that isn't there. While
  // the campaigns fetch is in flight — or has FAILED — neither is knowable, so
  // it says neither. See lib/drive/entry-point.ts.
  const driveEntry = deriveDriveEntryPoint(campaigns, {
    loaded: campaignsLoaded,
    failed: campaignsFailed,
  });

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="max-w-7xl mx-auto space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header — a title, a quiet counter, one button. No subtitle. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-themed">Auto Poster</h1>

        {/* WRAPS. Adding the Drive button made this group 475px wide, which
            overflowed a 390px viewport and put the whole page into a sideways
            scroll — the counter plus two buttons cannot share one line on a
            phone. `justify-end` keeps the buttons hanging off the right edge
            once they drop to their own row. */}
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-4 gap-y-2">
          {/* Videos today — KEPT, but quiet: small grey text, and the bar only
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
              <div className="flex items-center gap-2">
                <span className="text-xs text-themed-dim whitespace-nowrap">
                  Videos today
                </span>
                {nearLimit && (
                  <div className="w-20 h-1 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        counter.barColor === "red" ? "bg-red-500" : "bg-amber-500"
                      }`}
                      style={{ width: `${counter.barWidthPct ?? 0}%` }}
                    />
                  </div>
                )}
                <span
                  className={`text-xs tabular-nums whitespace-nowrap ${
                    counter.atOrOverLimit
                      ? "font-semibold text-red-500"
                      : "text-themed-dim"
                  }`}
                >
                  {counter.label}
                </span>
              </div>
            );
          })()}

          {/* Google Drive auto-posting. Hidden during the first run — the
              checklist owns that screen and §8.2 is explicit that ops features
              must not greet a brand-new creator. Everyone else gets a
              signpost to the watcher, labelled with the state they are in. */}
          {!showFirstRun && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={openDriveSettings}
              aria-label={driveEntry.ariaLabel}
              data-testid="drive-entry-point"
              data-drive-state={driveEntry.state}
            >
              <HardDrive className="w-4 h-4 mr-1.5 shrink-0" />
              <span className="whitespace-nowrap">{driveEntry.label}</span>
              {driveEntry.detail && (
                <span
                  aria-hidden="true"
                  className="ml-1.5 hidden max-w-[10rem] truncate text-themed-dim sm:inline"
                >
                  {driveEntry.detail}
                </span>
              )}
            </Button>
          )}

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

      {/* ─── Three tabs. Campaigns came back 2026-08-02 by owner request. ───
          It wraps at 390px rather than scrolling sideways, so nothing is
          reachable only by a horizontal drag. */}
      <div className="sticky top-0 z-10 -mx-2 px-2 py-2 backdrop-blur-md bg-[var(--background)]/70 border-b border-themed">
        <div
          role="tablist"
          aria-label="Auto Poster"
          className="flex flex-wrap items-center gap-1 surface-secondary border border-themed rounded-xl p-1 w-fit max-w-full"
        >
          {([
            { key: "new" as const, label: "New video", icon: Plus },
            { key: "planner" as const, label: "Planner", icon: ListVideo },
            { key: "campaigns" as const, label: "Campaigns", icon: Folders },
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

      {/* No connected account, but this creator HAS posts — so they are not on
          their first run. Warn them (nothing can publish) without taking their
          Planner away. See `showReconnectPrompt`. */}
      {showReconnectPrompt && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3"
        >
          <p className="text-sm text-themed">
            No connected account — your scheduled posts can&apos;t publish until
            you reconnect one. Your posts are safe.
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
            posts are safe — this is just the setup check.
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

      {activeTab === "campaigns" ? (
        /* Owner 2026-08-02: "add campaigns tab back". The SAME component
           `/campaigns` renders — mounted, not copied — so the standalone route
           keeps working and there is one campaigns UI to maintain, not two.
           `hideHeading` only drops its <h1>: this page already has one, and the
           New Campaign / Join Brand buttons stay. */
        <div data-testid="campaigns-tab-panel">
          <CampaignsPageContent hideHeading />
        </div>
      ) : activeTab === "new" ? (
        showFirstRun ? (
          <FirstRunChecklist
            hasCampaign={hasCampaign}
            hasAccount={hasAccount}
            onConnectAccounts={openAccounts}
            onStartVideo={() => setActiveTab("new")}
          />
        ) : (
          <NewVideoComposer
            campaigns={campaigns.map((c) => ({
              id: c.id,
              name: c.name,
              defaultHashtags: c.defaultHashtags ?? null,
              connectedAccounts: c.connectedAccounts.map((a) => ({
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
          />
        )
      ) : showFirstRun ? (
        <FirstRunChecklist
          hasCampaign={hasCampaign}
          hasAccount={hasAccount}
          onConnectAccounts={openAccounts}
          onStartVideo={() => setActiveTab("new")}
        />
      ) : showTrendingStrip ? (
        <TrendingInspirationStrip />
      ) : plannerView === "calendar" ? (
        <div className="space-y-4">
          <PlannerViewToggle value={plannerView} onChange={setPlannerView} />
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
            toolbarLeading={
              <PlannerViewToggle value={plannerView} onChange={setPlannerView} />
            }
            onRowClick={(campaignId, date, postId, slotIndex) => {
              setSlideoutCampaignId(campaignId);
              setSlideoutDate(date);
              setSlideoutPostId(postId);
              setSlideoutSlotIndex(slotIndex ?? 0);
              setSlideoutOpen(true);
            }}
          />
        </div>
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
        initialSection={accountsSection}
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
        nextStep={roadmap?.nextStep ?? null}
        onAccountsChanged={refreshSetupState}
      />
    </div>
  );
}

// ─── List ↔ Calendar (D9: a segmented control, not a tab) ────────────────────

function PlannerViewToggle({
  value,
  onChange,
}: {
  readonly value: PlannerView;
  readonly onChange: (next: PlannerView) => void;
}) {
  return (
    <div
      className="flex items-center gap-0.5 rounded-xl border border-themed surface-secondary p-0.5"
      role="group"
      aria-label="Planner view"
    >
      {([
        { key: "list" as const, label: "List", icon: ListVideo },
        { key: "calendar" as const, label: "Calendar", icon: CalendarDays },
      ]).map(({ key, label, icon: Icon }) => {
        const isActive = value === key;
        return (
          <button
            key={key}
            type="button"
            onClick={() => onChange(key)}
            aria-pressed={isActive}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
              isActive
                ? "bg-white text-themed shadow-sm dark:bg-white/10"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        );
      })}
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
