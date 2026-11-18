"use client";

/**
 * CreatorIdentityBlock — the top of both coach creator pages
 * (`/community/creators/[id]`, `/brand/creators/[id]`): who this creator is and
 * where they are right now, in one compact card.
 *
 * Owner, 2026-10-23, on the old header card + stat strip + "Brands & UGC Deals"
 * card: "combine these ... it needs to be optimized for me to give feedback as a
 * coach to the creator and understand where they're at right now". It replaces
 * all three.
 *
 *   line 1  back · avatar · name · status pill · phase chip · Day N ... views · View portfolio
 *   line 2  handle chips (amber "Reconnect" when the token lapsed) · UGC deal
 *           chips · brand chips (one sideways-scrolling row on a phone)
 *   line 3  the "now" facts (contract E): roadmap step, last check-in, videos in
 *           7d, next milestone, bottleneck, up to 2 open alerts
 *
 * One home per figure: total views live ONLY here; platforms and handles live
 * only in the handle chips; roadmap x/y only in line 3. No email, no money, so
 * the same block serves the money-free community lens.
 *
 * The status pill is the roster's own `MemberStatusPicker` (pill-only under
 * View-as). Phase, milestone and bottleneck are read-only here; they are edited
 * in the roster Tracker.
 *
 * Coach controls (owner, 2026-11-03: "I want to be able to change whatever
 * for them, add deals, change info about deals, connecting accounts via
 * username"), community lens only, never under View-as, never on the brand
 * twin (which passes none of `activeDeals`, `archivedDeals`, `studentAccounts`).
 * Owner, 2026-11-04: "this ui is so messy, just have their ugc deals show up
 * and then each ugc deal when I clikck into it has their accounts or lets me
 * link their accounts". So on the coach view line 2 is ONLY:
 *  - one chip per active UGC deal (`activeDeals`: personal, joined and
 *    brand-sponsored; never a community's program row), with the number of
 *    accounts on it. It opens that deal's panel (CreatorDealEditor): its
 *    accounts, linking more, its terms, Archive;
 *  - "UGC deal" (+) opens AddDealPanel: join one of the open deals the student
 *    can join, or create one, accounts included; the new deal's chip is then
 *    selected and its panel opens (owner, 2026-11-04: "match the same type of
 *    flow as when you create a normal UGC campaign ... on the creator side");
 *  - "Archived (n)" opens the restore list.
 * Under it, "n accounts not on a UGC deal" (when n > 0) picks a deal and opens
 * its panel on "Link an account". No handle chip and no brand chip on this
 * view: an account lives on its deal.
 *
 * View-as and the brand twin keep the old line 2: every handle chip (a
 * tracking-only one says so), every deal chip and brand chip, no control.
 *
 * Refresh (owner, 2026-11-05: "It should just refresh all of the videos across
 * all of the accounts attached to that student. As if I were logged in as
 * Eason and refreshed my own"): the coach view only, beside View portfolio.
 * The sync runs inside the request (10-60 s), so the button holds its
 * "Refreshing…" state that long; on success `onRefreshed` refetches the page.
 * Icon-only on a phone, so line 1 never crowds the name.
 *
 * Sync health (owner, 2026-11-05: "Please make sure all the information on
 * there is accurate, including: how things sync up; when things sync up"),
 * community lens only; every field is optional, so the brand twin is as before:
 *  - line 3 ends with the ONE freshness line, "Data as of 3h ago · next sync
 *    4:00 AM" (the oldest account sync behind the numbers; the daily sync's
 *    UTC hour in the viewer's time);
 *  - a deal chip, and the unlinked line, carry the warning mark when an
 *    account on them fails; its panel row says which and why;
 *  - an account on the community's program row is on no UGC deal (it counts
 *    in "n accounts not on a UGC deal" and is locked) and the row is never a
 *    chip;
 *  - twins (one twinGroup: the same platform account connected twice) are one
 *    account everywhere: one entry, one count, on a deal when either row is;
 *  - View-as chips: twins as one, "· Sync failing", and a boosted account
 *    "· Boosted · no longer synced", last.
 */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Building2,
  Eye,
  Film,
  Flag,
  Handshake,
  History,
  Map as MapIcon,
  NotebookPen,
  OctagonAlert,
  Plus,
  RefreshCw,
  TriangleAlert,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { ViewProfileButton } from "@/components/marketplace/ViewProfileButton";
import {
  MemberStatusPicker,
  type MemberStatusOption,
} from "@/components/org/MemberStatusPicker";
import { PlatformMark } from "@/components/org/CreatorPostSlideout";
import { formatHandle, platformDisplayName } from "@/lib/platform-display";
import { formatCompactCount } from "@/lib/format-views";
import { computeProgressLogFreshness } from "@/lib/org/progress-log";
import { useToast } from "@/lib/toast-context";
import { timeAgo } from "@/lib/relative-time";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { CreatorDealEditor } from "@/components/org/CreatorDealEditor";
import { accountsLabel, ArchivedDealsSheet, LinkToDealSheet } from "@/components/org/CoachDealSheets";
import { AddDealPanel } from "@/components/org/AddDealPanel";
import {
  accountLabel,
  accountProfileHref,
  connectionsOf,
  isFailing,
  PARTNER_NOTE,
  PROGRAM_DEAL_NAME,
  OTHER_PROGRAM_DEAL_NAME,
  syncAgo,
  syncNote,
  TRACKING_TITLE,
  TWIN_TITLE,
  twinEntries,
} from "@/components/org/CreatorAccountsPanel";
import {
  coachRequest,
  coachUrls,
  refreshStudent,
  retryAfterLabel,
  waitForMatch,
  type AccountSyncFacts,
  type ActiveDeal,
  type ArchivedDeal,
  type CoachDeal,
  type CoachRefreshStatus,
  type PartnerAccount,
  type StudentAccount,
} from "@/components/org/coach-api";
import type { CreatorNowFacts } from "@/lib/org/creator-now";
import type { TrackerLight } from "@/lib/org/tracker";

