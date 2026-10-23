"use client";

/**
 * OrgCreatorsRoster — the ONE creator roster rendered by BOTH /brand/creators
 * and /community/creators.
 *
 * WHAT IT REPLACES. /brand/creators rendered a sortable <table>
 * (components/brand/BrandCreatorsLeaderboard) and /community/creators rendered
 * a card grid inlined in its page. Same feature, two presentations, with
 * behavioural differences that had nothing to do with money. The split was
 * never sanctioned — it survived because the two roster APIs returned different
 * payloads, so neither container could render the other's data. The payloads
 * were converged first (lib/org/roster-row.ts); this is the container half.
 *
 * WHY THE CARD, NOT THE TABLE. Convergence may not cost either side an
 * affordance. The community roster carries the creator-written About, a
 * per-account @handle chip list and active-deal chips — content a 1080px-wide
 * metrics table cannot host without becoming a horizontal-scroll wall. Money,
 * conversely, is two more numbers, which a card hosts fine. So the card grid is
 * the container that can hold BOTH sides' content, and everything the brand
 * table did is carried over:
 *   - the rank badge over the shared canonical ordering;
 *   - the real <Link> on the name (cmd-click / keyboard / new tab), plus the
 *     whole-card click target, with modifier-clicks and press-drag-release
 *     (text selection) deliberately NOT treated as navigation;
 *   - the identity subline (@handle, else the email the brand lens carries);
 *   - videos / views / avg-views-per-video;
 *   - Total Paid and CPM behind {@link OrgCreatorsRosterProps.showEarnings};
 *   - the "View portfolio" marketplace action, View as, and Remove;
 *   - sorting on every dimension the table's headers offered, through the
 *     shared sort contract (lib/org/creator-sort.ts) — the money dimensions
 *     included, and only when `showEarnings` is on.
 *
 * MONEY IS THE ONLY LENS DIFFERENCE (CR-8). The community page simply does not
 * pass `showEarnings`, so no money affordance — column, sort option or value —
 * renders for it. There is no `orgKind === "brand"` branch anywhere in this
 * file except the API-less ones: the detail-page href and the org noun.
 *
 * Client-safe: React / lucide / framer-motion plus pure formatters and the
 * shared org components. No server barrel.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  BarChart3,
  ChevronDown,
  DollarSign,
  Eye,
  Link2,
  TrendingUp,
  Trash2,
  Video,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ViewProfileButton } from "@/components/marketplace/ViewProfileButton";
import { fmtCompact, fmtMoney } from "@/components/leaderboard/format";
import { cpm as computeCpm, fmtCpm } from "@/lib/brand/cpm";
import {
  avgViewsPerVideo,
  rankByCanonicalOrder,
  BRAND_ONLY_MONEY_SORT_KEYS,
  CREATOR_MONEY_SORT_OPTION_LABEL,
  CREATOR_SORT_OPTION_LABEL,
  CREATOR_SORT_PRIMARY_DIR,
  SHARED_CREATOR_SORT_KEYS,
  type CreatorMoneySortKey,
  type CreatorSortKey,
} from "@/lib/org/creator-sort";
import { CreatorRankBadge } from "@/components/org/CreatorRankBadge";
import { ProgressLogFreshnessChip } from "@/components/org/ProgressLogFreshnessChip";
import type { OrgRosterCreator } from "@/lib/org/roster-row";
import type { TrackerPhasePayload } from "@/lib/org/tracker";
import { formatHandle } from "@/lib/platform-display";
import { UserAvatar } from "@/components/ui/UserAvatar";

/**
 * Tag chip — 1px hairline border, 2px radius, transparent fill (V2.1 § Status).
 * NOT uppercased: these carry handles and campaign names, which are DATA, and
 * a handle is case-bearing.
 */
const CHIP =
  "inline-flex items-center gap-1 rounded-sm border border-current px-1.5 py-0.5 font-mono text-mono-data text-themed-muted";

