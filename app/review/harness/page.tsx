import { notFound } from "next/navigation";
import Link from "next/link";

/**
 * Index of the visual-verification harness surfaces. See
 * `e2e/visual/README.md` for the full explanation and capture command.
 * Gated out of production builds (this whole route only renders under
 * `next dev` — see the sibling harness pages for why).
 */
export default function HarnessIndex() {
  if (process.env.NODE_ENV === "production") notFound();

  const pages = [
    {
      href: "/review/harness/boosted-snapchat-not-landed/harness-not-landed",
      label:
        "Boosted Snapchat not landed — the post page with Snapchat settled FAILED and its credits back (creator view); /harness-admin-limited is the admin's Refund Snapchat credits control",
    },
    {
      href: "/review/harness/boosted-snapchat-admin",
      label:
        "Boosted Snapchat + trial reels — deal cards with Snapchat empty (dashed) and attached, Admin > Boosted accounts with and without a Snapchat row, and the credit calculator (?state=cards-empty|cards-attached|admin-empty|admin-attached|calculator)",
    },
    {
      href: "/review/harness/accounts-boosted-mark",
      label:
        "Your Accounts — a partner (boosted) card wearing the shared BoostedMark instead of the old grey “Managed by the Ripple team” pill, beside an ordinary OAuth card that keeps its green Active pill",
    },
    {
      href: "/review/harness/activity-log-summary",
      label:
        "Activity Log — humanised publish failures (YouTube upload quota, TikTok's app-wide creator cap, a dead credential) beside the raw rows that shipped before, with the full payload behind Technical details",
    },
    {
      href: "/review/harness/analytics-day-calendars",
      label:
        "Analytics — Views by platform and Videos by platform, each with Chart | Calendar, plus View distribution",
    },
    {
      href: "/review/harness/finances-earnings-calendar",
      label:
        "Finances — Earnings card (Calendar | Over time) with paid-day grid, By UGC Deal, trend",
    },
    {
      href: "/review/harness/owner-nav",
      label:
        "Sidebar — owner nav: staff rows for a seat-holding creator, the merged Student/Owner program sections, the community Settings row (?seat=OWNER|EDITOR|NONE, ?theme=, ?collapsed=1)",
    },
    {
      href: "/review/harness/deal-revenue-gap",
      label:
        "UGC deal — Revenue Tracking card + the relocated deal status control (?mode=view|edit, ?earnings=empty|some, ?archived=1). Measured by e2e/visual/tools/dealgap.mjs",
    },
    {
      href: "/review/harness/video-cover-crop",
      label:
        "Cover image — zoom and position on a picked frame and on an uploaded image, with the 9:16 crop window (?videoId=<id>, needs a signed-in owner of that video)",
    },
    {
      href: "/review/harness/deal-view-window-banner?state=shown",
      label:
        "UGC Deal view-window warning — shown vs hidden (?state=shown|hidden)",
    },
    {
      href: "/review/harness/settings-visibility-cards",
      label:
        "Settings → What people see — Creators + Team members tabs, loaded vs load-FAILED (Save locked)",
    },
    {
      href: "/review/harness/posting-paused-gate",
      label:
        "Posting paused — the client gate: publish controls disabled with a visible reason, planning controls untouched (paused vs live, side by side)",
    },
    {
      href: "/review/harness/admin-nav-badge",
      label:
        "System Health tab badge — nothing wrong / transient WARN / escalated WARN / CRITICAL",
    },
    {
      href: "/review/harness/phase-pills",
      label:
        "Planner phase pills — all six states on card + page, both themes (contrast)",
    },
    {
      href: "/review/harness/popular-creator-panel",
      label: "Admin popular-creator panel — row states",
    },
    {
      href: "/review/harness/popular-creator-card",
      label: "PopularCreatorCard — ref: placeholder-creator fix",
    },
    {
      href: "/review/harness/pay-flat-rate",
      label: "Shared pay-structure form — flat-rate lane",
    },
    {
      href: "/review/harness/inspiration-picker-tabs",
      label: "Inspiration picker — four-tab row (with UGC deal)",
    },
    {
      href: "/review/harness/inspiration-picker-tabs-no-campaign",
      label: "Inspiration picker — three-tab row (no UGC deal)",
    },
    {
      href: "/review/harness/inline-video-player",
      label: "InlineVideoPlayer — preparing / failed / unsupported shells",
    },
    {
      href: "/review/harness/batch-plan?world=source",
      label: "Batch plan vids — ① source (upload default, Drive a peer)",
    },
    {
      href: "/review/harness/batch-plan?world=plan",
      label: "Batch plan vids — ② plan, premium mark affordable (total quoted)",
    },
    {
      href: "/review/harness/batch-plan?world=premiumShortfall",
      label:
        "Batch plan vids — ② 20 premium rows on a 1-post balance (blocked, total named)",
    },
    {
      href: "/review/harness/batch-plan?world=capped",
      label: "Batch plan vids — ② the day cap will truncate this batch",
    },
    {
      href: "/review/harness/batch-plan?world=editAssign",
      label:
        "Batch plan vids — ② 5 clips assigned for auto editing (total quoted before commit)",
    },
    {
      href: "/review/harness/batch-plan?world=editShortfall",
      label:
        "Batch plan vids — ② 4 clips assigned on a 1-edit balance (refused, real total named)",
    },
    {
      href: "/review/harness/batch-plan?world=discordNudge",
      label:
        "Batch plan vids — ① no Discord link (optional nudge, auto-edit toggle still live)",
    },
    {
      href: "/review/harness/inline-reconnect",
      label: "Inline Reconnect — composer panel + post-detail notice",
    },
    {
      href: "/review/harness/account-reconnect-banner",
      label:
        "AccountReconnectBanner — identity checkpoint vs. reconnect classes",
    },
    {
      href: "/review/harness/trending-now",
      label: "Trending Now — full feed (paginated)",
    },
    {
      href: "/review/harness/trending-now-thin",
      label: "Trending Now — thin feed (Daily range, one page)",
    },
    {
      href: "/review/harness/trending-now-empty",
      label: "Trending Now — empty state (no popular-creator posts in range)",
    },
    {
      href: "/review/harness/lesson-finish-footer",
      label:
        "Lesson Finish — beside the title, disabled+tooltip, gate, unlock, and write-failure states",
    },
    {
      href: "/review/harness/public-review?state=pending",
      label:
        "Public review page — awaiting a decision (optional feedback + Approve / Deny)",
    },
    {
      href: "/review/harness/public-review?state=approved-with-feedback",
      label:
        "Public review page — APPROVED with a note (feedback decoupled from the decision)",
    },
    {
      href: "/review/harness/review-outcome?state=denied",
      label: "Planner slide-out — denied + reviewer feedback + resubmit",
    },
    {
      href: "/review/harness/review-outcome?state=denied-draft",
      label:
        "Planner slide-out — the same denial on a TARGET-LESS row (compose branch; the owner-reported gap)",
    },
    {
      href: "/review/harness/review-outcome?state=accepted",
      label: "Planner slide-out — Accepted tag, backed by a recorded decision",
    },
    {
      href: "/review/harness/review-outcome?state=no-decision",
      label:
        "Planner slide-out — SCHEDULED with NO decision on file: renders nothing (#1173)",
    },
    {
      href: "/review/harness/post-review-outcome/harness-post-review-outcome?state=denied",
      label:
        "Post detail page — denied + feedback + re-upload + resubmit, above the fold",
    },
    {
      href: "/review/harness/post-review-outcome/harness-post-review-outcome?state=accepted",
      label: "Post detail page — Accepted tag + the reviewer's note",
    },
    {
      href: "/review/harness/post-review-outcome/harness-post-review-outcome?state=no-decision",
      label: "Post detail page — no decision on file: renders nothing (#1173)",
    },
    {
      href: "/review/harness/public-review?state=already-published",
      label: "Public review page — already live (honest status, no buttons)",
    },
    {
      href: "/review/harness/public-review?state=scheduled-no-approval",
      label:
        "Public review page — scheduled, no approval ever required (owner-reported bug fix)",
    },
    {
      href: "/review/harness/public-review?state=revoked",
      label: "Public review page — revoked link",
    },
    {
      href: "/review/harness/review-link-share",
      label: "Brand review link — slide-out + post-card share affordance",
    },
    {
      href: "/review/harness/alert-groups",
      label: "Admin alert feed — grouped rows, drill-down, empty state",
    },
    {
      href: "/review/harness/creator-identity-cards",
      label: "Creator card identity — displayName null vs populated",
    },
    {
      href: "/review/harness/creators-roster-card",
      label:
        "Creators roster card + tracker — empty-state noise removed, date joined / days in program",
    },
    {
      href: "/review/harness/campaign-deactivate-top",
      label:
        "Campaign detail header — deactivate next to the campaign name",
    },
    {
      href: "/review/harness/campaign-account-status",
      label:
        "UGC Deal vs accounts page — expired-account label agreement",
    },
    {
      href: "/review/harness/error-boundaries?variant=normal",
      label:
        "Segment error boundaries (#57) — /finances, /campaigns/[id], /posts/create, /brand/payments",
    },
    {
      href: "/review/harness/error-boundaries?variant=chunk",
      label: "Segment error boundaries (#57) — chunk-load / new-version variant",
    },
    {
      href: "/review/harness/add-to-planner-slideout?case=stored-script",
      label: "AddToPlannerSlideout — script under post details (stored script)",
    },
    {
      href: "/review/harness/add-to-planner-slideout?case=no-script",
      label: "AddToPlannerSlideout — no stored script (transcribe button)",
    },
    {
      href: "/review/harness/add-to-planner-slideout?case=long-script",
      label: "AddToPlannerSlideout — long (~20-line) script",
    },
    {
      href: "/review/harness/ask-panel-contextual",
      label:
        "Ask console — contextual suggestion chips (UGC deal + niche mix, long name)",
    },
    {
      href: "/review/harness/ask-panel-general-fallback",
      label: "Ask console — general-only suggestion chips (no campaigns/niches)",
    },
    {
      href: "/review/harness/org-resources-library?case=populated",
      label: "Org Resources library — populated (folders + all four kinds)",
    },
    {
      href: "/review/harness/org-resources-library?case=empty",
      label: "Org Resources library — empty root",
    },
    {
      href: "/review/harness/org-resources-library?case=error",
      label: "Org Resources library — load error",
    },
    {
      href: "/review/harness/org-resource-picker",
      label:
        "OrgResourcePicker — empty library, selected/unselected, long title, disabled, all-selected",
    },
    {
      href: "/review/harness/member-org-resources?surface=course",
      label:
        "Member course lesson — attached Library resources (all kinds + signing failure + long title)",
    },
    {
      href: "/review/harness/member-org-resources?surface=roadmap",
      label: "Member roadmap step — attached Library resources",
    },
    {
      href: "/review/harness/leader-attach-resources?surface=course",
      label: "Leader course builder — OrgResourcePicker wired into the real lesson row",
    },
    {
      href: "/review/harness/leader-attach-resources?surface=roadmap",
      label: "Leader roadmap builder — OrgResourcePicker wired into the real step row",
    },
    {
      href: "/review/harness/sidebar-resources-nav?org=community&hidden=0",
      label: "Sidebar `resources` entry — community nav, visible",
    },
    {
      href: "/review/harness/sidebar-resources-nav?org=brand&hidden=0",
      label: "Sidebar `resources` entry — brand nav, visible",
    },
    {
      href: "/review/harness/sidebar-resources-nav?org=community&hidden=1",
      label: "Sidebar `resources` entry — hidden via hiddenNavItems",
    },
    {
      href: "/review/harness/sidebar-referrals-menu?locked=0",
      label: "Referrals moved into the account dropdown — unlocked",
    },
    {
      href: "/review/harness/sidebar-referrals-menu?locked=1",
      label: "Referrals in the account dropdown — onboarding-locked",
    },
    {
      href: "/review/harness/connect-warmup-warning-modal?case=instagram-connect",
      label:
        "ConnectWarmupWarningModal — Instagram connect (blocker fix: scrollable Modal + collapsed Personal-account disclosure)",
    },
    {
      href: "/review/harness/connect-warmup-warning-modal?case=close-cycle",
      label: "Modal regression check — CloseCycleConfirmModal",
    },
    {
      href: "/review/harness/connect-warmup-warning-modal?case=remove-creator",
      label: "Modal regression check — RemoveCreatorDialog",
    },
    {
      href: "/review/harness/top-videos-defect1",
      label:
        "BrandTopVideos — defect-1 fix: grid survives an unrelated parent re-render",
    },
    {
      href: "/review/harness/planner-remove-video",
      label:
        "PlannerSlideout — defect-2 fix: Remove uploaded video actually detaches + clears the review link",
    },
    {
      href: "/review/harness/planner-held-boosted?state=board",
      label:
        "Boosted posts under the approval model: planner rows + slideout for HELD (Waiting for approval · approve by <ET>), at Swello, refused, taken off the schedule; Change Time toasts (?state=board|held|too-late|closing|at-swello|refused|held-resave|blocked-resave|refused-resave)",
    },
    {
      href: "/review/harness/planner-ugc-deal-picker",
      label:
        "PlannerSlideout — UGC Deal dropdown: the portalled menu must paint ABOVE the slide-out panel (click it)",
    },
    // The REAL Auto Poster page against stubbed transport. `?world=` picks the
    // situation and `?tab=` the panel — it was capture-only until now, which
    // made the three owner reversals of 2026-08-02 hard to eyeball by hand.
    {
      href: "/review/harness/auto-poster?tab=campaigns",
      label: "Auto Poster — UGC Deals tab (§4-rev D10, owner reversal)",
    },
    {
      href: "/review/harness/auto-poster?world=driveWatching",
      label:
        "Auto Poster — Drive entry point, watching a folder (§4-rev D11). Drop ?world= for the 'Set up Drive' state",
    },
    {
      href: "/review/harness/auto-poster?tab=planner",
      label:
        "Auto Poster — Planner; hover, tap or Enter on a row's date opens the calendar (§4-rev D12)",
    },
    {
      href: "/review/harness/discord-connection",
      label:
        "Discord connection card + auto-edit gate — all nine ?discord= outcomes, linked/unlinked/unconfigured, and every blocked-gate reason",
    },
    {
      href: "/review/harness/admin-costs-sorting",
      label:
        "Admin per-user costs — sortable columns + community/brand filters. Add ?costSort=cost&costDir=asc, or ?costCommunity=Apex Creators / ?costBrand=Northside Studio, to open on that view",
    },
    {
      href: "/review/harness/creator-editor-roster",
      label:
        "Settings — creator editor roster (real CreatorEditorRoster, stubbed GET)",
    },
    {
      href: "/review/harness/boosted-differentiation",
      label:
        "Boosted vs normal: planner, cards, rail picker (eligible / ineligible / rail locked / credit short), boost panel",
    },
    {
      href: "/review/harness/boosted-slideout?state=create-boosted",
      label: "Planner slideout: create on a boosted campaign (eligible gate)",
    },
    {
      href: "/review/harness/boosted-slideout?state=create-boosted-ineligible",
      label: "Planner slideout: boosted campaign, ineligible plan (rail hidden)",
    },
    {
      href: "/review/harness/boosted-slideout?state=create-boosted-rail-locked",
      label: "Planner slideout: boosted campaign, rail locked (rail hidden)",
    },
    {
      href: "/review/harness/boosted-slideout?state=create-boosted-credit-short",
      label: "Planner slideout: boosted campaign, credit short (rail greyed)",
    },
    {
      href: "/review/harness/boosted-upgrade-cta?state=ineligible",
      label:
        "Boosted refusals: wizard + boost panel (plan / trial cap) + the picker's ineligible page, each with its upgrade link",
    },
    {
      href: "/review/harness/boosted-upgrade-cta?state=spent",
      label:
        "Boosted refusals: the picker's SPENT-inclusion page (a way back, deliberately no upsell)",
    },
    {
      href: "/review/harness/drive-rail-choice?world=boosted",
      label: "Drive rail choice: boosted / normal / ineligible / railLocked / creditShort",
    },
  ];

  return (
    <div className="max-w-xl mx-auto p-6 space-y-4">
      <h1 className="text-lg font-semibold text-themed">
        Visual-verification harness
      </h1>
      <p className="text-xs text-themed/50">
        Dev-only fixture surfaces for visually verifying auth-gated UI. See{" "}
        <code>e2e/visual/README.md</code>.
      </p>
      <ul className="space-y-2">
        {pages.map((p) => (
          <li key={p.href}>
            <Link
              href={p.href}
              className="text-sm text-[var(--color-primary)] hover:text-[var(--color-primary-hover)] underline"
            >
              {p.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