export interface CreatorIdentityAccount extends AccountSyncFacts {
  platform: string;
  username: string;
  /** Server-resolved profile URL (YouTube channel id / TikTok permalink). */
  profileUrl?: string | null;
  needsReauth?: boolean;
  /** Added by username: Ripple reads it, it never posts. */
  trackingOnly?: boolean;
  /** A legacy boosted account: it no longer syncs. */
  partner?: boolean;
  /** Rows of this one platform account (twins); 1 when absent. */
  connections?: number;
}

export interface CreatorIdentityBlockProps {
  orgKind: "community" | "brand";
  creatorId: string;
  name: string | null;
  username: string | null;
  image: string | null;
  /** ISO; the full date behind "Day N". */
  joinedAt: string;
  totalViews: number;
  publicProfileUrl: string | null;
  accounts: readonly CreatorIdentityAccount[];
  /** The UGC deals in this org's lens (the Videos card's filter set). */
  deals: readonly { id: string; name: string }[];
  /** Community only: the brands this member works with. Empty hides the row. */
  brands?: readonly string[];
  /** Contract E; null on a legacy payload hides line 3. */
  now: CreatorNowFacts | null;
  readOnly: boolean;
  /** Community only: the student's deals this coach may edit (with or without an account). */
  dealTerms?: readonly CoachDeal[];
  /** Community only: every active UGC deal of the student (the coach's deal chips). */
  activeDeals?: readonly ActiveDeal[];
  /**
   * Community only: the student's archived brand deals. An account left on one
   * is on no UGC deal and may be moved off; they are never in Archived (n),
   * whose Restore is for personal deals only.
   */
  archivedBrandDeals?: readonly { id: string; name: string }[];
  /** Community only: the student's archived deals, for Restore. */
  archivedDeals?: readonly ArchivedDeal[];
  /** Community only: the student's live accounts, login and tracking-only. */
  studentAccounts?: readonly StudentAccount[];
  /** Community only: legacy boosted accounts, read-only ("Boosted · no longer synced"). */
  partnerAccounts?: readonly PartnerAccount[];
  /** Community only (ISO): the oldest last sync over the accounts with posts. */
  dataAsOf?: string | null;
  /** Community only: the daily sync's UTC hour. */
  dailySyncHourUtc?: number | null;
  /** A deal was added, saved, archived or restored: refetch whatever shows its terms. */
  onDealsChanged?: () => void;
  /** The payload is stale (a 409, an account change): refetch it. */
  onStale?: () => void;
  /** Coach view: every account's videos were re-synced; refetch everything that shows them. */
  onRefreshed?: () => void;
}

// Mirrors CreatorTracker's LIGHT_META (components/org/CreatorTracker.tsx, which
// this unit must not touch): the hue is the signal, the word always rides
// beside it so the light is never colour alone.
const LIGHT: Record<TrackerLight, { label: string; color: string }> = {
  GREEN: { label: "On track", color: "var(--color-success)" },
  YELLOW: { label: "At risk", color: "var(--color-warning)" },
  RED: { label: "Blocked", color: "var(--color-danger)" },
};

const CHIP =
  "inline-flex min-w-0 max-w-full items-center gap-1 rounded-full surface-secondary px-2 py-0.5 text-xs font-medium text-themed";
/**
 * A chip's list item: truncates in the wrapping row, keeps its width in the
 * phone scroller. A flex box, so every chip sits on the row's centre line
 * instead of on a text baseline that an icon or a plain text button shifts.
 */
const CHIP_ITEM = "flex min-w-0 max-w-full max-sm:max-w-[14rem] max-sm:shrink-0";
/**
 * The coach row WRAPS on a phone too (verifier, 2026-11-04: in the sideways
 * scroller "+ UGC deal" and "Archived (n)" sat off-screen). With no handle
 * chips it is short; a long deal name truncates inside its chip.
 */
const COACH_ROW = "flex min-w-0 flex-wrap items-center gap-1.5";
const COACH_ITEM = "flex min-w-0 max-w-full";
/** View-as and the brand twin: one row that scrolls sideways on a phone (it wrapped to four rows). */
const SCROLL_ROW =
  "flex min-w-0 flex-wrap items-center gap-1.5 max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:[scrollbar-width:none] max-sm:[&::-webkit-scrollbar]:hidden max-sm:[mask-image:linear-gradient(to_right,transparent,#000_1rem,#000_calc(100%_-_1rem),transparent)]";
/** A coach action in the chip row: a dashed chip, the same height as its neighbours. */
const ACTION_CHIP =
  "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-[var(--input-border)] px-2 py-px text-xs font-medium text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
/** A quiet text control in line 2: "Archived (n)", "n accounts not on a UGC deal". */
const QUIET_BUTTON =
  "nums inline-flex items-center whitespace-nowrap rounded-control px-1 py-0.5 text-xs text-themed-muted underline-offset-2 transition-colors duration-state ease-state hover:text-themed hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const EMPTY: readonly never[] = [];

/** One account across the payload's two lists. Handles are case-insensitive. */
function accountKey(platform: string, username: string): string {
  return `${platform}:${username.trim().replace(/^@+/, "").toLowerCase()}`;
}

const WARN_CHIP =
  "inline-flex min-w-0 max-w-full items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--color-warning)]";