/** Which org's roster this is — drives ONLY the detail href and the noun. */
export type OrgRosterKind = "brand" | "community";

type SortDir = "asc" | "desc";
type RosterSortKey = CreatorSortKey | CreatorMoneySortKey;

/** A roster row with its place in the canonical program ordering. */
type RankedCreator = OrgRosterCreator & { rank: number };

export interface OrgCreatorsRosterProps {
  orgKind: OrgRosterKind;
  creators: OrgRosterCreator[];
  /**
   * MONEY (CR-8) — Total Paid + CPM, on the card and in the sort control. The
   * BRAND page passes true; the community page never passes it at all, which
   * is the single sanctioned difference between the two rosters.
   */
  showEarnings?: boolean;
  /** Creator currently mid-impersonation (its button shows a spinner). */
  viewingAs: string | null;
  /** Delegate the impersonation start to the page (the POST + security stay
   *  in the page, exactly as they did for both retired containers). */
  onViewAs: (creatorId: string) => void;
  /** Whether the destructive per-row Remove renders at all. Pass false while
   *  impersonating / read-only so it is HIDDEN, not merely disabled. */
  canRemove?: boolean;
  /** Open the page's remove-confirm dialog. No-op when `canRemove` is false. */
  onRemove?: (creatorId: string) => void;
  /** Creator whose removal is in flight (its Remove shows a spinner). */
  removingId?: string | null;
  /**
   * The org's own TrackerPhase rows (GET /api/org/tracker-phases), exactly as
   * the tracker table already loads them. Empty (or omitted) renders NO phase
   * affordance at all — a roster for an org that has configured no phases must
   * not grow a "set up phases" prompt on every card.
   */
  phaseOptions?: TrackerPhasePayload[];
  /**
   * Whether THIS viewer may change a member's phase. The phase is set by the
   * STAFF of the org, so a read-only (view-as / impersonated) session gets the
   * static label instead of the picker.
   *
   * This is presentation only. The real gate is server-side: the PATCH lands
   * on /api/org/members/[creatorId]/tracker, which resolves the acting org
   * through `requireOrgSession` (lib/brand-auth.ts) — the org account itself,
   * or an OWNER/MANAGER BrandTeamMember row on that org, DB-read every
   * request. A creator viewing their own card resolves no org session and is
   * 403'd there regardless of what this prop says.
   */
  canEditPhase?: boolean;
}

/** Show at most this many UGC deal chips before collapsing to "+N more". */
const MAX_VISIBLE_DEALS = 3;

/**
 * Per-creator CPM = totalPaid ÷ payableViews × 1000. `null` when the creator
 * has no payable views (rendered "-"); a $0-paid creator WITH views is a real
 * $0.00. `payableViews` is the views on THIS brand's own campaigns — the same
 * lens as Total Paid and the brand dashboard's hero CPM tile ({@link
 * computeCpm}). `totalViews` (display lens) also counts reach the brand never
 * paid for; it is only the fallback for a payload without the money field.
 */
function creatorCpm(c: OrgRosterCreator): number | null {
  return computeCpm(c.totalPaid ?? 0, c.payableViews ?? c.totalViews);
}

/** The identity subline: the connected handle, else whatever the lens gives. */
function identitySubline(c: OrgRosterCreator): string | null {
  if (c.username) return `${formatHandle(c.username)}`;
  return c.email ?? null;
}

