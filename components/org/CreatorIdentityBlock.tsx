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
 * twin (which passes none of `dealTerms`, `archivedDeals`, `studentAccounts`):
 *  - every deal in `dealTerms` (the student's coach-editable deals, with or
 *    without an account) is a chip button that opens CreatorDealEditor;
 *    every other deal chip stays a plain span;
 *  - "UGC deal" (+) opens AddDealPanel: join one of the open deals the student
 *    can join, or create one, accounts included; the new deal's chip is then
 *    selected (owner, 2026-11-04: "match the same type of flow as when you
 *    create a normal UGC campaign ... on the creator side");
 *  - "Archived (n)" opens the restore list;
 *  - "Accounts" opens CreatorAccountsPanel (add by username, assign, remove).
 * A tracking-only account's chip says so: it reads posts and views, it never
 * posts. View-as shows every chip and no control.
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
  Map as MapIcon,
  NotebookPen,
  OctagonAlert,
  Pencil,
  Plus,
  TriangleAlert,
  UserRoundCog,
  type LucideIcon,
} from "lucide-react";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { ViewProfileButton } from "@/components/marketplace/ViewProfileButton";
import {
  MemberStatusPicker,
  type MemberStatusOption,
} from "@/components/org/MemberStatusPicker";
import { PlatformMark } from "@/components/org/CreatorPostSlideout";
import { formatHandle, getPlatformProfileUrl, platformDisplayName } from "@/lib/platform-display";
import { formatCompactCount } from "@/lib/format-views";
import { computeProgressLogFreshness } from "@/lib/org/progress-log";
import { useToast } from "@/lib/toast-context";
import { CreatorDealEditor } from "@/components/org/CreatorDealEditor";
import { ArchivedDealsSheet } from "@/components/org/CoachDealSheets";
import { AddDealPanel } from "@/components/org/AddDealPanel";
import { CreatorAccountsPanel, TRACKING_TITLE } from "@/components/org/CreatorAccountsPanel";
import type { ArchivedDeal, CoachDeal, StudentAccount } from "@/components/org/coach-api";
import type { CreatorNowFacts } from "@/lib/org/creator-now";
import type { TrackerLight } from "@/lib/org/tracker";