function initials(name: string | null, username: string | null): string {
  const src = name?.trim() || username?.trim() || "?";
  return src
    .split(/[\s@._]+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

function fullDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * A progress-log entryDate is a CALENDAR date stored as UTC midnight, so it is
 * shown in UTC (a US evening must not print the day before).
 */
function fullCalendarDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * The viewer's LOCAL calendar day as the UTC midnight
 * `computeProgressLogFreshness` diffs on. Its default ("now" in UTC) runs a
 * day ahead in a US evening, after UTC midnight, so "Checked in 2d ago" sat
 * next to a log row dated yesterday.
 */
export function viewerCalendarToday(d: Date = new Date()): Date {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

/** "Step 6 of 12": the step they are on (done + 1), or "All 12 steps done". */
function roadmapLabel(r: { done: number; total: number }): string {
  return r.done >= r.total
    ? `All ${r.total} steps done`
    : `Step ${r.done + 1} of ${r.total}`;
}

export function CreatorIdentityBlock({
  orgKind,
  creatorId,
  name,
  username,
  image,
  joinedAt,
  totalViews,
  publicProfileUrl,
  accounts,
  deals,
  brands = [],
  now,
  readOnly,
  dealTerms = EMPTY,
  activeDeals = EMPTY,
  archivedBrandDeals = EMPTY,
  archivedDeals = EMPTY,
  studentAccounts = EMPTY,
  partnerAccounts = EMPTY,
  dataAsOf = null,
  dailySyncHourUtc = null,
  onDealsChanged,
  onStale,
  onRefreshed,
}: CreatorIdentityBlockProps) {
  const toast = useToast();
  const community = orgKind === "community";
  const coach = community && !readOnly;
  const studentRows = community ? studentAccounts : EMPTY;

  // The community's own program row is never a UGC deal and never a chip.
  const programIds = new Set(studentRows.flatMap((a) => (a.onProgramRow && a.campaignId ? [a.campaignId] : [])));
  // One entry per platform account: twins (one twinGroup) count once.
  const entries = twinEntries(studentRows);
  const hasTwins = entries.length < studentRows.length;

  // View-as and the brand twin: every deal chip, the lens's deals then any
  // coach-editable deal that has no account yet (no Videos filter lists it).
  const listed = new Set(deals.map((d) => d.id));
  const extra = community ? dealTerms.filter((d) => !listed.has(d.id)).map((d) => ({ id: d.id, name: d.name })) : [];
  const dealChips = [...deals, ...extra].filter((d) => !programIds.has(d.id));

  // The coach view: one chip per active deal. A deal the coach just added stays
  // selected. Its count is of accounts, so a twin pair on it counts once.
  const entriesOn = (dealId: string) => entries.filter((e) => e.members.some((m) => m.campaignId === dealId));
  const coachDeals = coach
    ? activeDeals
        .filter((d) => !programIds.has(d.id))
        .map((d) => (hasTwins ? { ...d, accountCount: entriesOn(d.id).length } : d))
    : EMPTY;
  const [selectedDeal, setSelectedDeal] = useState<{ id: string; name: string } | null>(null);
  // Every archived deal an account may be left on: personal ones (restorable,
  // in Archived (n)) and brand ones (not restorable here, never listed there).
  const archivedIds = new Set([...archivedDeals, ...archivedBrandDeals].map((d) => d.id));
  // The server's rule (lib/org/member-account-edit.ts isCoachOwnedOrigin): an
  // account may move off any active deal, an archived one, and THIS
  // community's program row (joining put it there). Another community's stays locked.
  const ownProgramIds = studentRows.flatMap((a) => (a.ownProgramRow && a.campaignId ? [a.campaignId] : []));
  const movableDealIds = new Set([...coachDeals.map((d) => d.id), ...archivedIds, ...ownProgramIds]);
  // On no deal, left on an archived one, or on the program row: not on a UGC
  // deal. A twin pair is on one when either row is.
  const onUgcDeal = (a: StudentAccount) => a.campaignId !== null && !archivedIds.has(a.campaignId) && !a.onProgramRow;
  const unlinked = coach ? entries.filter((e) => !e.members.some(onUgcDeal)) : EMPTY;
  const unlinkedLabel = `${accountsLabel(unlinked.length)} not on a UGC deal`;
  const unlinkedFailing = unlinked.some((e) => isFailing(e.primary));

  // Every handle chip. A tracking-only account is marked, and added when the
  // creator's account list does not carry it. Twins are one chip, a boosted
  // account says it no longer syncs, and those go last.
  const trackingKeys = new Set(
    studentRows.filter((a) => a.kind === "TRACKING").map((a) => accountKey(a.platform, a.username)),
  );
  // A boosted handle is marked only when no live row holds it: the live row's health is the chip's.
  const liveKeys = new Set(studentRows.map((a) => accountKey(a.platform, a.username)));
  const partnerKeys = new Set(
    partnerAccounts.map((p) => accountKey(p.platform, p.username)).filter((k) => !liveKeys.has(k)),
  );
  const accountKeys = new Set(accounts.map((a) => accountKey(a.platform, a.username)));
  const handleChips: CreatorIdentityAccount[] = [
    ...twinEntries(accounts).map((entry): CreatorIdentityAccount => {
      const a = entry.primary;
      const key = accountKey(a.platform, a.username);
      return {
        ...a,
        trackingOnly: a.trackingOnly || trackingKeys.has(key) || undefined,
        partner: a.partner || partnerKeys.has(key) || undefined,
        connections: connectionsOf(entry),
      };
    }),
    ...studentRows
      .filter((a) => a.kind === "TRACKING" && !accountKeys.has(accountKey(a.platform, a.username)))
      .map((a): CreatorIdentityAccount => ({ platform: a.platform, username: a.username, trackingOnly: true, sync: a.sync })),
  ].sort((a, b) => Number(Boolean(a.partner)) - Number(Boolean(b.partner)));

  // The deal panel stays mounted after it closes so the slideout plays its
  // exit; `key` remounts it fresh on every open. `deal` is the copy it opened
  // on: a deal just added is not in the payload until the refetch lands (the
  // panel opens then), and an archived one has left it (the panel closes on it).
  const [panel, setPanel] = useState<{
    id: string;
    deal: ActiveDeal | null;
    open: boolean;
    key: number;
    focusLink: boolean;
  } | null>(null);
  const openPanel = (id: string, opts: { focusLink?: boolean; seed?: ActiveDeal | null } = {}) =>
    setPanel((p) => ({
      id,
      deal: activeDeals.find((d) => d.id === id) ?? opts.seed ?? null,
      open: true,
      key: (p?.key ?? 0) + 1,
      focusLink: opts.focusLink ?? false,
    }));
  const closePanel = useCallback(() => setPanel((p) => (p ? { ...p, open: false } : p)), []);
  // The payload's copy once it has one (a newer version after a reload).
  const panelDeal = panel ? (activeDeals.find((d) => d.id === panel.id) ?? panel.deal) : null;

  const [sheet, setSheet] = useState<{ kind: "archived" | "link"; anchor: HTMLElement } | null>(null);
  const closeSheet = useCallback(() => setSheet(null), []);
  // Same mount rule as the panel: stays mounted to play its exit, `key` remounts it fresh.
  const [adder, setAdder] = useState<{ open: boolean; key: number } | null>(null);
  const openAdder = () => setAdder((a) => ({ open: true, key: (a?.key ?? 0) + 1 }));
  const closeAdder = useCallback(() => setAdder((a) => (a ? { ...a, open: false } : a)), []);

  const displayName = name?.trim() || (username ? formatHandle(username) : "Unknown creator");
  const firstName = name?.trim().split(/\s+/)[0] || (username ? formatHandle(username) : "them");
  // Every deal name the page knows, to say where an account is. The payload no
  // longer names the program row (it is not a UGC deal), so it is named for
  // what it is: "Moves from your community's program", or, for another
  // community's, "On another community's program. Only the student can move it."
  const ownPrograms = new Set(ownProgramIds);
  const dealNames = new Map([
    ...[...programIds].map((id) => [id, ownPrograms.has(id) ? PROGRAM_DEAL_NAME : OTHER_PROGRAM_DEAL_NAME] as const),
    ...[...deals, ...archivedDeals, ...archivedBrandDeals, ...activeDeals].map((d) => [d.id, d.name] as const),
  ]);
  const tracker = now?.tracker;
  const phase = tracker?.phase?.label ?? null;
  const light = tracker?.light ?? null;

  return (
    <section className="surface-card px-4 py-2.5 sm:px-5" data-testid="creator-identity">
      {/* Line 1. One wrapping row: on a phone the pills and the views drop
          under the name and use the card's full width. */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <div className="flex min-w-0 max-w-full items-center gap-2.5">
          <Link
            href={`/${orgKind}/creators`}
            aria-label="Back to Creators"
            className="-ml-1.5 grid h-7 w-7 shrink-0 place-content-center rounded-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
          </Link>
          <UserAvatar
            image={image}
            fallback={initials(name, username)}
            className="h-10 w-10 shrink-0 rounded-full border border-themed"
            fallbackClassName="bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-sm text-themed"
          />
          <h1 className="min-w-0 truncate text-heading-3 text-themed">{displayName}</h1>
        </div>
        <StatusControl
          orgKind={orgKind}
          creatorId={creatorId}
          initial={now?.status ?? null}
          readOnly={readOnly}
          displayName={displayName}
        />
        {(phase || light) && (
          <span
            className="inline-flex min-w-0 max-w-[14rem] items-center gap-1.5 rounded-full surface-secondary px-2 py-0.5 text-xs text-themed"
            data-testid="identity-phase"
          >
            {light && (
              <span
                aria-hidden
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: LIGHT[light].color }}
              />
            )}
            <span className="min-w-0 truncate">
              {phase}
              {phase && light && <span className="text-themed-dim"> · </span>}
              {light && <span className={phase ? "text-themed-muted" : undefined}>{LIGHT[light].label}</span>}
            </span>
          </span>
        )}
        {now?.dayN != null && (
          <p
            className="px-0.5 text-xs text-themed-muted"
            title={`Joined ${fullDate(joinedAt)}`}
            data-testid="identity-day"
          >
            Day <span className="nums">{now.dayN}</span>
          </p>
        )}
        {/* On a phone the row is 44px tall, so both buttons' invisible hit
            areas (HIT_AREA) fit inside it and never reach the rows around it. */}
        <div className="ml-auto flex shrink-0 items-center gap-3 max-sm:min-h-11">
          <p className="inline-flex items-center gap-1.5 text-body-sm text-themed-muted">
            <Eye className="h-3.5 w-3.5 text-themed-dim" aria-hidden />
            <span className="nums font-semibold text-themed">{formatCompactCount(totalViews)}</span>
            <span>views</span>
          </p>
          {coach && <RefreshButton creatorId={creatorId} onRefreshed={onRefreshed} />}
          <ViewProfileButton
            href={publicProfileUrl}
            className={`border-themed text-themed-muted hover:border-[var(--input-border)] hover:text-themed max-sm:py-1 ${HIT_AREA} max-sm:before:inset-x-0`}
          />
        </div>
      </div>

      {/* Lines 2 and 3 start under the name only from xl up (82px = the back
          arrow, 28 pulled 6 into the padding, + 10 + the 40 avatar + 10):
          below that the indent cost the chips a second row and pushed the
          first video tile under the 300px line at 1200 (View-as banner on). */}
      <div className="mt-1.5 space-y-1.5 xl:pl-[82px]">
        {/* Line 2: where they post and what they post for. On a phone it is
            one row that scrolls sideways (it wrapped to four rows). */}
        <ul
          // The view-only row scrolls sideways on a phone with no scrollbar;
          // both edges fade over the gutter, so a cut chip reads as "more this
          // way". The coach row wraps.
          className={coach ? COACH_ROW : SCROLL_ROW}
          aria-label={coach ? "UGC deals" : "Accounts and UGC deals"}
          data-testid="identity-chips"
        >
          {coach ? (
            <>
              {coachDeals.map((d) => {
                const selected = selectedDeal?.id === d.id;
                // Inset, so the ring sits inside the chip's own box.
                const ring = selected ? " ring-2 ring-inset ring-[color-mix(in_srgb,var(--color-primary)_55%,transparent)]" : "";
                const Icon = d.brandSponsored ? Building2 : Handshake;
                // The panel says which account and why; the chip says to look.
                const failing = entriesOn(d.id).some((e) => isFailing(e.primary));
                return (
                  <li key={d.id} className={COACH_ITEM}>
                    <button
                      type="button"
                      title={failing ? `${d.name} · ${SYNC_FAILING}` : d.name}
                      aria-label={`${d.name}, ${accountsLabel(d.accountCount)}${failing ? `, ${SYNC_FAILING}` : ""}`}
                      aria-haspopup="dialog"
                      aria-expanded={panel?.open === true && panel.id === d.id}
                      onClick={() => openPanel(d.id)}
                      className={`${CHIP}${ring} transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
                      data-testid="deal-chip"
                      data-deal-id={d.id}
                      data-selected={selected || undefined}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
                      <span className="truncate">{d.name}</span>
                      <span className="nums inline-flex shrink-0 items-center gap-0.5 font-normal text-themed-dim" aria-hidden>
                        <UserRound className="h-3 w-3" />
                        {d.accountCount}
                      </span>
                      {failing && <SyncAlert />}
                    </button>
                  </li>
                );
              })}
              <li className={COACH_ITEM}>
                <button
                  type="button"
                  aria-label="Add UGC deal"
                  aria-haspopup="dialog"
                  aria-expanded={adder?.open === true}
                  onClick={openAdder}
                  className={ACTION_CHIP}
                  data-testid="add-deal"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span>UGC deal</span>
                </button>
              </li>
              {archivedDeals.length > 0 && (
                <li className={COACH_ITEM}>
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    aria-expanded={sheet?.kind === "archived"}
                    onClick={(e) => setSheet({ kind: "archived", anchor: e.currentTarget })}
                    // -ml-1: a chip's gap away beside a chip, and on the row's
                    // edge when it wraps to a line of its own.
                    className={`-ml-1 ${QUIET_BUTTON}`}
                    data-testid="archived-deals"
                  >
                    {`Archived (${archivedDeals.length})`}
                  </button>
                </li>
              )}
            </>
          ) : (
            <>
              {handleChips.map((a) => (
                <li key={`${a.platform}:${a.username}`} className={CHIP_ITEM}>
                  <HandleChip account={a} label={accountLabel(a.platform, a.username, handleChips)} />
                </li>
              ))}
              {dealChips.map((d) => (
                <li key={d.id} className={CHIP_ITEM}>
                  <span className={CHIP} title={d.name} data-deal-id={d.id}>
                    <Handshake className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
                    <span className="truncate">{d.name}</span>
                  </span>
                </li>
              ))}
              {brands.map((b) => (
                <li key={b} className={CHIP_ITEM}>
                  <span className={CHIP} title={b}>
                    <Building2 className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
                    <span className="truncate">{b}</span>
                  </span>
                </li>
              ))}
            </>
          )}
        </ul>

        {unlinked.length > 0 && (
          <p className="text-caption">
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={sheet?.kind === "link"}
              // No deal yet: adding one is how they get onto one (its panel picks accounts).
              onClick={(e) => (coachDeals.length > 0 ? setSheet({ kind: "link", anchor: e.currentTarget }) : openAdder())}
              // -ml-1: the text starts on the line of the facts below, not 4px in.
              className={`-ml-1 ${QUIET_BUTTON}`}
              aria-label={unlinkedFailing ? `${unlinkedLabel}, ${SYNC_FAILING}` : undefined}
              data-testid="unlinked-accounts"
            >
              {unlinkedLabel}
              {unlinkedFailing && <SyncAlert className="ml-1" />}
            </button>
          </p>
        )}

        {/* Line 3: the now facts, then how fresh the page's numbers are (its
            one home), on the right when they share a line. */}
        {(now || dataAsOf || dailySyncHourUtc !== null) && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            {now && <NowFacts now={now} orgKind={orgKind} />}
            <Freshness dataAsOf={dataAsOf} hourUtc={dailySyncHourUtc} />
          </div>
        )}
      </div>

      {coach && panel && panelDeal && (
        <CreatorDealEditor
          key={`deal-${panel.key}`}
          creatorId={creatorId}
          deal={panelDeal}
          open={panel.open}
          onClose={closePanel}
          onSaved={() => onDealsChanged?.()}
          onArchived={() => {
            closePanel();
            onDealsChanged?.();
          }}
          onReload={() => onStale?.()}
          // Every row: the panel folds twins itself, so Remove takes each one off.
          accounts={studentAccounts}
          movableDealIds={movableDealIds}
          archivedDealIds={archivedIds}
          dealNames={dealNames}
          partnerAccounts={partnerAccounts}
          onAccountsChanged={() => onStale?.()}
          focusLink={panel.focusLink}
        />
      )}

      {coach && adder && (
        <AddDealPanel
          key={`adder-${adder.key}`}
          creatorId={creatorId}
          firstName={firstName}
          open={adder.open}
          onClose={closeAdder}
          // Every row: the panel lists each account once and binds every row of it.
          accounts={studentAccounts}
          movableDealIds={movableDealIds}
          archivedDealIds={archivedIds}
          dealNames={dealNames}
          onAdded={(added) => {
            setSelectedDeal({ id: added.id, name: added.name });
            // A partial result (an account or the pay did not save) is told in
            // the panel itself; a success toast beside it would contradict it.
            if (!added.partial) toast.success(added.joined ? "UGC deal joined" : "UGC deal added");
            onDealsChanged?.();
          }}
          onFinished={(added) => {
            closeAdder();
            // A deal the coach can edit opens at once, from the write's own
            // answer; a brand-sponsored join opens once the refetch lists it.
            openPanel(added.id, {
              seed: added.deal ? { ...added.deal, editable: true, brandSponsored: false, accountCount: 0 } : null,
            });
          }}
        />
      )}

      {coach && sheet?.kind === "archived" && archivedDeals.length > 0 && (
        <ArchivedDealsSheet
          creatorId={creatorId}
          deals={archivedDeals}
          anchor={sheet.anchor}
          onClose={closeSheet}
          onRestored={() => {
            if (archivedDeals.length <= 1) setSheet(null);
            toast.success("UGC deal restored");
            onDealsChanged?.();
          }}
        />
      )}

      {coach && sheet?.kind === "link" && coachDeals.length > 0 && (
        <LinkToDealSheet
          deals={coachDeals}
          anchor={sheet.anchor}
          onClose={closeSheet}
          onPick={(id) => {
            setSheet(null);
            openPanel(id, { focusLink: true });
          }}
        />
      )}
    </section>
  );
}

/** View portfolio's own button (ViewProfileButton + the override this block gives it). */
const HEADER_BUTTON =
  "inline-flex items-center gap-1 rounded-lg border border-themed px-3 py-1.5 text-xs font-medium text-themed-muted transition hover:border-[var(--input-border)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:py-1";

/**
 * A phone hit area of at least 44x44 that does not change how the button
 * looks: an invisible ::before, 10px beyond the border above and below
 * (24-27px tall buttons). Its insets count from the padding box, hence 11px
 * for 10 past the 1px border. The row's 12px gap leaves room for Refresh's
 * 6px each side, so it never reaches View portfolio.
 */
const HIT_AREA = "relative max-sm:before:absolute max-sm:before:-inset-y-[11px]";

function refreshesLeft(n: number): string {
  return n <= 0 ? "No refreshes left today" : `${n} ${n === 1 ? "refresh" : "refreshes"} left today`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Refresh: re-sync every video across every account of the student (contract:
 * POST /api/org/members/[id]/refresh). The title says when it last ran and,
 * once the server has said, how many refreshes are left today.
 */
function RefreshButton({ creatorId, onRefreshed }: { creatorId: string; onRefreshed?: () => void }) {
  const toast = useToast();
  const [phase, setPhase] = useState<"idle" | "refreshing" | "matching">("idle");
  const busy = phase !== "idle";
  const [status, setStatus] = useState<CoachRefreshStatus | null>(null);
  // Owner, 2026-11-16: "when I reload it doesnt autoatmically match the vids
  // for some reason instantly, it should do that, I shouldnt have to refresh".
  // The server waits ~8 s for the matching; when it is still running
  // (matched: false), poll its job and read the videos once it settles. One
  // fixed 30 s re-read used to miss any matching that ran longer.
  const unmounted = useRef<AbortController | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    unmounted.current = ctrl;
    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    let active = true;
    void coachRequest<Partial<CoachRefreshStatus>>(coachUrls.refresh(creatorId), "GET", undefined, "").then((r) => {
      if (active && r.ok && typeof r.body.remainingToday === "number") {
        setStatus({ remainingToday: r.body.remainingToday, lastRefreshedAt: r.body.lastRefreshedAt ?? null });
      }
    });
    return () => {
      active = false;
    };
  }, [creatorId]);

  const run = async () => {
    setPhase("refreshing");
    const r = await refreshStudent(creatorId);
    if (r.kind === "ok") {
      setStatus({ remainingToday: r.body.remainingToday, lastRefreshedAt: r.body.refreshedAt });
      const jobId = r.body.matched === false ? r.body.matchJobId : undefined;
      toast.success(
        `Updated ${plural(r.body.synced, "video", "videos")} across ${plural(r.body.accounts, "account", "accounts")}` +
          (r.body.matched === false ? ". Matching the copies now." : ""),
      );
      onRefreshed?.();
      if (jobId) {
        setPhase("matching");
        const signal = unmounted.current?.signal;
        const end = await waitForMatch(creatorId, jobId, signal);
        if (end === "aborted" || signal?.aborted) return;
        onRefreshed?.();
      }
    } else if (r.kind === "limited") {
      // The server's own count: 0 on the daily limit, the real count on the spacing one.
      setStatus((s) => ({ remainingToday: r.remainingToday, lastRefreshedAt: s?.lastRefreshedAt ?? null }));
      const sentence = /[.!?]$/.test(r.error) ? r.error : `${r.error}.`;
      toast.warning(r.retryAfterSec > 0 ? `${sentence} Try again in ${retryAfterLabel(r.retryAfterSec)}.` : sentence);
    } else {
      toast.error("Couldn't refresh. Try again.");
    }
    setPhase("idle");
  };

  const last = status?.lastRefreshedAt ? timeAgo(status.lastRefreshedAt) : "";
  const title = phase === "matching"
    ? "Matching the copies of each video across platforms"
    : busy
    ? "Refreshing every account's videos"
    : [last ? `Last refreshed ${last}` : "Refresh every account's videos", status ? refreshesLeft(status.remainingToday) : ""]
        .filter(Boolean)
        .join(" · ");
  return (
    <button
      type="button"
      onClick={() => void run()}
      disabled={busy}
      aria-busy={busy || undefined}
      title={title}
      className={`${HEADER_BUTTON} ${HIT_AREA} max-sm:before:-inset-x-[7px] disabled:cursor-progress max-sm:px-2`}
      data-testid="refresh-student"
    >
      {busy ? (
        <RippleLoader variant="inline" hideLabel color="current" label={phase === "matching" ? "Matching" : "Refreshing"} size={14} />
      ) : (
        <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden />
      )}
      {/* Icon-only on a phone when idle; the name stays for a screen reader.
          While it runs, "Refreshing…" / "Matching…" shows there too. */}
      <span className={busy ? undefined : "max-sm:sr-only"}>
        {phase === "matching" ? "Matching…" : busy ? "Refreshing…" : "Refresh"}
      </span>
    </button>
  );
}

const SYNC_FAILING = "an account's sync is failing";

/** The warning mark on a deal chip (or the unlinked line) that holds a failing account. */
function SyncAlert({ className = "" }: { className?: string }) {
  return <TriangleAlert className={`h-3.5 w-3.5 shrink-0 text-[var(--color-warning)] ${className}`} aria-hidden />;
}

/**
 * The next daily sync: the next instant at `hourUtc`:00 UTC after `now` (today's
 * if it is still ahead, else tomorrow's), in the viewer's time, "tomorrow" when
 * that is not the viewer's today. Built from the real instant, so DST is right.
 */
export function nextSyncLabel(hourUtc: number, now: Date = new Date()): string {
  const next = new Date(now);
  next.setUTCHours(hourUtc, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  const time = next.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return next.toDateString() === now.toDateString() ? time : `tomorrow ${time}`;
}

/** "Data as of 3h ago · next sync 4:00 AM": the oldest account sync, then the next daily sync. */
function Freshness({ dataAsOf, hourUtc }: { dataAsOf: string | null; hourUtc: number | null }) {
  const next = hourUtc === null ? null : nextSyncLabel(hourUtc);
  if (!dataAsOf && !next) return null;
  return (
    <p
      className="nums inline-flex min-w-0 items-center gap-1.5 text-label text-themed-muted"
      title={dataAsOf ? `The oldest account sync behind these numbers: ${new Date(dataAsOf).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}` : undefined}
      data-testid="identity-freshness"
    >
      <History className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
      {dataAsOf ? (
        <span>
          {`Data as of ${syncAgo(dataAsOf)}`}
          {/* The next-sync half wraps whole, separator first: never a lone "AM". */}
          {next && (
            <>
              {" "}
              <span className="whitespace-nowrap">{`· next sync ${next}`}</span>
            </>
          )}
        </span>
      ) : (
        <span>{`Next sync ${next}`}</span>
      )}
    </p>
  );
}

function HandleChip({ account: a, label: handle }: { account: CreatorIdentityAccount; label: string }) {
  const href = accountProfileHref(a);
  const sync = a.partner ? null : syncNote({ ...a, kind: a.trackingOnly ? "TRACKING" : "LOGIN" }, handle);
  const failing = sync?.failing === true;
  const twice = (a.connections ?? 1) > 1;
  const body = (
    <>
      <PlatformMark platform={a.platform} className="h-3.5 w-3.5" />
      <span className="truncate">{handle}</span>
      {a.needsReauth && <span className="shrink-0">· Reconnect</span>}
      {failing && !a.needsReauth && <span className="shrink-0">· Sync failing</span>}
      {a.trackingOnly && <span className="shrink-0 font-normal text-themed-muted">· Tracking only</span>}
      {a.partner && <span className="shrink-0 font-normal text-themed-muted">· {PARTNER_NOTE}</span>}
      {twice && <span className="shrink-0 font-normal text-themed-muted">· Connected twice</span>}
    </>
  );
  const cls = a.needsReauth || failing ? WARN_CHIP : CHIP;
  const title =
    [
      a.needsReauth ? `${handle} needs reconnecting` : a.trackingOnly ? TRACKING_TITLE : undefined,
      sync?.text,
      twice ? TWIN_TITLE : undefined,
    ]
      .filter(Boolean)
      .join(" · ") || undefined;
  const state = a.needsReauth
    ? ", needs reconnecting"
    : failing
      ? ", sync failing"
      : a.trackingOnly
        ? ", tracking only"
        : a.partner
          ? ", boosted, no longer synced"
          : "";
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      aria-label={`Open ${handle} on ${platformDisplayName(a.platform)}${state}`}
      className={`${cls} transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
    >
      {body}
    </a>
  ) : (
    <span className={cls} title={title}>
      {body}
    </span>
  );
}

function Fact({
  icon: Icon,
  tone,
  title,
  className = "",
  children,
}: {
  icon: LucideIcon;
  tone?: "warning";
  title?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <li
      title={title}
      className={`inline-flex min-w-0 items-center gap-1.5 ${
        tone === "warning" ? "font-medium text-[var(--color-warning)]" : ""
      } ${className}`}
    >
      <Icon
        className={`h-3.5 w-3.5 shrink-0 ${tone === "warning" ? "" : "text-themed-dim"}`}
        aria-hidden
      />
      {children}
    </li>
  );
}

/**
 * Milestone and bottleneck. On a phone they grow from a 7rem basis, so they
 * share a row (truncated, full text on hover) instead of taking one line each.
 */
const LONG_FACT = "max-w-full max-sm:flex-1 max-sm:basis-[7rem] sm:max-w-[18rem]";

/** Line 3: where the creator is right now. Every fact hides when it has no value. */
function NowFacts({ now, orgKind }: { now: CreatorNowFacts; orgKind: "community" | "brand" }) {
  const checkIn = computeProgressLogFreshness(now.lastCheckIn, viewerCalendarToday());
  const milestone = now.tracker.milestone?.trim();
  const bottleneck = now.tracker.notes?.trim();
  const videos = now.videosLast7d;

  return (
    <ul
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-label text-themed-muted"
      aria-label="Where they are now"
      data-testid="identity-now"
    >
      {now.roadmap && now.roadmap.total > 0 && (
        <Fact icon={MapIcon}>
          <span className="nums">{roadmapLabel(now.roadmap)}</span>
          {now.roadmap.overdue > 0 && (
            <span className="nums font-medium text-[var(--color-warning)]">
              · {now.roadmap.overdue} overdue
            </span>
          )}
        </Fact>
      )}
      {checkIn.kind !== "never" && (
        <Fact
          icon={NotebookPen}
          tone={checkIn.kind === "stale" ? "warning" : undefined}
          title={now.lastCheckIn ? `Last check-in ${fullCalendarDate(now.lastCheckIn)}` : undefined}
        >
          <span className="nums">
            {checkIn.kind === "today" ? "Checked in today" : `Checked in ${checkIn.daysAgo}d ago`}
          </span>
        </Fact>
      )}
      <Fact icon={Film}>
        <span className="nums">
          {videos} {videos === 1 ? "video" : "videos"} in 7d
        </span>
      </Fact>
      {milestone && (
        <Fact icon={Flag} title={milestone} className={LONG_FACT}>
          <span className="truncate">Next: {milestone}</span>
        </Fact>
      )}
      {bottleneck && (
        <Fact icon={OctagonAlert} title={bottleneck} className={LONG_FACT}>
          <span className="truncate">Bottleneck: {bottleneck}</span>
        </Fact>
      )}
      {now.openAlerts.map((alert) => (
        <li key={alert.id} className="min-w-0 max-w-full max-sm:flex-1 max-sm:basis-[7rem] sm:max-w-[20rem]">
          <Link
            href={`/${orgKind}/alerts`}
            title={alert.title}
            className="inline-flex max-w-full items-center gap-1.5 font-medium text-[var(--color-warning)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="truncate">{alert.title}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * The roster's status picker, wired the way the roster page wires it: the
 * org's definitions from /api/org/member-statuses, an optimistic PATCH to
 * /api/org/members/[id]/status, rolled back with a toast on failure. Nothing
 * when the org has no statuses and none is set (the roster owns that setup).
 */
function StatusControl({
  orgKind,
  creatorId,
  initial,
  readOnly,
  displayName,
}: {
  orgKind: "community" | "brand";
  creatorId: string;
  initial: MemberStatusOption | null;
  readOnly: boolean;
  displayName: string;
}) {
  const toast = useToast();
  const [status, setStatus] = useState<MemberStatusOption | null>(initial);
  const [options, setOptions] = useState<MemberStatusOption[]>([]);
  const [saving, setSaving] = useState(false);

  // A silent hero refetch (brand matchVersion) can hand in a different status:
  // adopt it during render (React's "adjust state on a prop change").
  const initialId = initial?.id ?? null;
  const [seenId, setSeenId] = useState(initialId);
  if (initialId !== seenId) {
    setSeenId(initialId);
    setStatus(initial);
  }

  useEffect(() => {
    if (readOnly) return;
    let active = true;
    fetch(`/api/org/member-statuses?orgKind=${orgKind}`)
      .then((r) => (r.ok ? r.json() : { statuses: [] }))
      .then((d: { statuses?: MemberStatusOption[] }) => {
        if (active) setOptions(d.statuses ?? []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [orgKind, readOnly]);

  const change = useCallback(
    async (statusId: string | null) => {
      const prev = status;
      setStatus(statusId ? (options.find((o) => o.id === statusId) ?? null) : null);
      setSaving(true);
      try {
        const res = await fetch(
          `/api/org/members/${encodeURIComponent(creatorId)}/status?orgKind=${orgKind}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ statusId }),
          },
        );
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error ?? "Could not update status");
        }
      } catch (err: unknown) {
        setStatus(prev);
        toast.error(err instanceof Error ? err.message : "Could not update status");
      } finally {
        setSaving(false);
      }
    },
    [status, options, creatorId, orgKind, toast],
  );

  if (!readOnly && options.length === 0 && !status) return null;
  return (
    <MemberStatusPicker
      status={status}
      options={options}
      onChange={(id) => void change(id)}
      readOnly={readOnly || options.length === 0}
      disabled={saving}
      ariaLabel={`Set status for ${displayName}`}
    />
  );
}

/** Either twin's hero GET failed: say so and offer the one recovery. */
export function CreatorLoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="surface-card flex flex-wrap items-center gap-3 px-5 py-4">
      <p className="text-body-sm text-themed-muted">Couldn&apos;t load this creator.</p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-md surface-secondary px-3 py-1.5 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
      >
        Retry
      </button>
    </div>
  );
}