export function OrgCreatorsRoster({
  orgKind,
  creators,
  showEarnings = false,
  viewingAs,
  onViewAs,
  canRemove = false,
  onRemove,
  removingId = null,
  phaseOptions = [],
  canEditPhase = false,
}: OrgCreatorsRosterProps) {
  const router = useRouter();
  /**
   * Optimistic phase overrides, keyed by creator id — the roster owns the
   * mutation rather than each page re-implementing it, because BOTH pages
   * would otherwise carry the identical optimistic-PATCH-rollback handler
   * (they already do for member status). Reconciled from the route's own
   * authoritative `tracker` payload on success, dropped back to the prop value
   * on failure.
   */
  const [phaseOverride, setPhaseOverride] = useState<
    Record<string, TrackerPhasePayload | null>
  >({});
  const [phaseSaving, setPhaseSaving] = useState<string | null>(null);

  const setPhase = useCallback(
    async (creatorId: string, phaseId: string | null) => {
      const next = phaseId
        ? (phaseOptions.find((p) => p.id === phaseId) ?? null)
        : null;
      setPhaseOverride((cur) => ({ ...cur, [creatorId]: next }));
      setPhaseSaving(creatorId);
      try {
        const res = await fetch(
          `/api/org/members/${creatorId}/tracker?orgKind=${orgKind}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phaseId }),
          },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          tracker?: { phase: TrackerPhasePayload | null };
        };
        setPhaseOverride((cur) => ({
          ...cur,
          [creatorId]: data.tracker?.phase ?? null,
        }));
      } catch {
        // Roll back to whatever the roster payload says — including a 403 from
        // the server-side staff check, which must never look like it applied.
        setPhaseOverride((cur) => {
          const { [creatorId]: _dropped, ...rest } = cur;
          return rest;
        });
      } finally {
        setPhaseSaving((cur) => (cur === creatorId ? null : cur));
      }
    },
    [orgKind, phaseOptions],
  );
  // Both fields in ONE state object so a single atomic updater derives the next
  // sort from the latest committed one — robust to React batching and to
  // StrictMode double-invoking updaters.
  const [sort, setSort] = useState<{ key: RosterSortKey; direction: SortDir }>({
    key: "views",
    direction: "desc",
  });

  const detailHref = useCallback(
    (creatorId: string) => `/${orgKind}/creators/${creatorId}`,
    [orgKind],
  );

  /**
   * Every row's place in the org's CANONICAL program ordering — derived from
   * the WHOLE roster, never from the current sort, so a creator's standing is
   * stable whichever dimension the leader is looking at. Same helper, same
   * rule, same badge on both surfaces (lib/org/creator-sort.ts).
   */
  const ranked = useMemo<RankedCreator[]>(
    () => rankByCanonicalOrder(creators),
    [creators],
  );

  const sorted = useMemo(() => {
    const rows = [...ranked];
    const dir = sort.direction === "asc" ? 1 : -1;
    const metric = (c: RankedCreator): number => {
      switch (sort.key) {
        case "views":
          return c.totalViews;
        case "videos":
          return c.videoCount;
        case "avgViews":
          return avgViewsPerVideo(c);
        case "accounts":
          return c.connectedAccountCount;
        case "paid":
          return c.totalPaid ?? 0;
        default:
          return c.rank;
      }
    };
    rows.sort((a, b) => {
      if (sort.key === "name") {
        // Identity, not a metric: locale compare on what the card SHOWS, with
        // an unnamed creator falling back to their subline.
        const an = a.name ?? identitySubline(a) ?? "";
        const bn = b.name ?? identitySubline(b) ?? "";
        const diff = an.localeCompare(bn);
        if (diff !== 0) return diff * dir;
        return a.rank - b.rank;
      }
      if (sort.key === "cpm") {
        // CPM is null for a creator with no views: no comparable cost, so such
        // rows ALWAYS sink to the bottom in BOTH directions rather than
        // masquerading as a $0 or an infinite cost.
        const av = creatorCpm(a);
        const bv = creatorCpm(b);
        if (av === null && bv === null) return a.rank - b.rank;
        if (av === null) return 1;
        if (bv === null) return -1;
        const diff = av - bv;
        if (diff !== 0) return diff * dir;
        return a.rank - b.rank;
      }
      const diff = metric(a) - metric(b);
      if (diff !== 0) return diff * dir;
      // Ties fall back to the canonical rank, so the grid never flickers and
      // the DEFAULT ("Most views") is exactly the canonical ordering the rank
      // badges show — which is what the retired brand table defaulted to.
      return a.rank - b.rank;
    });
    return rows;
  }, [ranked, sort]);

  /**
   * The sort options, built from the SHARED contract — both directions per
   * dimension, primary direction first — plus the MONEY dimensions when, and
   * only when, this lens shows earnings.
   */
  const sortOptions = useMemo(() => {
    const shared = SHARED_CREATOR_SORT_KEYS.flatMap((key) =>
      (CREATOR_SORT_PRIMARY_DIR[key] === "asc"
        ? (["asc", "desc"] as const)
        : (["desc", "asc"] as const)
      ).map((dir) => ({
        value: `${key}:${dir}`,
        label: CREATOR_SORT_OPTION_LABEL[key][dir],
      })),
    );
    if (!showEarnings) return shared;
    const money = BRAND_ONLY_MONEY_SORT_KEYS.flatMap((key) =>
      (["desc", "asc"] as const).map((dir) => ({
        value: `${key}:${dir}`,
        label: CREATOR_MONEY_SORT_OPTION_LABEL[key][dir],
      })),
    );
    return [...shared, ...money];
  }, [showEarnings]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: "easeOut" }}
      className="space-y-4"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-2xl text-body-sm text-themed-muted">
          Every creator in your {orgKind === "brand" ? "program" : "community"},
          ranked by total views. Open a member&apos;s dashboard in a read-only
          session with <span className="font-medium text-themed">View as</span>.
          You can browse but not change anything; exit anytime from the banner.
        </p>
        <div className="flex min-w-0 items-center gap-2">
          {/* Field labels are micro-caps mono in `muted` (spec § Inputs). */}
          <label
            htmlFor="creator-sort"
            className="font-mono text-micro uppercase text-themed-muted"
          >
            Sort by
          </label>
          {/* ONE chevron. This carried a decorative ArrowUpDown inside its
              left padding AND the browser's own dropdown arrow on the right —
              two glyphs for one control, with `pr-3` leaving the selected
              label crowding the native arrow. The native arrow is also drawn
              by the UA, so it did not follow the theme: on Night it sat dark
              on a dark input. `appearance-none` plus our own token-coloured
              chevron makes it read the same in both themes. Same recipe as the
              role select in components/org/OrgTeamCard. */}
          <div className="relative inline-flex items-center">
            <select
              id="creator-sort"
              value={`${sort.key}:${sort.direction}`}
              onChange={(e) => {
                const [key, direction] = e.target.value.split(":") as [
                  RosterSortKey,
                  SortDir,
                ];
                setSort({ key, direction });
              }}
              className="glass-input h-9 max-w-full cursor-pointer appearance-none py-0 pl-3 pr-8 text-body-sm text-themed"
            >
              {sortOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-themed-muted" />
          </div>
        </div>
      </div>

      {/* INTRINSIC grid, not a breakpoint ladder. The card has a real minimum
          useful width (~18rem: rank badge + 44px avatar + a readable name, and
          the metrics line stops wrapping to three rows below it), so the
          column count is derived from the SPACE AVAILABLE rather than from
          hand-picked viewport widths — which is what "adjust the amount of
          cards that can fit in a row based on the sizing" asks for, and which
          the old `sm:grid-cols-2 lg:grid-cols-3` could not do: it capped at
          3-up forever, so an ultrawide leader got three very wide cards and a
          1024px leader got three cramped ones.

          auto-FILL, not auto-fit: auto-fit collapses the empty tracks, so an
          org with two members would stretch two cards across the whole
          viewport (~900px each on a 1920). auto-fill holds the track, so cards
          keep an honest width whatever the roster size.

          `min(100%,18rem)` is the floor, so the track can never be wider than
          the container — at 320px the grid degrades to one column instead of
          overflowing. Static class literal: an interpolated template would be
          purged (tailwind.config content globs). */}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-4">
        {sorted.map((c) => (
          <CreatorCard
            key={c.id}
            creator={c}
            href={detailHref(c.id)}
            showEarnings={showEarnings}
            viewingAs={viewingAs}
            onViewAs={onViewAs}
            canRemove={canRemove}
            onRemove={onRemove}
            removingId={removingId}
            onNavigate={() => router.push(detailHref(c.id))}
            phaseOptions={phaseOptions}
            canEditPhase={canEditPhase}
            phase={
              c.id in phaseOverride
                ? phaseOverride[c.id]
                : (c.tracker?.phase ?? null)
            }
            phaseSaving={phaseSaving === c.id}
            onSetPhase={setPhase}
          />
        ))}
      </div>
    </motion.div>
  );
}

interface CreatorCardProps {
  creator: RankedCreator;
  href: string;
  showEarnings: boolean;
  viewingAs: string | null;
  onViewAs: (creatorId: string) => void;
  canRemove: boolean;
  onRemove?: (creatorId: string) => void;
  removingId: string | null;
  onNavigate: () => void;
  phaseOptions: TrackerPhasePayload[];
  canEditPhase: boolean;
  /** The member's current phase, optimistic override applied. */
  phase: TrackerPhasePayload | null;
  phaseSaving: boolean;
  onSetPhase: (creatorId: string, phaseId: string | null) => void;
}

function CreatorCard({
  creator: c,
  href,
  showEarnings,
  viewingAs,
  onViewAs,
  canRemove,
  onRemove,
  removingId,
  onNavigate,
  phaseOptions,
  canEditPhase,
  phase,
  phaseSaving,
  onSetPhase,
}: CreatorCardProps) {
  const busy = viewingAs !== null || removingId !== null;
  const visibleDeals = c.deals.slice(0, MAX_VISIBLE_DEALS);
  const extraDeals = c.deals.length - visibleDeals.length;
  const label = c.name ?? identitySubline(c) ?? "member";
  const subline = identitySubline(c);
  /**
   * The phase affordance, or null when this card has none to show. Three
   * cases, in order:
   *   - the org has configured phases AND this viewer is staff -> the picker;
   *   - otherwise a phase that is already set -> a static chip (a member, or a
   *     read-only view-as session, still SEES the phase they are in);
   *   - nothing set and no picker -> null, and the row collapses.
   * An org with no phases configured never renders a "set up phases" prompt
   * here: that belongs on the tracker table, not on 14 roster cards.
   */
  const phaseControl =
    canEditPhase && phaseOptions.length > 0 ? (
      <select
        aria-label={`Set phase for ${label}`}
        value={phase?.id ?? ""}
        disabled={phaseSaving}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => onSetPhase(c.id, e.target.value === "" ? null : e.target.value)}
        // The house inline-picker surface (glass-input — the same class
        // CreatorTracker's phase select and MemberStatusPicker use, so focus
        // and both themes come from the shared input tokens), but with the
        // CHIP geometry of the deals beside it: pill radius and py-0.5, not
        // the taller rounded-lg py-1 a table cell can afford. Density must not
        // loosen — this row replaced a row, it must not be heavier than one.
        className="glass-input max-w-full rounded-full px-2 py-0.5 text-xs font-medium disabled:opacity-60"
      >
        <option value="">No phase</option>
        {phaseOptions.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>
    ) : phase ? (
      <span className="surface-secondary inline-flex max-w-full items-center truncate rounded-full px-2 py-0.5 text-xs font-medium text-themed">
        {phase.label}
      </span>
    ) : null;
  // Where the latest mousedown landed — lets the card-click handler tell a
  // plain click from the click that ENDS a text-selection drag. (Reading
  // document.getSelection() in onClick alone is not enough: the browser clears
  // the previous selection on mousedown, so it reads empty.)
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);

  return (
    <div
      role="link"
      tabIndex={0}
      aria-label={`View ${label} analytics`}
      onMouseDown={(e) => {
        pressOrigin.current = { x: e.clientX, y: e.clientY };
      }}
      onClick={(e) => {
        // Only a PLAIN left-click navigates. Modifier clicks carry
        // open-in-new-tab intent (the name is a real link for that), and a
        // press-drag-release is text selection, not navigation.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const origin = pressOrigin.current;
        if (
          origin &&
          (Math.abs(e.clientX - origin.x) > 5 ||
            Math.abs(e.clientY - origin.y) > 5)
        ) {
          return;
        }
        if (document.getSelection()?.toString()) return;
        onNavigate();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onNavigate();
        }
      }}
      // `min-w-0`: a grid item's automatic minimum size is its MIN-CONTENT
      // width, so without this the card silently grows past its 1fr track
      // (Tailwind tracks are minmax(0,1fr)) whenever one row inside it cannot
      // shrink — the mechanism behind every "content runs past the card"
      // symptom on this surface. Landed in dd16fd90e (2026-08-08) and lost in
      // the v2/catchup merge; every inner row already carries its own min-w-0.
      className="surface-card flex min-w-0 cursor-pointer flex-col gap-3 rounded-2xl p-4 transition-colors hover:bg-[var(--surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
    >
      {/* Identity — the rank badge leads the card exactly as the Rank column
          led a brand table row (same badge, same canonical ordering). */}
      <div className="flex min-w-0 items-center gap-3">
        <CreatorRankBadge rank={c.rank} />
        <UserAvatar
          image={c.image}
          name={c.name ?? subline}
          alt={c.name ?? "Member"}
          className="h-11 w-11 shrink-0 rounded-full"
          fallbackClassName="text-sm"
        />
        <div className="min-w-0">
          {/* A REAL link, so cmd-click / keyboard / open-in-new-tab all work.
              `--link` is the one accent (Klein, lifted in Night); money keeps
              its own semantic token and nothing else spends the pigment. */}
          <Link
            href={href}
            onClick={(e) => e.stopPropagation()}
            className="block truncate font-semibold text-themed hover:text-[var(--color-primary)] hover:underline"
          >
            {c.name ?? "Unknown Member"}
          </Link>
          {subline && (
            <span className="block truncate font-mono text-mono-data text-themed-dim">
              {subline}
            </span>
          )}
        </div>
      </div>

      {/* Metrics — videos / views / avg per video (the table's metric columns). */}
      {/* Figures are the mono data voice, always tabular (V2.1 § Type). */}
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-mono-data tabular-nums text-themed-dim">
        <span className="inline-flex items-center gap-1.5">
          <Video className="h-3.5 w-3.5 shrink-0" />
          {c.videoCount.toLocaleString()} videos
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Eye className="h-3.5 w-3.5 shrink-0" />
          {c.totalViews.toLocaleString()} views
        </span>
        <span className="inline-flex items-center gap-1.5">
          <TrendingUp className="h-3.5 w-3.5 shrink-0" />
          {fmtCompact(avgViewsPerVideo(c))} avg / video
        </span>
      </p>

      {/* MONEY — brand lens only (CR-8). The community page never passes
          showEarnings, so nothing below renders for it. */}
      {showEarnings && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-mono-data tabular-nums text-themed-muted">
          <span className="inline-flex items-center gap-1.5 text-themed">
            <DollarSign className="h-3.5 w-3.5 text-[var(--color-success)]" />
            {fmtMoney(c.totalPaid ?? 0)} paid
          </span>
          <span title="Cost per 1,000 views on your UGC deals (Total Paid ÷ UGC deal views × 1000)">
            {fmtCpm(creatorCpm(c))} CPM
          </span>
        </p>
      )}

      {/* About — headline bold, bio line-clamped. Renders NOTHING when the
          creator hasn't written one (Jomar/Discord, 2026-08-10): an empty
          card is cleaner than a row of "No X yet" noise, and the pattern is
          the SAME one the portfolio link and deals block already use below.
          Reaffirmed by the owner, 2026-08-14: "remove all the unnecessary
          fluff like: no about yet". */}
      {(c.about.headline || c.about.bio) && (
        <div className="min-w-0">
          {c.about.headline && (
            <p className="truncate text-body-sm font-medium text-themed">
              {c.about.headline}
            </p>
          )}
          {c.about.bio && (
            <p className="line-clamp-3 text-body-sm text-themed-muted">
              {c.about.bio}
            </p>
          )}
        </div>
      )}

      {/* Progress-log freshness — "who's gone quiet", sourced from the roster
          embed (no extra fetch per card). */}
      <ProgressLogFreshnessChip latestEntry={c.latestEntry} />

      {/* Portfolio link — hidden when empty */}
      {c.portfolioUrl && (
        <a
          href={c.portfolioUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="inline-flex w-fit items-center gap-1.5 text-xs font-medium text-[var(--color-primary)] transition hover:underline"
        >
          <Link2 className="h-3.5 w-3.5" />
          Portfolio ↗
        </a>
      )}

      {/* ASSIGNMENT ROW — the org-set phase and the member's UGC deals, on ONE
          wrapping line. This row REPLACES the connected-account platform
          summary ("IG x5 TT x3 ... 12 accounts" + disclosure) the card used to
          carry (owner, 2026-08-20: platform counts are not what a manager
          scanning a roster needs). Deals and phase share the row rather than
          taking one each, so decluttering actually removes height instead of
          trading one row for two.

          "UGC deals" is the product name for campaigns; the group carries it
          as its accessible name so the label exists without spending a line of
          the card on a heading.

          NO empty state either side: a member with no deal and no phase
          renders nothing here. The blank is real, not a glitch — both roster
          lenses evaluate ONE campaign query for the WHOLE roster, so two cards
          can only differ because the members differ. The community lens lists
          non-archived campaigns whose brand is a real BRAND org, so a member
          whose only campaign is a community's own "<Community> UGC Program"
          membership vehicle correctly shows no deal. */}
      {(c.deals.length > 0 || phaseControl !== null) && (
        <div
          className="flex flex-wrap items-center gap-1.5"
          aria-label={`Phase and UGC deals for ${label}`}
        >
          {phaseControl}
          {visibleDeals.map((d) => (
            <span
              key={`${d.campaignName}::${d.brandName}`}
              className={`${CHIP} min-w-0 max-w-full text-themed`}
              title={`${d.campaignName} (${d.brandName})`}
            >
              <span className="min-w-0 truncate">
                {d.campaignName} ({d.brandName})
              </span>
            </span>
          ))}
          {extraDeals > 0 && (
            <span
              className="shrink-0 font-mono text-mono-data text-themed-dim"
              title={c.deals
                .slice(MAX_VISIBLE_DEALS)
                .map((d) => `${d.campaignName} (${d.brandName})`)
                .join(", ")}
            >
              +{extraDeals} more
            </span>
          )}
        </div>
      )}

      {/* Footer actions — wraps, so a narrow grid column can never push an
          action past the card border. */}
      <div
        className="mt-auto flex flex-wrap items-center gap-2 border-t border-themed pt-3"
        onClick={(e) => e.stopPropagation()}
      >
        <ViewProfileButton href={c.publicProfileUrl} />
        <Button variant="secondary" size="sm" onClick={onNavigate}>
          <BarChart3 className="mr-1.5 h-3.5 w-3.5" />
          Analytics
        </Button>
        <Button
          variant="secondary"
          size="sm"
          isLoading={viewingAs === c.id}
          disabled={busy}
          onClick={() => onViewAs(c.id)}
        >
          <Eye className="mr-1.5 h-3.5 w-3.5" />
          View as
        </Button>
        {canRemove && onRemove && (
          <Button
            variant="danger"
            size="sm"
            // ui/Button's danger variant still carries rounded-xl (Wave 0 did
            // not restyle Button); radius is 0 in V2.1.
            className="ml-auto rounded-none"
            aria-label={`Remove ${label}`}
            isLoading={removingId === c.id}
            disabled={busy}
            onClick={() => onRemove(c.id)}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}