export interface CreatorIdentityAccount {
  platform: string;
  username: string;
  /** Server-resolved profile URL (YouTube channel id / TikTok permalink). */
  profileUrl?: string | null;
  needsReauth?: boolean;
  /** Added by username: Ripple reads it, it never posts. */
  trackingOnly?: boolean;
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
  /** Community only: the student's archived deals, for Restore. */
  archivedDeals?: readonly ArchivedDeal[];
  /** Community only: the student's live accounts, login and tracking-only. */
  studentAccounts?: readonly StudentAccount[];
  /** A deal was added, saved, archived or restored: refetch whatever shows its terms. */
  onDealsChanged?: () => void;
  /** The payload is stale (a 409, an account change): refetch it. */
  onStale?: () => void;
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
/** A coach action in the chip row: a dashed chip, the same height as its neighbours. */
const ACTION_CHIP =
  "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-[var(--input-border)] px-2 py-px text-xs font-medium text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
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
  archivedDeals = EMPTY,
  studentAccounts = EMPTY,
  onDealsChanged,
  onStale,
}: CreatorIdentityBlockProps) {
  const toast = useToast();
  const community = orgKind === "community";
  const coach = community && !readOnly;
  const editable = new Map(coach ? dealTerms.map((d) => [d.id, d] as const) : []);

  // Every deal chip: the lens's deals, then any coach-editable deal that has
  // no account yet (no Videos filter lists it, so `deals` misses it).
  // A deal the coach just added stays selected. One the payload does not list
  // yet (a brand-sponsored join with no account) still gets its chip.
  const [selectedDeal, setSelectedDeal] = useState<{ id: string; name: string } | null>(null);
  const listed = new Set(deals.map((d) => d.id));
  const extra = community ? dealTerms.filter((d) => !listed.has(d.id)).map((d) => ({ id: d.id, name: d.name })) : [];
  const dealChips = [...deals, ...extra];
  if (coach && selectedDeal && !dealChips.some((d) => d.id === selectedDeal.id)) dealChips.push(selectedDeal);

  // Every handle chip. A tracking-only account is marked, and added when the
  // creator's account list does not carry it.
  const studentRows = community ? studentAccounts : EMPTY;
  const trackingKeys = new Set(
    studentRows.filter((a) => a.kind === "TRACKING").map((a) => accountKey(a.platform, a.username)),
  );
  const accountKeys = new Set(accounts.map((a) => accountKey(a.platform, a.username)));
  const handleChips: CreatorIdentityAccount[] = [
    ...accounts.map((a) =>
      trackingKeys.has(accountKey(a.platform, a.username)) ? { ...a, trackingOnly: true } : a,
    ),
    ...studentRows
      .filter((a) => a.kind === "TRACKING" && !accountKeys.has(accountKey(a.platform, a.username)))
      .map((a) => ({ platform: a.platform, username: a.username, trackingOnly: true })),
  ];

  // The editor stays mounted after it closes so the slideout plays its exit;
  // `key` remounts it fresh on every open.
  const [editor, setEditor] = useState<{ deal: CoachDeal; open: boolean; key: number } | null>(null);
  const openEditor = (deal: CoachDeal) => setEditor((e) => ({ deal, open: true, key: (e?.key ?? 0) + 1 }));
  const closeEditor = useCallback(() => setEditor((e) => (e ? { ...e, open: false } : e)), []);
  // The payload's copy once it has one (a newer version after a reload).
  const editorDeal = editor ? (dealTerms.find((d) => d.id === editor.deal.id) ?? editor.deal) : null;

  const [sheet, setSheet] = useState<{ kind: "archived"; anchor: HTMLElement } | null>(null);
  const closeSheet = useCallback(() => setSheet(null), []);
  // Same mount rule as the editor: stays mounted to play its exit, `key` remounts it fresh.
  const [adder, setAdder] = useState<{ open: boolean; key: number } | null>(null);
  const closeAdder = useCallback(() => setAdder((a) => (a ? { ...a, open: false } : a)), []);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const closeAccounts = useCallback(() => setAccountsOpen(false), []);

  const chipRow = useRef<HTMLUListElement>(null);
  const firstEditableId = dealChips.find((d) => editable.has(d.id))?.id ?? null;
  // On a phone line 2 is a sideways scroller and the deal chips sit after the
  // handles, so the first editable chip (and its pencil) started off-screen.
  // Scroll just far enough to show it whole, clear of the edge fade; the
  // wrapping row never overflows. The just-added deal's chip, once selected,
  // is revealed the same way.
  const revealChip = (id: string | null) => {
    const row = chipRow.current;
    if (!row || !id || row.scrollWidth <= row.clientWidth) return;
    const chip = row.querySelector<HTMLElement>(`[data-deal-id="${CSS.escape(id)}"]`);
    if (!chip) return;
    const pad = parseFloat(getComputedStyle(row).paddingRight) || 0;
    const overshoot = chip.getBoundingClientRect().right - (row.getBoundingClientRect().right - pad);
    if (overshoot > 0) row.scrollLeft += overshoot;
  };
  useEffect(() => revealChip(firstEditableId), [firstEditableId]);
  useEffect(() => revealChip(selectedDeal?.id ?? null), [selectedDeal]);
  const displayName = name?.trim() || (username ? formatHandle(username) : "Unknown creator");
  const firstName = name?.trim().split(/\s+/)[0] || (username ? formatHandle(username) : "them");
  const dealNames = new Map([...archivedDeals, ...dealChips].map((d) => [d.id, d.name] as const));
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
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <p className="inline-flex items-center gap-1.5 text-body-sm text-themed-muted">
            <Eye className="h-3.5 w-3.5 text-themed-dim" aria-hidden />
            <span className="nums font-semibold text-themed">{formatCompactCount(totalViews)}</span>
            <span>views</span>
          </p>
          <ViewProfileButton
            href={publicProfileUrl}
            className="border-themed text-themed-muted hover:border-[var(--input-border)] hover:text-themed max-sm:py-1"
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
          ref={chipRow}
          // On a phone the row scrolls sideways with no scrollbar; both edges
          // fade over the gutter, so a cut chip reads as "more this way".
          className="flex min-w-0 flex-wrap items-center gap-1.5 max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:[scrollbar-width:none] max-sm:[&::-webkit-scrollbar]:hidden max-sm:[mask-image:linear-gradient(to_right,transparent,#000_1rem,#000_calc(100%_-_1rem),transparent)]"
          aria-label="Accounts and UGC deals"
          data-testid="identity-chips"
        >
          {handleChips.map((a) => (
            <li key={`${a.platform}:${a.username}`} className={CHIP_ITEM}>
              <HandleChip account={a} />
            </li>
          ))}
          {coach && (
            <li className={CHIP_ITEM}>
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={accountsOpen}
                onClick={() => setAccountsOpen(true)}
                className={ACTION_CHIP}
                data-testid="manage-accounts"
              >
                <UserRoundCog className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span>Manage accounts</span>
              </button>
            </li>
          )}
          {dealChips.map((d) => {
            const deal = editable.get(d.id);
            const selected = coach && selectedDeal?.id === d.id;
            // Inset: the phone row scrolls, and its overflow would clip an outer ring.
            const ring = selected ? " ring-2 ring-inset ring-[color-mix(in_srgb,var(--color-primary)_55%,transparent)]" : "";
            return (
              <li key={d.id} className={CHIP_ITEM}>
                {deal ? (
                  <button
                    type="button"
                    title={d.name}
                    aria-label={`Edit ${d.name}`}
                    aria-haspopup="dialog"
                    aria-expanded={editor?.open === true && editor.deal.id === d.id}
                    onClick={() => openEditor(deal)}
                    className={`${CHIP}${ring} transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
                    data-testid="deal-chip-edit"
                    data-deal-id={d.id}
                    data-selected={selected || undefined}
                  >
                    <Handshake className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
                    <span className="truncate">{d.name}</span>
                    <Pencil className="h-3 w-3 shrink-0 text-themed-dim" aria-hidden />
                  </button>
                ) : (
                  <span
                    className={`${CHIP}${ring}`}
                    title={d.name}
                    data-deal-id={d.id}
                    data-selected={selected || undefined}
                  >
                    <Handshake className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
                    <span className="truncate">{d.name}</span>
                  </span>
                )}
              </li>
            );
          })}
          {coach && (
            <li className={CHIP_ITEM}>
              <button
                type="button"
                aria-label="Add UGC deal"
                aria-haspopup="dialog"
                aria-expanded={adder?.open === true}
                onClick={() => setAdder((a) => ({ open: true, key: (a?.key ?? 0) + 1 }))}
                className={ACTION_CHIP}
                data-testid="add-deal"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span>UGC deal</span>
              </button>
            </li>
          )}
          {coach && archivedDeals.length > 0 && (
            <li className={CHIP_ITEM}>
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={sheet?.kind === "archived"}
                onClick={(e) => setSheet({ kind: "archived", anchor: e.currentTarget })}
                className="nums inline-flex items-center whitespace-nowrap rounded-control px-1 py-0.5 text-xs text-themed-muted underline-offset-2 transition-colors duration-state ease-state hover:text-themed hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-testid="archived-deals"
              >
                {`Archived (${archivedDeals.length})`}
              </button>
            </li>
          )}
          {brands.map((b) => (
            <li key={b} className={CHIP_ITEM}>
              <span className={CHIP} title={b}>
                <Building2 className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
                <span className="truncate">{b}</span>
              </span>
            </li>
          ))}
        </ul>

        {now && <NowFacts now={now} orgKind={orgKind} />}
      </div>

      {coach && editor && editorDeal && (
        <CreatorDealEditor
          key={`editor-${editor.key}`}
          creatorId={creatorId}
          deal={editorDeal}
          open={editor.open}
          onClose={closeEditor}
          onSaved={() => onDealsChanged?.()}
          onArchived={() => {
            closeEditor();
            onDealsChanged?.();
          }}
          onReload={() => onStale?.()}
        />
      )}

      {coach && adder && (
        <AddDealPanel
          key={`adder-${adder.key}`}
          creatorId={creatorId}
          firstName={firstName}
          open={adder.open}
          onClose={closeAdder}
          accounts={studentAccounts}
          movableDealIds={new Set([...dealTerms, ...archivedDeals].map((d) => d.id))}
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
            // A brand-sponsored join has no editor: the coach can't edit a brand's deal.
            if (added.deal) openEditor(added.deal);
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

      {coach && (
        <CreatorAccountsPanel
          creatorId={creatorId}
          open={accountsOpen}
          onClose={closeAccounts}
          accounts={studentAccounts}
          editableDeals={dealTerms}
          dealNames={dealNames}
          archivedDeals={archivedDeals}
          onChanged={() => onStale?.()}
        />
      )}
    </section>
  );
}

function HandleChip({ account: a }: { account: CreatorIdentityAccount }) {
  const href = a.profileUrl ?? getPlatformProfileUrl(a.platform, a.username);
  const handle = formatHandle(a.username);
  const body = (
    <>
      <PlatformMark platform={a.platform} className="h-3.5 w-3.5" />
      <span className="truncate">{handle}</span>
      {a.needsReauth && <span className="shrink-0">· Reconnect</span>}
      {a.trackingOnly && <span className="shrink-0 font-normal text-themed-muted">· Tracking only</span>}
    </>
  );
  const cls = a.needsReauth ? WARN_CHIP : CHIP;
  const title = a.needsReauth ? `${handle} needs reconnecting` : a.trackingOnly ? TRACKING_TITLE : undefined;
  const state = a.needsReauth ? ", needs reconnecting" : a.trackingOnly ? ", tracking only" : "";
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
