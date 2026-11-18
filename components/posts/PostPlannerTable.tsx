"use client";
import { ProviderScheduleTimes, providerScheduleLabel } from "@/components/posts/ProviderScheduleTimes";
import { boostedSaveNotice, heldApproval, WaitingForApprovalChip } from "@/components/posts/SwelloSubmissionStatus";

/**
 * PostPlannerTable — Notion-style database table for the post planner.
 *
 * Sections are grouped by `creativePhase` (NOT_STARTED -> FILMING ->
 * EDITING -> FEEDBACK -> POSTED), independent of the publishing pipeline
 * `status` (which still drives the worker). Status is shown as a small
 * secondary badge on each row so creators see worker-side state at a
 * glance.
 *
 * Wiring:
 *   - Fetches `/api/posts` + `/api/campaigns`.
 *   - Polls every 15s.
 *   - Listens for `ripple:planner-refresh` window events.
 *   - Row click -> `onRowClick(campaignId, scheduledDate, postId)`, the
 *     existing slideout signature.
 */

import { useState, useEffect, useMemo, useCallback, useRef, createContext, useContext } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  useDroppable,
  type DragEndEvent,
  type DragStartEvent,
  type DragOverEvent,
  DragOverlay,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ChevronRight,
  ChevronDown,
  Type as TypeIcon,
  CalendarDays,
  Search,
  AlertTriangle,
  Inbox,
  Image as ImageIcon,
  Layers,
  X,
  GripVertical,
  HardDriveDownload,
  Sparkles,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import {
  type PlannerSortMode,
  sortPostsForMode,
  readPlannerSortMode,
  writePlannerSortMode,
} from "@/lib/planner/post-sort";
import { EmptyState } from "@/components/ui/EmptyState";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useToast } from "@/lib/toast-context";
import { StatusPicker } from "@/components/posts/StatusPicker";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { notifyPlannerPhaseChanged } from "@/lib/planner/refresh";
import { FootageWorkflowActions } from "@/components/posts/FootageWorkflowActions";
import {
  applyOptimisticPhase,
  mergeWithPending,
  rollbackPhase,
  toastMessageForError,
} from "@/lib/planner/creative-phase-picker";
import {
  mergeReferenceVideoWithPending,
} from "@/lib/planner/reference-video-state";
import {
  brandGroupKey,
  compareGroupedPosts,
  deriveSlideoutArgs,
  groupPosts,
  type PlannerCampaign,
  type PlannerPost,
  type PhaseGroup,
  type BrandGroup,
} from "@/lib/planner/grouping";
import {
  coerceCreativePhase,
  type CreativePhase,
} from "@/lib/planner/creative-phase";
import { PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import { EmptyStatusRow } from "@/components/posts/EmptyStatusRow";
import { PlannerColumnHeaders } from "@/components/posts/PlannerColumnHeaders";
import { isPartnerRailCampaign } from "@/lib/plan/boosted-campaigns";
import { stampPremiumRail } from "@/lib/plan/publish-routing";
import { PlanRefusalNotice } from "@/components/plan/PlanRefusalNotice";
import { planRefusalAction, type PlanRefusalAction } from "@/lib/plan/refusal-action";
import {
  isPhaseExpanded,
  isBrandExpanded,
  readDeviationSet,
  writeDeviationSet,
  togglePhaseKey,
  toggleBrandKey,
  isShowAll,
  readShowAllSet,
  toggleShowAll,
  writeShowAllSet,
  dateSectionKey,
  toggleKey,
} from "@/lib/planner/collapse-state";
import {
  applyDealOrder,
  defaultDealKeys,
  moveDeal,
  moveDealByStep,
  readDealOrder,
  writeDealOrder,
} from "@/lib/planner/deal-order";
import { usePlannerStorageScope } from "@/lib/hooks/usePlannerStorageScope";
import {
  dealAwareCollision,
  DealDropLine,
  dealDndId,
  DealDragGhost,
  DealGroupGrip,
  dropEdgeFor,
  parseDealDndId,
  rowKeyboardCoordinates,
  useDealGroupDrag,
} from "@/components/posts/deal-group-dnd";
import { isOrphanDraft } from "@/lib/planner/orphan-filter";
import {
  sliceBrandPosts,
} from "@/lib/planner/brand-row-limit";
import {
  buildCustomOrderSeed,
  buildFlatCustomOrderSeed,
  buildFlatDropRebalancePlan,
  computeSortOrder,
  dropPlacement,
  rebalanceSortOrders,
  type SortOrderRow,
} from "@/lib/planner/sort-order";
import { visiblePostsForView } from "@/lib/planner/view-state";
import { PLANNER_HIDDEN_HEADER } from "@/lib/planner/window";
import {
  QUICK_ADD_SLOT,
  buildSections,
  deriveAddPostArgs,
} from "@/lib/planner/sections";
import {
  buildDateSections,
  PLANNER_DATE_SECTION_LABELS,
  type PlannerDateSection,
} from "@/lib/planner/date-sections";
import {
  readPlannerGroupMode,
  writePlannerGroupMode,
  type PlannerGroupMode,
} from "@/lib/planner/group-mode";
import { PlannerViewMenu } from "@/components/posts/PlannerViewMenu";
import { DealTag } from "@/components/posts/DealTag";
import { derivePostTitle } from "@/lib/planner/post-title";
import {
  buildOptimisticDraft,
  isOptimisticDraft,
  makeTempDraftId,
  reconcileOptimisticDraft,
  rollbackOptimisticDraft,
  type OptimisticPost,
} from "@/lib/planner/draft-row";
import {
  isPlaceholderRow,
  placeholderScheduledAt,
} from "@/lib/planner/placeholder-rows";
import {
  nextAddRowSlot,
  seedCampaignIdForAddRow,
} from "@/lib/planner/add-row-slot";
import { deleteActionFor } from "@/lib/planner/delete-decision";
import { boostedFreezeLockReason } from "@/lib/scheduling/lead-time";
import { PLANNER_UNDO_MS } from "@/lib/planner/deferred-delete";
import { usePlannerDeferredDelete } from "@/lib/hooks/usePlannerDeferredDelete";
import { PlannerUndoSnackbar } from "@/components/posts/PlannerUndoSnackbar";
import { canRescheduleInline, inlineRescheduleMinLeadMinutes } from "@/lib/planner/inline-reschedule";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { safeJson } from "@/lib/safe-json";
import {
  FILLED_FROM_DRIVE_LABEL,
  isFilledFromDrive,
} from "@/lib/planner/drive-fill";
import { formatContextFor } from "@/lib/planner/format-context";
import { VideoThumbnail } from "./VideoThumbnail";
import { ReviewLinkShare } from "./ReviewLinkShare";
import type { ReviewLinkSurface } from "@/lib/review-link/types";
import { pollWhileVisible } from "@/lib/hooks/poll-while-visible";

export interface PostPlannerTableProps {
  onRowClick: (
    campaignId: string,
    date: string,
    postId?: string,
    slotIndex?: number,
  ) => void;
  refreshKey?: number;
  // ⛔ `onViewChange` WAS HERE AND WAS REMOVED 2026-11-14. Views are tabs on
  // the page now (owner: "The calendar and the board view should show up in
  // this navbar. It shouldn't be hidden Then remove it from the organizing
  // orgnaize button"), so this table has no view control to wire.
}

interface ApiCampaign {
  id: string;
  name: string;
  color: string | null;
  /** Signed display URL for the deal's own logo; GET /api/campaigns returns it. */
  logoUrl?: string | null;
  brandId: string | null;
  brand?: { id: string; brandName: string | null; orgType?: string | null } | null;
  /**
   * The approval gate (lib/approval/gate.ts). GET /api/campaigns spreads the
   * raw row and selects `brand.orgType`, so these already ride the wire. The
   * row's change-time floor reads them: a FAILED Boosted row the save re-holds
   * needs the held 4-hour floor (`inlineRescheduleMinLeadMinutes`).
   */
  requireApproval?: boolean | null;
  approvalMode?: string | null;
  /**
   * Daily video target — drives placeholder-row generation for the
   * NOT_STARTED section. The API already returns this field from GET
   * /api/campaigns (it's a column on the Campaign model). Defaults to 0
   * defensively so older clients without the field don't crash, but real
   * data always carries the value.
   */
  dailyVideos?: number;
  /**
   * "Drive fills your plan": GET /api/campaigns returns the campaign's
   * watch-folder flag (boolean only). An ACTIVE folder switches the
   * "Awaiting video" chip's tooltip to the auto-fill hint.
   */
  driveWatchFolder?: { isActive: boolean } | null;
  /**
   * ⛳ IS THIS A BOOSTED CAMPAIGN? (owner, 2026-08-14). GET /api/campaigns
   * spreads the raw Prisma row, which already carries `fulfilment` — see the
   * identical field on `Campaign` in app/posts/create/page.tsx and
   * `ComposerCampaign` in NewVideoComposer.tsx. Drives the per-row
   * `BoostedMark`. Absent/stale payload ⇒ treated as NOT boosted, the
   * fail-safe direction.
   */
  fulfilment?: "NORMAL" | "BOOSTED" | null;
  /**
   * Picked as Boosted, awaiting the partner call: `fulfilment` is still NORMAL
   * and nothing has been charged. Read through `isPartnerRailCampaign`, never
   * compared here.
   */
  // ⛔ `boostRequestedAt` WAS DECLARED HERE AND WAS REMOVED 2026-08-31.
  // Nothing displays a pending boost any more (owner: *"what is pending
  // boost ... that shoudlnt be a thing"*); `isPartnerRailCampaign` reads
  // `fulfilment` alone. Re-declaring it here is how the false "Boosted"
  // badge comes back. Guarded by __tests__/boosted-label-reads-fulfilment.test.ts.
}

interface ApiTarget {
  status?: string;
  igFacebookCrosspost?: boolean | null;
  viewCount: number | null;
  connectedAccount: { platform: string; username?: string } | null;
  remoteScheduledFor?: string | null;
  providerStatus?: string | null;
  providerPermalink?: string | null;
}

interface ApiPost {
  id: string;
  status: string;
  /** Raw column (GET /api/posts uses `include`): SWELLO / SWELLO_PENDING = a Boosted post owned by the posting partner. */
  publishTransport?: string | null;
  /** Server-default NOT_STARTED — see prisma/schema.prisma CreativePhase. */
  creativePhase: string;
  editorState?: string;
  /**
   * Derived by `GET /api/posts`: this row has a LIVE `EditRequest`
   * (AVAILABLE or CLAIMED). The Plan flow sends clips off from its clips step,
   * before the caption, platform and schedule steps are answered, and a
   * hand-off to Ripple's editor pool leaves `creativePhase` alone — so without
   * this the row of an abandoned Plan flow was silent about the 4 EDIT credits
   * it had already cost.
   */
  atEditors?: boolean;
  /** Creator approved the edit while still in FEEDBACK. */
  footageApprovedAt?: string | null;
  /**
   * Raw `ScheduledPost.videoId` — what the row would actually PUBLISH. The
   * joined `video` below can be absent while the column is set, so the
   * unaccepted-delivery test reads this.
   */
  videoId?: string | null;
  /**
   * The editor's DELIVERED cut (`ScheduledPost.editedVideoId`). GET /api/posts
   * fetches with `include:` (the FULL row), so this already rides the wire —
   * the row simply never read it, which is how a green "Approve video" could
   * sit on a post whose raw clips were about to publish.
   */
  editedVideoId?: string | null;
  description: string | null;
  scheduledAt: string;
  campaignId: string | null;
  video?: { id: string; filename: string; thumbnailUrl: string | null } | null;
  targets?: ApiTarget[];
  referenceVideoType?: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  referenceVideoId?: string | null;
  referenceVideoSnapshot?: unknown;
  /**
   * FIX 4 — DnD sort order. Server-side this is an `Int` (see schema).
   * The planner orders sections by sortOrder DESC; reorders use a
   * fractional-indexing midpoint between adjacent rows.
   */
  sortOrder?: number;
  /**
   * "Drive fills your plan": set when the Drive watch-folder ingest attached
   * its video to this previously videoless planned row. Drives the small
   * "Filled from Drive" marker.
   */
  filledFromDriveAt?: string | null;
  /**
   * Ultra viral-script P1 provenance — set when this row's script-drop pick
   * matched a currently-published TrendingFormat. P3's format-context marker
   * (name + "why this works") renders only when both this AND the joined
   * `trendingFormat` below are present.
   */
  trendingFormatId?: string | null;
  /** Joined server-side by GET /api/posts — see lib/planner/format-context.ts. */
  trendingFormat?: { name: string; description: string } | null;
  /** Fallback source for the format context's "why this works" line when the
   *  format's own description is blank (lib/planner/format-context.ts). */
  script?: string | null;
  /**
   * Server-derived brand review link (owner ruling 2026-07-26: "the link
   * itself should be just on all posts, on all Ripple rows if a Creator has a
   * video attached to the row").
   *
   * Derived by `GET /api/posts` via `lib/review-link/surface.ts` — NEVER the
   * raw token, and `null` both when the row is ineligible (no video, kill
   * switch) and when the planner is being read under "View as".
   */
  reviewLink?: ReviewLinkSurface | null;
  /**
   * The row's RESOLVED rail (`ScheduledPost.premiumRail`), not its campaign's
   * fulfilment. `GET /api/posts` uses `include:`, so the column already rode the
   * wire; the row simply never read it. Drives the boosted change freeze on the
   * X icon — see `boostedFreezeLockReason`.
   *
   * `null`/absent means "never chose", which follows the campaign: the
   * `stampPremiumRail` contract, resolved for display by `rowBoostedFor`.
   */
  premiumRail?: boolean | null;
  /** The creator's "Require approval before publishing" column (full row on the wire). */
  creatorRequireApproval?: boolean | null;
}

/**
 * The two fields a row's BOOSTED display resolves from: its deal (the gate)
 * and its own stamped rail (the choice). Structural, so a raw wire row, an
 * `ApiPost` and a fixture all satisfy it without a cast.
 */
type RowRailSource = {
  readonly campaignId?: string | null;
  readonly premiumRail?: boolean | null;
};

function formatScheduled(iso: string): string {
  try {
    const d = parseISO(iso);
    return format(d, "MMM d, h:mm a");
  } catch {
    return iso;
  }
}

/**
 * ISO instant → the LOCAL `YYYY-MM-DDTHH:MM` string `DateTimePicker` speaks.
 * Returns "" for an unparseable value so the picker renders its placeholder
 * instead of throwing.
 */
function toLocalDatetimeValue(iso: string): string {
  try {
    const d = parseISO(iso);
    if (Number.isNaN(d.getTime())) return "";
    return format(d, "yyyy-MM-dd'T'HH:mm");
  } catch {
    return "";
  }
}

/**
 * Row title. Never "(untitled)" — see lib/planner/post-title.ts for the full
 * precedence (caption → video filename → reference title → a neutral
 * placeholder). D-Q30: *"it's free and it removes the single worst-looking
 * string on the page."*
 */
function rowTitle(post: {
  description?: string | null;
  video?: { filename?: string | null } | null;
  referenceVideoSnapshot?: unknown;
}): string {
  return derivePostTitle(post);
}

function matchesQuery(
  post: PlannerPost,
  brandLabel: string,
  query: string,
): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  if (brandLabel.includes(q)) return true;
  return (post.description ?? "").toLowerCase().includes(q);
}

/**
 * The campaign an "Add video" click in a SECTION should attach to.
 *
 * ⛳ DERIVED, NEVER GUESSED. It is the campaign every row already in that
 * section shares — nothing else. A section whose rows sit on two different
 * deals, or on none, yields "" and the row is planned with no deal, which is
 * exactly what must happen: `campaignId` decides which accounts a post may
 * publish to and which hashtags it inherits, so a row on the WRONG deal is
 * worse than a row on none.
 *
 * This used to live inline in `BrandTable` and applied only there. The
 * section footers used `addRowCampaignId` instead — the creator's campaign
 * only when they have exactly ONE — so on a creator with several deals the
 * big footer bar minted rows carrying no deal while the compact control
 * inside the group got it right (owner report, 2026-08-23). One rule now,
 * every organize view.
 */
function unanimousCampaignId(
  posts: ReadonlyArray<{ campaignId?: string | null }>,
): string {
  const ids = new Set<string>();
  for (const p of posts) if (p.campaignId) ids.add(p.campaignId);
  if (ids.size !== 1) return "";
  const only = ids.values().next().value;
  return typeof only === "string" ? only : "";
}

export function PostPlannerTable({
  onRowClick,
  refreshKey,
}: PostPlannerTableProps) {
  const toast = useToast();
  const [campaigns, setCampaigns] = useState<ApiCampaign[]>([]);
  const [posts, setPosts] = useState<ApiPost[]>([]);
  // A FAILED LOAD IS NOT AN EMPTY PLANNER. The poll used to `return` silently
  // on a non-ok response, leaving `posts` at [] — so a 500 from /api/posts
  // rendered "Nothing planned yet" over a planner holding thousands of rows.
  // The owner hit exactly that and reasonably read it as a design problem.
  const [loadFailed, setLoadFailed] = useState(false);
  // Rows the server's window could not return (`X-Ripple-Planner-Hidden`).
  // A silent truncation is what made a capacity limit look like a wrong
  // scheduled count; the planner says so out loud now.
  const [hiddenPostCount, setHiddenPostCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  /**
   * The last plan/trial/accounts-gate refusal from `POST /api/posts/draft`,
   * plus the route it earns. Held rather than toasted — see the panel's own
   * note in the render, and `lib/plan/refusal-action.ts` for the decision.
   */
  const [planRefusal, setPlanRefusal] = useState<{
    readonly message: string;
    readonly action: PlanRefusalAction | null;
  } | null>(null);
  const [query, setQuery] = useState("");
  // Row sort mode. Init to the SSR-safe default and hydrate from localStorage on
  // mount (so server + first client render match — no hydration mismatch).
  const [sortMode, setSortMode] = useState<PlannerSortMode>("recent");
  useEffect(() => {
    setSortMode(readPlannerSortMode());
  }, []);
  const handleSortModeChange = useCallback((mode: PlannerSortMode) => {
    setSortMode(mode);
    writePlannerSortMode(mode);
  }, []);
  // Grouping axis. Same SSR-safe hydrate-on-mount pattern as sortMode: render
  // the default on the server, adopt the persisted choice on the client.
  // Default "none" — D7: flat, soonest first, no status→campaign nesting.
  const [groupMode, setGroupMode] = useState<PlannerGroupMode>("none");
  useEffect(() => {
    setGroupMode(readPlannerGroupMode());
  }, []);
  const handleGroupModeChange = useCallback((mode: PlannerGroupMode) => {
    setGroupMode(mode);
    writePlannerGroupMode(mode);
  }, []);
  // Read inside the drag handlers, which are memoized on a dep list that
  // deliberately excludes render state — a ref keeps them seeing the LATEST
  // mode without re-creating (and so re-binding) them mid-drag.
  const groupModeRef = useRef<PlannerGroupMode>("none");
  useEffect(() => {
    groupModeRef.current = groupMode;
  }, [groupMode]);
  /**
   * Whose layout this is (`u:<id>` / `anon`; null while the session loads).
   * Collapse state, "Show all" and the deal order are stored per viewer, so
   * two accounts on one browser never share a layout. Nothing is read or
   * written until it resolves.
   */
  const storageScope = usePlannerStorageScope();
  const [pendingPhase, setPendingPhase] = useState<
    ReadonlyMap<string, CreativePhase>
  >(() => new Map());
  const pendingPhaseRef = useRef<ReadonlyMap<string, CreativePhase>>(new Map());
  /**
   * Rows with an in-flight reference-video PATCH, so a 15s poll can't resolve
   * with the pre-attach value and clobber it.
   *
   * The Auto Poster redesign cut the Reference COLUMN from this table (§4:
   * "NAME, PHASE, DATE only … everything else should be adjustable if you
   * click on the row and it opens"), so nothing in the table writes to this
   * set any more — reference edits happen in PlannerSlideout, which refreshes
   * the table explicitly via `ripple:planner-refresh`. The guard is kept
   * rather than deleted because it is the poll-race protection this exact
   * feature needed twice before; an empty set makes
   * `mergeReferenceVideoWithPending` a pass-through, so it costs one Set
   * allocation and nothing else.
   */
  const pendingRefVideoRef = useRef<Set<string>>(new Set());

  /**
   * MEDIUM fix — within-phase DnD reorder protection. patchSortOrder only
   * guarded the poll race when a creativePhase change was also present
   * (guardsPhase). A pure within-phase reorder (creativePhase=undefined)
   * skipped the guard entirely, so a 15s poll (or a ripple:planner-refresh)
   * issued just before the optimistic move could resolve with the server's
   * PRE-PATCH sortOrder and visibly snap the row back until the next poll.
   *
   * This ref holds the ids of rows with an in-flight sortOrder PATCH. While
   * an id is here, fetchData preserves the LOCAL sortOrder for that row
   * (mergeWithPending/mergeReferenceVideoWithPending only ever preserve
   * creativePhase / reference-video fields — never sortOrder), closing the
   * snap-back window. Stored as a ref so the polling closure reads the
   * LATEST value (same pattern as pendingRefVideoRef / pendingDraftRef).
   */
  const pendingSortOrderRef = useRef<Set<string>>(new Set());

  /**
   * Optimistic-draft temp ids currently waiting on POST /api/posts/draft.
   * fetchData() preserves these rows verbatim across polling refreshes so
   * a poll resolving mid-flight doesn't drop the placeholder before the
   * server response lands. Each createDraftPost() call adds its tempId
   * here on optimistic insert, removes it on either reconcile or rollback.
   * Stored as a ref so the polling closure reads the LATEST value.
   */
  const pendingDraftRef = useRef<Set<string>>(new Set());

  /**
   * Set of currently-in-flight + Add clicks (per-campaign or "global"
   * for unbound + Add). Used to disable re-clicking the same button
   * while its draft is being created — prevents double-clicks from
   * minting two draft rows when the user impatiently re-clicks.
   */
  /**
   * Monotonic per-press counter, used ONLY to salt the in-flight key on the
   * slot-exhaustion path (see `dedupeSalt` on `createDraftPost`). A ref, not
   * state: it must not trigger a render, and it must survive one.
   */
  const addPressSeqRef = useRef(0);
  const [pendingAdds, setPendingAdds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  /**
   * Every collapse toggle the user moved AWAY from its default: phases
   * (`phase:X`), deal groups per section (`brand:X:key`) and flat date
   * sections (`date:key`). Storing DEVIATIONS (rather than "which are open")
   * is what lets `Posted` default to collapsed without pre-seeding the set
   * before the first fetch resolves. See lib/planner/collapse-state.ts.
   */
  const [deviations, setDeviations] = useState<Set<string>>(() => new Set());
  const [showAllSet, setShowAllSet] = useState<Set<string>>(() => new Set());
  /**
   * Rows "Show less" never hides, in their real order: rows added in THIS page
   * session (temp id, then the real id), and every row that was on screen in a
   * sliced group when the user dropped a row into it (so a drop never pushes a
   * shown row out of view). Owner, 2026-10-23: "if I have show less activated
   * and add a new video it should still show the new video row ... not hide
   * it". Not persisted: on a reload the group is back to its first-N slice.
   */
  const [keepVisibleIds, setKeepVisibleIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  /** The viewer's global UGC-deal order (lib/planner/deal-order.ts). */
  const [dealOrder, setDealOrder] = useState<string[]>([]);
  /**
   * False until the saved layout above has been read for the resolved viewer.
   * The board stays on its loader until then: the session can resolve AFTER
   * the posts fetch, and rendering in between would paint the default layout
   * and then jump to the saved one (and drop any toggle made in that window).
   */
  const [layoutReady, setLayoutReady] = useState(false);
  /** A deal-group drag in progress, and the deal it is over. Never a row. */
  const [activeDealId, setActiveDealId] = useState<string | null>(null);
  const [dealOverId, setDealOverId] = useState<string | null>(null);
  const [today, setToday] = useState<string>(() => format(new Date(), "yyyy-MM-dd"));
  const prevRefreshKey = useRef(refreshKey);


  /**
   * FIX 4 — drag overlay snapshot. `activeId` is the id of the row
   * currently being dragged; the DragOverlay renders a faded clone in
   * the cursor while the original stays in place. `activeOverPhase`
   * tracks the phase header the cursor is currently hovering so the
   * destination is highlighted.
   */
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeOverPhase, setActiveOverPhase] = useState<CreativePhase | null>(
    null,
  );

  const setPendingPhaseSafe = useCallback(
    (
      updater: (
        prev: ReadonlyMap<string, CreativePhase>,
      ) => ReadonlyMap<string, CreativePhase>,
    ) => {
      const next = updater(pendingPhaseRef.current);
      pendingPhaseRef.current = next;
      setPendingPhase(next);
    },
    [],
  );

  const fetchSeq = useRef(0);

  /**
   * FIX 2, extended (owner, 2026-08-13) — "if I delete a row I should be
   * able to undo it". `DELETE /api/posts/[id]` is a hard delete with
   * cascades (also deletes the attached video row, revokes review links) —
   * `ScheduledPost` has no soft-delete column, so undo cannot mean "restore
   * what was deleted". Instead the row leaves the UI immediately (same
   * optimistic removal as before) but the actual DELETE is HELD for
   * `PLANNER_UNDO_MS`; undo cancels it outright, and expiry (or a forced
   * flush on unmount/tab-close) sends it exactly as before. See
   * lib/planner/deferred-delete.ts for the framework-agnostic state machine
   * this hook binds to React.
   */
  const { pending: pendingDeletes, scheduleDelete, undoDelete, isDeletePending } =
    usePlannerDeferredDelete<ApiPost>({
      onRestore: (snapshot, postId) => {
        // Mirrors the pre-undo rollback path: re-insert ONLY if the row
        // isn't already back (a poll that resolved right at the undo/
        // failure boundary may have already restored it).
        setPosts((prev) => {
          if (prev.some((p) => p.id === postId)) return prev;
          return [...prev, snapshot];
        });
        fetchSeq.current += 1;
      },
      onSweep: (postId) => {
        // Mirrors the pre-undo success sweep: if polling restored the row
        // before the deferred DELETE resolved, sweep it back out so the
        // user doesn't see a zombie.
        setPosts((prev) => {
          if (!prev.some((p) => p.id === postId)) return prev;
          return prev.filter((p) => p.id !== postId);
        });
        fetchSeq.current += 1;
      },
      onError: (message) => toast.error(message),
    });

  /**
   * Last local day (YYYY-MM-DD) for which we POSTed /api/posts/ensure-daily.
   * The endpoint is idempotent (deficit-based) but we only need to call it
   * ONCE per local day per mount-session — not on every 15s poll. Guarding on
   * the date also makes the call fire again automatically if the planner is
   * left open across midnight.
   */
  const ensuredDayRef = useRef<string | null>(null);

  const fetchData = useCallback(async () => {
    const mySeq = ++fetchSeq.current;
    try {
      // Generate today's REAL empty draft rows BEFORE fetching posts so the
      // posts list returns them. Best-effort + once per local day: a failure
      // here must NOT block the posts fetch (catch + continue). We compute the
      // local day the same way the `today` state is derived.
      const localToday = format(new Date(), "yyyy-MM-dd");
      if (ensuredDayRef.current !== localToday) {
        ensuredDayRef.current = localToday;
        try {
          await fetch("/api/posts/ensure-daily", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              today: localToday,
              tzOffsetMinutes: new Date().getTimezoneOffset(),
            }),
          });
        } catch {
          // Allow a retry on the next poll if the ensure call failed outright.
          ensuredDayRef.current = null;
        }
      }

      const [campaignsRes, postsRes] = await Promise.all([
        fetch("/api/campaigns"),
        fetch("/api/posts"),
      ]);
      if (!campaignsRes.ok || !postsRes.ok) {
        // Only claim failure for THIS poll if it is still the current one, and
        // never wipe rows already on screen — a transient blip mid-session
        // should leave the planner usable and let the next poll recover.
        if (mySeq === fetchSeq.current) setLoadFailed(true);
        return;
      }
      const campaignsData = (await campaignsRes.json()) as ApiCampaign[];
      const postsData = (await postsRes.json()) as ApiPost[];
      if (mySeq !== fetchSeq.current) return;
      setLoadFailed(false);
      // `headers?.` — a Response is guaranteed to have them, a hand-rolled
      // fetch stub in a component test is not, and a missing header must read
      // as "nothing hidden" rather than throw inside the poll.
      const hiddenHeader = Number(postsRes.headers?.get(PLANNER_HIDDEN_HEADER) ?? 0);
      setHiddenPostCount(Number.isFinite(hiddenHeader) && hiddenHeader > 0 ? hiddenHeader : 0);
      setCampaigns(campaignsData);
      setPosts((prev) => {
        // Codex P1.4 / P1.5, extended for deferred-delete undo: suppress
        // restoring rows the user has deleted. `isDeletePending` covers the
        // WHOLE window — the 5s undo countdown AND the deferred DELETE
        // in-flight after it — not just the in-flight fetch, so a 15s poll
        // can never resurrect a row mid-countdown.
        const filteredIncoming = postsData.filter(
          (p) => !isDeletePending(p.id),
        );
        const phaseMerged = mergeWithPending(
          filteredIncoming,
          prev,
          pendingPhaseRef.current,
        );
        const refMerged = mergeReferenceVideoWithPending(
          phaseMerged,
          prev,
          pendingRefVideoRef.current,
        ) as ApiPost[];
        // MEDIUM fix — preserve the LOCAL sortOrder for any row with an
        // in-flight reorder PATCH. mergeWithPending / mergeReferenceVideo
        // only preserve creativePhase / reference-video columns, so without
        // this a poll resolving mid-drag would overwrite the optimistic
        // sortOrder with the server's pre-PATCH value and snap the row back.
        // Done inline (not in the shared mergeWithPending helper, which
        // lives in another module) to keep the change scoped to this file.
        const sortMerged =
          pendingSortOrderRef.current.size === 0
            ? refMerged
            : (() => {
                const localById = new Map<string, ApiPost>();
                for (const p of prev) localById.set(p.id, p);
                return refMerged.map((p) => {
                  if (!pendingSortOrderRef.current.has(p.id)) return p;
                  const localRow = localById.get(p.id);
                  // Only override when the local copy actually carries a
                  // numeric sortOrder (the optimistic value we just set).
                  if (!localRow || typeof localRow.sortOrder !== "number") {
                    return p;
                  }
                  return { ...p, sortOrder: localRow.sortOrder };
                });
              })();
        // Re-attach any optimistic temp drafts that are still in flight
        // (POST /api/posts/draft hasn't returned yet). Without this, a
        // poll resolving between the optimistic setPosts and the fetch
        // response would silently drop the placeholder. The reconcile
        // step still runs on the POST response, swapping temp → real id
        // (or appending if the poll already swept it in).
        if (pendingDraftRef.current.size === 0) return sortMerged;
        const tempRows = prev.filter((p) => pendingDraftRef.current.has(p.id));
        if (tempRows.length === 0) return sortMerged;
        return [...sortMerged, ...tempRows];
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn("[planner-table] data fetch failed:", err);
      // SAME VERDICT AS THE `!ok` BRANCH ABOVE, AND FOR THE SAME REASON.
      // A failed load is not an empty planner — but only the non-ok response
      // said so. Offline, a DNS failure, an aborted request or a body that is
      // not JSON all land HERE, and this branch only logged: `posts` stayed
      // `[]` and the creator with 140 rows read "Nothing planned yet" and was
      // invited to re-create work that already exists.
      //
      // Guarded on `mySeq` exactly like the branch above, so a stale poll
      // cannot mark the current one failed; and `posts` is left alone, so a
      // blip mid-session leaves the rows on screen and the next poll recovers.
      if (mySeq === fetchSeq.current) setLoadFailed(true);
    } finally {
      if (mySeq === fetchSeq.current) setIsLoading(false);
    }
  }, [isDeletePending]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Persisted layout, read AFTER mount (SSR-safe) and once the viewer is
  // known. Every helper falls back to defaults on empty / corrupt / blocked
  // storage, so this can only ever restore, never crash.
  useEffect(() => {
    if (storageScope === null) return;
    setDeviations(readDeviationSet(storageScope));
    setShowAllSet(readShowAllSet(storageScope));
    setDealOrder(readDealOrder(storageScope));
    setLayoutReady(true);
  }, [storageScope]);

  useEffect(() => {
    if (prevRefreshKey.current !== refreshKey) {
      prevRefreshKey.current = refreshKey;
      // Slideout closed (parent bumps refreshKey on close) — refetch so any
      // posts the user just saved appear as real rows.
      fetchData();
    }
  }, [refreshKey, fetchData]);

  // Paused while the tab is hidden, refreshed on return (each poll is two
  // function invocations: /api/campaigns + /api/posts).
  useEffect(() => pollWhileVisible(() => fetchData(), 15_000), [fetchData]);

  // The page turns `ripple:planner-refresh` into a `refreshKey` bump, so a
  // mounted-with-refreshKey table listening too would fetch twice per event
  // (same rule as PlannerBoard and PostCalendar). Listen only when no
  // refreshKey is passed.
  const listensForRefreshEvent = refreshKey === undefined;
  useEffect(() => {
    if (!listensForRefreshEvent) return;
    const handler = () => fetchData();
    window.addEventListener("ripple:planner-refresh", handler);
    return () => window.removeEventListener("ripple:planner-refresh", handler);
  }, [fetchData, listensForRefreshEvent]);

  useEffect(() => {
    const id = setInterval(() => {
      const nowKey = format(new Date(), "yyyy-MM-dd");
      setToday((prev) => (prev === nowKey ? prev : nowKey));
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  const visiblePosts: PlannerPost[] = useMemo(() => {
    // Empty drafts (no description, no video, no targets) are NOT hidden —
    // they're real DB-backed user placeholders created by + New row /
    // + Add to status clicks. The user controls their visibility via the
    // row-level X (deleteActionFor returns "delete" → /api/posts/[id]
    // DELETE). isOrphanDraft is still imported so its tests stay green
    // and a future use case can re-enable filtering if needed.
    void isOrphanDraft;
    return visiblePostsForView(posts as PlannerPost[]);
  }, [posts]);

  // The planner shows only real, DB-backed rows. Videos added to a campaign
  // (manually or via Google Drive auto-upload) land here as normal rows —
  // there are no synthetic "Click to fill slot" template/placeholder slots.
  const grouped: PhaseGroup[] = useMemo(() => {
    return groupPosts(visiblePosts, campaigns as PlannerCampaign[]);
  }, [visiblePosts, campaigns]);

  const filtered: PhaseGroup[] = useMemo(() => {
    if (!query.trim()) return grouped;
    const out: PhaseGroup[] = [];
    for (const phaseGroup of grouped) {
      const brandGroups: BrandGroup[] = [];
      for (const brand of phaseGroup.brandGroups) {
        const keptPosts = brand.posts.filter((p) =>
          matchesQuery(p, brand.label, query),
        );
        if (keptPosts.length === 0) continue;
        brandGroups.push({ ...brand, posts: keptPosts });
      }
      if (brandGroups.length === 0) continue;
      const totalPosts = brandGroups.reduce((acc, g) => acc + g.posts.length, 0);
      out.push({ phase: phaseGroup.phase, totalPosts, brandGroups });
    }
    return out;
  }, [grouped, query]);

  const totalVisiblePosts = useMemo(
    () => filtered.reduce((acc, g) => acc + g.totalPosts, 0),
    [filtered],
  );

  // Apply the chosen sort WITHIN each (phase, brand) group. "custom" preserves
  // the server / drag order untouched; the date modes re-order by scheduledAt.
  const sorted: PhaseGroup[] = useMemo(() => {
    if (sortMode === "custom") return filtered;
    return filtered.map((phaseGroup) => ({
      ...phaseGroup,
      brandGroups: phaseGroup.brandGroups.map((brand) => ({
        ...brand,
        posts: sortPostsForMode(brand.posts, sortMode),
      })),
    }));
  }, [filtered, sortMode]);

  // The viewer's deal order, applied inside EVERY phase section.
  const sections = useMemo(
    () =>
      buildSections(sorted, query).map((section) => ({
        ...section,
        brandGroups: applyDealOrder(section.brandGroups, dealOrder),
      })),
    [sorted, query, dealOrder],
  );

  /** Every deal on the board, in default order — the base a move acts on. */
  const allDealKeys = useMemo(() => defaultDealKeys(grouped), [grouped]);

  /** The deal keys a phase section shows, in the order it shows them. */
  const dealKeysIn = useCallback(
    (phase: string): string[] =>
      sections.find((s) => s.phase === phase)?.brandGroups.map((b) => b.key) ??
      [],
    [sections],
  );

  /** Commit a new deal order: state + this viewer's localStorage. Local only. */
  const commitDealOrder = useCallback(
    (next: string[] | null) => {
      if (!next) return;
      setDealOrder(next);
      if (storageScope) writeDealOrder(next, storageScope);
    },
    [storageScope],
  );

  const handleDealMoveStep = useCallback(
    (phase: CreativePhase, brandKey: string, step: -1 | 1) => {
      commitDealOrder(
        moveDealByStep(dealOrder, allDealKeys, dealKeysIn(phase), brandKey, step),
      );
    },
    [commitDealOrder, dealOrder, allDealKeys, dealKeysIn],
  );

  /**
   * FLAT mode (the default). The same posts the phase path renders, but keyed
   * by WHEN instead of by phase → brand: Up next / This week / Later / Posted.
   * Built off `sorted` so search, the sort mode and every optimistic merge
   * apply identically in both modes — the only difference is the headings.
   *
   * Two things make that claim TRUE, and neither used to hold:
   *
   *  1. The sort mode is applied to the FLAT list, not inherited from
   *     `sorted`. `sorted` orders rows within each (phase, brand) group, so
   *     flattening it would cluster a section by phase — nesting, in the one
   *     view whose whole premise is "no nesting at all".
   *  2. `preserveOrder` then stops `buildDateSections` re-sorting every bucket
   *     by `scheduledAt`. It used to, and since flat is the DEFAULT view for
   *     every user, that silently discarded both the sort mode (picking
   *     "Custom order" — or even "Most recent", the default — changed nothing)
   *     and the drag-and-drop `sortOrder` (a drop PATCHed and applied
   *     optimistically, then re-rendered in its old chronological slot, so the
   *     PRD's "drag-to-reorder ALWAYS on" was visually inert).
   *
   * Which SECTION a row lands in is still purely a function of its date; only
   * the order INSIDE a section follows the user.
   */
  const dateSections: PlannerDateSection[] = useMemo(() => {
    const flat: PlannerPost[] = [];
    for (const phaseGroup of filtered) {
      for (const brand of phaseGroup.brandGroups) flat.push(...brand.posts);
    }
    const built = buildDateSections(sortPostsForMode(flat, sortMode), Date.now(), {
      preserveOrder: true,
    });
    // POSTED is an ARCHIVE, and it reads newest-first — "what did I just
    // ship?" — which is the rule `buildDateSections` documents for itself and
    // applies whenever it is allowed to order the buckets. The default sort is
    // now soonest-first (see DEFAULT_PLANNER_SORT_MODE: it is what makes the
    // bottom "Add row" button land its row at the bottom), and without this
    // the flip would stand a 139-row archive on its head as a side effect.
    // "custom" is left alone — that order is the user's own drag order.
    if (sortMode === "custom") return built;
    return built.map((section) =>
      section.key === "posted"
        ? { ...section, posts: sortPostsForMode(section.posts, "recent") }
        : section,
    );
    // `today` re-runs this at local midnight so "Up next" doesn't go stale on
    // a tab left open overnight.
  }, [filtered, sortMode, today]);

  /**
   * Campaign accent colour for a flat row. In phase mode the colour rides on
   * the BrandGroup; flat rows have no group to read it from, so resolve it
   * from the campaign directly. Campaign becomes a colour-DOT on the row
   * rather than a grouping level (§8.3).
   */
  const campaignColorFor = useCallback(
    (campaignId: string | null | undefined): string => {
      // --chart-neutral is the palette's "no series" grey; the literal it
      // replaces was Tailwind gray-500, which does not follow the theme.
      if (!campaignId) return "var(--chart-neutral)";
      return campaigns.find((c) => c.id === campaignId)?.color ?? "var(--chart-neutral)";
    },
    [campaigns],
  );

  /**
   * Campaign NAME for a row (owner, 2026-08-12: "put back the tag of what
   * campaign the vid belongs to" — a colour stripe alone doesn't say WHICH
   * campaign a row belongs to). Same lookup source as `campaignColorFor`
   * above — no second fetch, no second source of truth. Null for a
   * placeholder/unattached row so the row renders nothing rather than an
   * "undefined" chip.
   */
  const campaignNameFor = useCallback(
    (campaignId: string | null | undefined): string | null => {
      if (!campaignId) return null;
      return campaigns.find((c) => c.id === campaignId)?.name ?? null;
    },
    [campaigns],
  );

  /**
   * ⛳ IS THIS ROW'S CAMPAIGN BOOSTED? (owner, 2026-08-14 — "the boosted ones
   * should look different"). Same lookup source as the callbacks above, so a
   * row can never disagree with its own campaign about its fulfilment.
   * False for a placeholder/unattached row — renders no mark, matching
   * `campaignNameFor`.
   */
  const campaignBoostedFor = useCallback(
    (campaignId: string | null | undefined): boolean => {
      if (!campaignId) return false;
      const campaign = campaigns.find((c) => c.id === campaignId);
      // ⛳ PENDING COUNTS. Owner, 2026-08-27: *"rows with boosted campaigns on
      // the post planner need the boosted tag too"*. This tested
      // `fulfilment === "BOOSTED"` directly, so a deal picked as Boosted and
      // waiting on its partner call showed no mark — `fulfilment` stays NORMAL
      // until the charge lands.
      //
      // `isPartnerRailCampaign` is the one definition of "on the partner rail",
      // pending included. Re-spelling the check locally is exactly how five
      // separate surfaces ended up disagreeing about the same deal.
      return campaign ? isPartnerRailCampaign(campaign) : false;
    },
    [campaigns],
  );

  /**
   * ⛳ IS THIS ROW BOOSTED? The deal only GATES; the row CHOOSES. A single
   * post and a Drive folder each pick their own rail, so a normal post
   * (`premiumRail: false`) can sit on a boosted deal.
   *
   * The badge and the row tint used to read `campaignBoostedFor` alone, so
   * such a row wore a BOOSTED pill next to a live delete X: the badge was
   * lying, and it read as the boosted delete freeze being broken.
   *
   * `stampPremiumRail` is the SAME resolution the API and the worker stamp
   * with, so the pill cannot disagree with the rail the row was written on:
   * the campaign gates, the row chooses, and absent follows the campaign.
   */
  const rowBoostedFor = useCallback(
    (post: RowRailSource): boolean =>
      stampPremiumRail(campaignBoostedFor(post.campaignId), post.premiumRail),
    [campaignBoostedFor],
  );

  /**
   * Campaign ORG for a row. Scopes the send-clips gate to the same org the
   * server HAND_OFF scopes it to, so an editor assigned in another community
   * can no longer light the button up on this brand's row and then 403.
   */
  const campaignBrandIdFor = useCallback(
    (campaignId: string | null | undefined): string | null => {
      if (!campaignId) return null;
      return campaigns.find((c) => c.id === campaignId)?.brandId ?? null;
    },
    [campaigns],
  );

  /** The row's campaign for its approval gate: null = none, undefined = not on the board. */
  const campaignFor = useCallback(
    (campaignId: string | null | undefined): ApiCampaign | null | undefined =>
      campaignId ? campaigns.find((c) => c.id === campaignId) : null,
    [campaigns],
  );

  /** dnd-kit sortable ids per date section (flat mode). */
  const dndIdsByDateSection = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const section of dateSections) {
      map.set(
        section.key,
        section.posts.filter((p) => !isPlaceholderRow(p.id)).map((p) => p.id),
      );
    }
    return map;
  }, [dateSections]);

  /**
   * Row id → the rows SHOWN around it, top first: its date section (flat) or
   * its deal group's visible slice (grouped). dnd-kit previews a drop against
   * this list, so handleDragEnd takes the drop's neighbours from it — not from
   * the row's (phase, campaign) section, whose rows can sit interleaved with
   * other deals', other phases' or hidden rows. `sliced`: the group hides rows.
   */
  const shownContainerOf = useMemo(() => {
    const out = new Map<string, { ids: string[]; sliced: boolean }>();
    const add = (ids: string[], sliced: boolean) => {
      const container = { ids, sliced };
      for (const id of ids) out.set(id, container);
    };
    if (groupMode === "none") {
      for (const ids of dndIdsByDateSection.values()) add(ids, false);
      return out;
    }
    for (const section of sections) {
      for (const brand of section.brandGroups) {
        const slice = sliceBrandPosts({
          posts: brand.posts,
          isShowAll: isShowAll(section.phase, brand.key, showAllSet),
          keepVisible: keepVisibleIds,
        });
        add(
          slice.visible.filter((p) => !isPlaceholderRow(p.id)).map((p) => p.id),
          slice.hiddenCount > 0,
        );
      }
    }
    return out;
  }, [groupMode, dndIdsByDateSection, sections, showAllSet, keepVisibleIds]);

  /**
   * "Drive fills your plan": campaign ids with an ACTIVE Drive watch folder.
   * Rows in these campaigns get the auto-fill hint on their "Awaiting video"
   * chip (the worker fills their open slots from new Drive uploads).
   */
  const handleTogglePhase = useCallback((phase: CreativePhase) => {
    setDeviations((prev) => {
      const next = togglePhaseKey(phase, prev);
      if (storageScope) writeDeviationSet(next, storageScope);
      return next;
    });
  }, [storageScope]);

  const handleToggleBrand = useCallback(
    (phase: CreativePhase, groupKey: string) => {
      setDeviations((prev) => {
        const next = toggleBrandKey(phase, groupKey, prev);
        if (storageScope) writeDeviationSet(next, storageScope);
        return next;
      });
    },
    [storageScope],
  );

  const toggleDateSection = useCallback(
    (key: string) => {
      setDeviations((prev) => {
        const next = toggleKey(prev, dateSectionKey(key));
        if (storageScope) writeDeviationSet(next, storageScope);
        return next;
      });
    },
    [storageScope],
  );

  /**
   * FIX 3 — "Show all (N)" / "Show less" toggle for a brand sub-group.
   * Per-(phase, brand) state persists in localStorage so a polling
   * refresh doesn't collapse the user's expansion.
   */
  const handleToggleShowAll = useCallback(
    (phase: CreativePhase, groupKey: string) => {
      setShowAllSet((prev) => {
        const next = toggleShowAll(phase, groupKey, prev);
        if (storageScope) writeShowAllSet(next, storageScope);
        return next;
      });
    },
    [storageScope],
  );

  /**
   * FIX 2, extended — DELETE a real post optimistically, deferred. Real rows
   * in NOT_STARTED/FILMING/EDITING/FEEDBACK delete immediately from the UI;
   * SCHEDULED and PUBLISHING rows are confirmed via dialog (caller decides).
   *
   * Optimistic: snapshot the row, drop it from local state, and SCHEDULE the
   * actual DELETE `PLANNER_UNDO_MS` in the future (see the
   * usePlannerDeferredDelete wiring above) instead of firing it now — undo
   * cancels the schedule outright, so nothing is ever sent to the server.
   */
  const handleDeletePost = useCallback(
    (postId: string): void => {
      // Snapshot for scheduling. Skip if the row is already gone (e.g.
      // double-click triggered two requests).
      let snapshot: ApiPost | null = null;
      setPosts((prev) => {
        const found = prev.find((p) => p.id === postId);
        if (!found) return prev;
        snapshot = found;
        return prev.filter((p) => p.id !== postId);
      });
      if (!snapshot) return;

      // Invalidate any in-flight fetch so a poll racing the optimistic
      // removal can't restore the row before isDeletePending covers it.
      fetchSeq.current += 1;
      scheduleDelete(postId, rowTitle(snapshot), snapshot);
    },
    [scheduleDelete],
  );

  /**
   * Entry point from the row-level X icon. Decides between silent dismiss
   * (placeholder) and immediate delete. PostStatus is internal pipeline
   * state now — the only user-facing signal is creativePhase — so there's
   * no confirm gate. POSTED is hidden upstream so the X icon never renders
   * for it.
   */
  const handleRowDeleteRequest = useCallback(
    (post: ApiPost) => {
      // ⛳ THE BOOSTED CHANGE FREEZE. Placed on the shared entry point rather
      // than the X icon alone: this delete is OPTIMISTIC (the row is pulled from
      // local state before the request is even sent), so a frozen row would
      // vanish, come back 409, and snap back. `DELETE /api/posts/[id]` is still
      // the authority; this only keeps the planner honest about it.
      const frozen = boostedFreezeLockReason(post);
      if (frozen) {
        toast.error(frozen);
        return;
      }
      const action = deleteActionFor({
        postId: post.id,
        status: post.status,
        creativePhase: post.creativePhase,
      });
      switch (action) {
        case "dismiss":
          // Legacy placeholder-slot path — placeholders no longer exist, so
          // this never fires. Kept as a defensive no-op to stay exhaustive.
          return;
        case "delete":
          // Real posts in any non-POSTED phase delete optimistically.
          void handleDeletePost(post.id);
          return;
        case "hidden":
          // X icon shouldn't render for POSTED; defensive no-op.
          return;
      }
    },
    [handleDeletePost, toast],
  );

  // ─── FIX 4 — Drag and drop ──────────────────────────────────────────────

  /**
   * dnd-kit sensors. PointerSensor with a small activation distance so a
   * plain click on the row body still opens the slideout (the grip
   * handle's own activation also works because it covers the same
   * pointer events). KeyboardSensor wires arrow-key reordering for a11y.
   */
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      // The rows' sortable keyboard model, blind to deal headers (which move
      // with their own arrow keys — see components/posts/deal-group-dnd.tsx).
      coordinateGetter: rowKeyboardCoordinates,
    }),
  );
  // Drag-to-reorder is enabled in EVERY sort mode. Grabbing a row while a date
  // sort ("recent"/"earliest") is active transparently switches the planner to
  // "custom" order (see handleDragStart → seedCustomOrderFromDisplayed), seeded
  // so the rows don't visibly jump. Previously drag was hard-disabled outside
  // "custom", which — since the default is "recent" — made dragging silently do
  // nothing until the user manually changed the dropdown (reported regression).
  const activeSensors = sensors;

  /**
   * Build the (phase, campaignId) → ordered real-post-id list. Codex
   * pass-1 P1.1: DnD math MUST scope by the (phase, campaign) section
   * the user actually sees, not the whole phase. A drop "between" rows
   * from a different campaign would otherwise compute neighbours from
   * the wrong section and persist a sortOrder on the dragged row's
   * original campaign, scrambling both sections.
   *
   * Key shape: `${phase}|${campaignId ?? '__uncat__'}` so the
   * uncategorised bucket is distinguishable from any real campaign.
   *
   * Also flat-listed under `dndIdsByPhase` so SortableContext can
   * register the phase-level sortable. SortableContext on a flat
   * id list across brands is still useful because dnd-kit needs to
   * KNOW the id during drag — neighbour math, however, is per
   * (phase, campaign) below.
   */
  const sectionKey = useCallback(
    (phase: CreativePhase, campaignId: string | null): string =>
      `${phase}|${campaignId ?? "__uncat__"}`,
    [],
  );

  /**
   * Codex pass-1 P2.2: the per-phase SortableContext id list must mirror
   * the VISIBLE row list — otherwise keyboard-sorting could navigate to
   * rows the user can't see (hidden behind "Show all"), and the index
   * math would diverge from the DOM. We re-run the same sliceBrandPosts
   * the BrandTable uses so the two stay in lockstep.
   */
  const dndIdsByPhase = useMemo(() => {
    const out = new Map<CreativePhase, string[]>();
    for (const section of sections) {
      const ids: string[] = [];
      for (const brand of section.brandGroups) {
        const slice = sliceBrandPosts({
          posts: brand.posts,
          isShowAll: isShowAll(section.phase, brand.key, showAllSet),
          keepVisible: keepVisibleIds,
        });
        for (const post of slice.visible) {
          if (isPlaceholderRow(post.id)) continue;
          ids.push(post.id);
        }
      }
      out.set(section.phase, ids);
    }
    return out;
  }, [sections, showAllSet, keepVisibleIds]);

  /**
   * Per-section ordered id list keyed by `${phase}|${campaignId}`.
   * THIS is what handleDragEnd consults for neighbour computation —
   * never the phase-flat list.
   */
  const dndIdsBySection = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const section of sections) {
      for (const brand of section.brandGroups) {
        // A brand group can contain posts from multiple campaigns
        // (e.g. uncategorised bucket); bucket strictly by campaignId.
        // Mirror sliceBrandPosts so hidden rows aren't drop targets.
        const slice = sliceBrandPosts({
          posts: brand.posts,
          isShowAll: isShowAll(section.phase, brand.key, showAllSet),
          keepVisible: keepVisibleIds,
        });
        for (const post of slice.visible) {
          if (isPlaceholderRow(post.id)) continue;
          const key = sectionKey(section.phase, post.campaignId);
          const list = out.get(key);
          if (list) {
            list.push(post.id);
          } else {
            out.set(key, [post.id]);
          }
        }
      }
    }
    return out;
  }, [sections, sectionKey, showAllSet, keepVisibleIds]);

  /**
   * Lookup: postId → its current phase + adjacent siblings. Used by
   * onDragEnd to compute the new sortOrder from neighbours.
   */
  const findPostById = useCallback(
    (postId: string): ApiPost | undefined => {
      return posts.find((p) => p.id === postId);
    },
    [posts],
  );

  /**
   * PATCH a single post with sortOrder (and optionally creativePhase).
   * Optimistic: the caller has already applied the change to local
   * state. We just persist; on failure, refetch to re-sync and toast.
   */
  const patchSortOrder = useCallback(
    async (
      postId: string,
      sortOrder: number,
      creativePhase?: CreativePhase,
    ): Promise<boolean> => {
      // A cross-phase drop (creativePhase set) is subject to the same
      // poll-clobber race as the phase picker: a /api/posts poll in flight
      // during the PATCH can resolve with the pre-move phase (e.g. a freshly
      // PUBLISHED row whose creativePhase is still null → derivedStage POSTED)
      // and overwrite the optimistic move. Hold the id in pendingPhase so
      // mergeWithPending keeps the local phase, and bump fetchSeq to discard
      // any pre-mutation poll — exactly what handlePhaseChange does. Without
      // this, dragging a posted card out would visibly snap back to Posted.
      const guardsPhase = Boolean(creativePhase);
      // MEDIUM fix — ALWAYS guard the sortOrder against the poll race, even
      // for a pure within-phase reorder (creativePhase=undefined). Previously
      // only cross-phase drops (guardsPhase) bumped fetchSeq + held a pending
      // entry, so a within-phase reorder left the optimistic sortOrder
      // unprotected and a mid-drag poll could snap it back. Hold the id so
      // fetchData preserves the local sortOrder, and bump fetchSeq to discard
      // any poll started BEFORE this mutation.
      pendingSortOrderRef.current.add(postId);
      fetchSeq.current += 1;
      if (guardsPhase) {
        setPendingPhaseSafe((prev) => {
          const next = new Map(prev);
          next.set(postId, creativePhase as CreativePhase);
          return next;
        });
      }
      try {
        const body: Record<string, unknown> = { sortOrder };
        if (creativePhase) body.creativePhase = creativePhase;
        const res = await fetch(`/api/posts/${postId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          let parsed: unknown = null;
          try {
            parsed = await res.json();
          } catch {
            /* ignore */
          }
          const msg =
            parsed &&
            typeof parsed === "object" &&
            "error" in (parsed as Record<string, unknown>) &&
            typeof (parsed as { error: unknown }).error === "string"
              ? (parsed as { error: string }).error
              : "Couldn't reorder post";
          toast.error(msg);
          return false;
        }
        return true;
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Network error during reorder",
        );
        return false;
      } finally {
        if (guardsPhase) {
          setPendingPhaseSafe((prev) => {
            if (!prev.has(postId)) return prev;
            const next = new Map(prev);
            next.delete(postId);
            return next;
          });
        }
        // MEDIUM fix — release the sortOrder guard and bump fetchSeq again so
        // a poll in flight DURING the PATCH is also discarded, fully closing
        // the race window (mirrors handlePhaseChange's enter/exit double-bump).
        // Runs unconditionally now, matching the unconditional enter guard.
        pendingSortOrderRef.current.delete(postId);
        fetchSeq.current += 1;
      }
    },
    [toast, setPendingPhaseSafe],
  );

  /**
   * Batch-rebalance a section's sortOrders to a clean integer sequence.
   * Fires when the midpoint math signals an over-tight gap. Best-effort:
   * a failure here doesn't undo the user's drop (the per-row PATCH
   * already succeeded). We just log + toast so the user sees that
   * subsequent drops in the same section might need a follow-up.
   */
  const rebalanceSection = useCallback(
    async (
      phase: CreativePhase,
      campaignId: string | null,
      sectionRows: ReadonlyArray<SortOrderRow>,
    ): Promise<void> => {
      if (sectionRows.length < 2) return;
      const rebalanced = rebalanceSortOrders(sectionRows);
      // Apply optimistically — every row in the section gets a fresh
      // sortOrder.
      const rebalancedById = new Map<string, number>();
      for (const r of rebalanced) rebalancedById.set(r.id, r.sortOrder);
      setPosts((prev) =>
        prev.map((p) =>
          rebalancedById.has(p.id)
            ? { ...p, sortOrder: rebalancedById.get(p.id) }
            : p,
        ),
      );
      // An in-flight "Add video" row keeps its client slot but is not on the
      // server yet: sending its temp: id would 403 the whole batch.
      const persisted = rebalanced.filter((r) => !isOptimisticDraft(r.id));
      if (persisted.length === 0) return;
      try {
        const res = await fetch("/api/posts/rebalance-sort-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            phase,
            campaignId,
            sortOrders: persisted,
          }),
        });
        if (!res.ok) {
          // eslint-disable-next-line no-console
          console.warn(
            `[planner-dnd] rebalance failed for ${phase}/${campaignId ?? "uncat"}`,
          );
          // Codex HIGH 8: a 409 means the client's batch is missing
          // rows the server knows about (concurrent edit, stale poll).
          // Silently warning let local state diverge from the server.
          // Re-sync immediately so the next drop computes against the
          // canonical row set.
          if (res.status === 409) {
            toast.info("Synced with latest order");
            fetchData();
          }
        }
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn("[planner-dnd] rebalance network error:", err);
      }
    },
    [toast, fetchData],
  );

  /**
   * Latest `posts` state, accessible from async closures without
   * triggering re-renders. Codex P1.2: sectionRowsFor used to read
   * `posts` via useCallback closure, which captured the PRE-optimistic
   * snapshot when invoked from handleDragEnd → the rebalance batch
   * could overwrite the just-moved row with its stale sortOrder. The
   * ref always reflects the latest setPosts result.
   *
   * Codex HIGH 6: the useEffect mirror below does NOT fire between a
   * setPosts call and the next line of the same async function — so an
   * immediate sectionRowsFor read still saw stale data. `updatePosts`
   * piggybacks the ref write onto the setter so it updates
   * SYNCHRONOUSLY. Critical handleDragEnd setPosts call sites use this
   * wrapper; the useEffect below stays as a safety net for any other
   * setPosts caller.
   */
  const postsRef = useRef<ApiPost[]>([]);
  const updatePosts = useCallback(
    (updater: (prev: ApiPost[]) => ApiPost[]) => {
      setPosts((prev) => {
        const next = updater(prev);
        postsRef.current = next;
        return next;
      });
    },
    [],
  );
  useEffect(() => {
    postsRef.current = posts;
  }, [posts]);

  const sectionRowsFor = useCallback(
    (phase: CreativePhase, campaignId: string | null): SortOrderRow[] => {
      const out: SortOrderRow[] = [];
      for (const p of postsRef.current) {
        if (isPlaceholderRow(p.id)) continue;
        if (coerceCreativePhase(p.creativePhase) !== phase) continue;
        if ((p.campaignId ?? null) !== (campaignId ?? null)) continue;
        if (typeof p.sortOrder !== "number") continue;
        out.push({ id: p.id, sortOrder: p.sortOrder });
      }
      out.sort((a, b) => b.sortOrder - a.sortOrder);
      return out;
    },
    [],
  );

  /**
   * The FLAT-view counterpart to `rebalanceSection`.
   *
   * `rebalanceSection` re-stamps ONE (phase, campaign) section with
   * `(n-i)*REBALANCE_STEP`. That is per-section arithmetic, so every section
   * gets the SAME rank set — harmless when sections render independently
   * (grouped), wrong in the flat view, which sorts one list GLOBALLY by
   * `sortOrder DESC`. Running it after a flat drop re-introduced exactly the
   * cross-campaign ties `buildFlatCustomOrderSeed` exists to prevent: the list
   * re-scrambled a beat after the drop landed.
   *
   * So a flat rebalance is derived over the WHOLE list, not one section — the
   * arithmetic lives in `buildFlatDropRebalancePlan` (pure, unit-tested). This
   * wrapper only supplies the live rows from `postsRef` (already carrying the
   * drop's optimistic sortOrder), applies the plan optimistically, and POSTs it.
   *
   * Persistence stays per-section because that is the endpoint's shape; a
   * globally descending run is still descending inside every section, so each
   * call remains valid and its same-section invariant holds.
   *
   * GROUPED (`group` set): the same, scoped to ONE deal group in one phase. A
   * deal group is keyed by brand, so two UGC deals of one brand share it and
   * their rows interleave; a per-campaign `(n-i)*STEP` stamp would hand both
   * the same ranks and re-scramble the group. The run covers every live row of
   * each (phase, campaign) in the group, hidden ones included, so no batch is
   * partial. `postsRef` is read HERE, after the drop's PATCH, so a row that
   * arrived or left during that PATCH is in (or out of) the batch.
   */
  const rebalanceDropGlobally = useCallback(
    async (
      draggedId: string,
      overId: string,
      placeAfter: boolean,
      group: { phase: CreativePhase; brandKey: string } | null,
    ): Promise<void> => {
      const brandKeyOf = (campaignId: string | null | undefined) =>
        brandGroupKey(
          (campaignId
            ? campaigns.find((c) => c.id === campaignId)
            : null) as PlannerCampaign | null | undefined,
        );
      // Same row filter as `sectionRowsFor`, so each per-section batch covers
      // exactly the rows the server expects (the endpoint 409s a partial one).
      const live = postsRef.current
        .filter((p) => !isPlaceholderRow(p.id) && typeof p.sortOrder === "number")
        .filter(
          (p) =>
            !group ||
            (coerceCreativePhase(p.creativePhase) === group.phase &&
              brandKeyOf(p.campaignId) === group.brandKey),
        )
        .map((p) => ({
          id: p.id,
          phase: coerceCreativePhase(p.creativePhase),
          campaignId: p.campaignId ?? null,
          scheduledAt: p.scheduledAt,
          sortOrder: p.sortOrder as number,
        }));
      const { byId, sections } = buildFlatDropRebalancePlan(
        live,
        draggedId,
        overId,
        placeAfter,
        group ? (rows) => [...rows].sort(compareGroupedPosts) : undefined,
      );
      if (byId.size === 0) return;

      // Guard every re-stamped id against the poll race (mirrors
      // patchSortOrder / seedCustomOrderFromDisplayed): a /api/posts poll
      // resolving mid-write would otherwise snap the whole list back.
      for (const id of byId.keys()) pendingSortOrderRef.current.add(id);
      fetchSeq.current += 1;
      updatePosts((prev) =>
        prev.map((p) => (byId.has(p.id) ? { ...p, sortOrder: byId.get(p.id) } : p)),
      );

      try {
        const results = await Promise.all(
          persistableSections(sections).map((s) =>
            fetch("/api/posts/rebalance-sort-order", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                phase: s.phase,
                campaignId: s.campaignId,
                sortOrders: s.rows,
              }),
            }).catch(() => null),
          ),
        );
        if (results.some((r) => r && !r.ok)) {
          // eslint-disable-next-line no-console
          console.warn("[planner-dnd] flat global rebalance partially failed");
          // Same handling as rebalanceSection: a 409 means our row set no
          // longer matches the server's, so re-sync rather than diverge.
          if (results.some((r) => r?.status === 409)) {
            toast.info("Synced with latest order");
            fetchData();
          }
        }
      } finally {
        for (const id of byId.keys()) pendingSortOrderRef.current.delete(id);
        fetchSeq.current += 1;
      }
    },
    [updatePosts, toast, fetchData, campaigns],
  );

  /**
   * Seed the manual ("custom") sortOrder from the order the user is CURRENTLY
   * looking at, so flipping a date sort → custom produces NO visual jump.
   *
   * In a date mode the rows are shown by `sortPostsForMode` (scheduledAt), but
   * custom mode renders strictly by `sortOrder DESC` (groupPosts). If we just
   * flipped the mode, every section would snap to its old manual order. Instead
   * we walk the CURRENTLY DISPLAYED order (`sorted`) and re-stamp one
   * descending run per deal group (grouped) or across the whole list (flat),
   * so `sortOrder DESC` reproduces exactly what's on screen. The optimistic `setPosts` runs in the SAME React batch as the
   * `setSortMode("custom")` in the caller, so the switch is seamless and dnd-kit
   * keeps tracking the grabbed row. Persist each section best-effort.
   *
   * No-op in custom mode (caller-guarded). Placeholder rows never get a
   * sortOrder. Deal groups with <2 rows are skipped (a lone row needs no order).
   */
  const seedCustomOrderFromDisplayed = useCallback(() => {
    // Pure: re-stamp the on-screen order, bucketed per (phase, campaign) for
    // the POSTs. FLAT view sorts sortOrder GLOBALLY, so it needs one global
    // descending run; the grouped view compares only within a deal group, so
    // it needs one run per group (two deals of one brand share a group). A
    // per-campaign stamp made merely GRABBING a row scramble the list
    // (colliding ranks tie).
    const { byId, sections: sectionsToPersist } =
      groupModeRef.current === "none"
        ? buildFlatCustomOrderSeed(sorted, isPlaceholderRow)
        : buildCustomOrderSeed(sorted, isPlaceholderRow);
    if (byId.size === 0) return;

    // Guard every reseeded id against the poll race (mirrors patchSortOrder):
    // hold the ids + bump fetchSeq so an in-flight /api/posts poll can't resolve
    // with the pre-seed sortOrder and snap the rows back mid-switch.
    for (const id of byId.keys()) pendingSortOrderRef.current.add(id);
    fetchSeq.current += 1;

    setPosts((prev) =>
      prev.map((p) =>
        byId.has(p.id) ? { ...p, sortOrder: byId.get(p.id) } : p,
      ),
    );

    void (async () => {
      try {
        await Promise.all(
          persistableSections(sectionsToPersist).map((s) =>
            fetch("/api/posts/rebalance-sort-order", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                phase: s.phase,
                campaignId: s.campaignId,
                sortOrders: s.rows,
              }),
            }).catch(() => null),
          ),
        );
      } finally {
        for (const id of byId.keys()) pendingSortOrderRef.current.delete(id);
        fetchSeq.current += 1;
      }
    })();
  }, [sorted]);

  const handleDragStart = useCallback(
    (evt: DragStartEvent) => {
      // A DEAL-GROUP drag: view-only. It must not reach the row path below,
      // which seeds custom order and POSTs a rebalance.
      if (parseDealDndId(evt.active.id)) {
        setActiveDealId(String(evt.active.id));
        return;
      }
      setActiveId(String(evt.active.id));
      // Grabbing a row while a date sort is active means "I want to arrange
      // these manually" — transparently switch to (and persist) custom order,
      // seeded from the on-screen order so nothing jumps under the cursor.
      if (sortMode !== "custom") {
        seedCustomOrderFromDisplayed();
        setSortMode("custom");
        writePlannerSortMode("custom");
      }
    },
    [sortMode, seedCustomOrderFromDisplayed],
  );

  const handleDragOver = useCallback(
    (evt: DragOverEvent) => {
      if (parseDealDndId(evt.active.id)) {
        setDealOverId(evt.over ? String(evt.over.id) : null);
        return;
      }
      if (!evt.over) {
        setActiveOverPhase(null);
        return;
      }
      const overId = String(evt.over.id);
      // Phase-header droppables are id'd "phase-drop:<PHASE>"; row
      // droppables are the post id.
      if (overId.startsWith("phase-drop:")) {
        const ph = overId.slice("phase-drop:".length);
        if (
          ph === "NOT_STARTED" ||
          ph === "FILMING" ||
          ph === "EDITING" ||
          ph === "FEEDBACK" ||
          ph === "POSTED"
        ) {
          setActiveOverPhase(ph as CreativePhase);
          return;
        }
      }
      // Row drop — find the phase of the row we're hovering.
      const over = findPostById(overId);
      if (over) {
        setActiveOverPhase(coerceCreativePhase(over.creativePhase));
      }
    },
    [findPostById],
  );

  const handleDragEnd = useCallback(
    async (evt: DragEndEvent) => {
      // ⛔ DEAL-GROUP DROP: reorder the viewer's local deal order and STOP.
      // No post is touched, no request is sent.
      const activeDeal = parseDealDndId(evt.active.id);
      if (activeDeal) {
        setActiveDealId(null);
        setDealOverId(null);
        const overDeal = parseDealDndId(evt.over?.id);
        if (!overDeal || overDeal.section !== activeDeal.section) return;
        const edge = dropEdgeFor(
          dealKeysIn(activeDeal.section),
          activeDeal.key,
          overDeal.key,
        );
        if (!edge) return;
        commitDealOrder(
          moveDeal(dealOrder, allDealKeys, activeDeal.key, overDeal.key, edge === "after"),
        );
        return;
      }
      const draggedId = String(evt.active.id);
      const overId = evt.over ? String(evt.over.id) : null;
      setActiveId(null);
      setActiveOverPhase(null);
      if (!overId) return;

      const dragged = findPostById(draggedId);
      if (!dragged) return;
      // Placeholders aren't draggable, but belt-and-braces — never let
      // a synthetic id reach the PATCH endpoint.
      if (isPlaceholderRow(draggedId)) return;
      // An "Add video" row whose POST is still in flight has no server id yet:
      // a PATCH to /api/posts/temp:… can only fail, and the reconcile would
      // overwrite the drop anyway. It (and a drop onto it) waits for its id.
      // Backstop only: SortableRowInner already disables that row's sortable.
      if (isOptimisticDraft(draggedId) || isOptimisticDraft(overId)) return;

      const fromPhase = coerceCreativePhase(dragged.creativePhase);
      const fromCampaign = dragged.campaignId ?? null;

      // ── Flat mode: a drop must never CHANGE THE PHASE ────────────────
      // In phase-grouped mode a cross-section drop is an explicit, visible
      // "move this to Editing" — the row lands under a heading that says so.
      // In the flat date list there are no phase headings, so the same drop
      // would silently rewrite a field the user can't see, purely because of
      // where two rows happened to sit in a chronological list. Refuse it and
      // say where the control actually is, rather than doing it invisibly.
      if (groupModeRef.current === "none") {
        const overForPhase = overId.startsWith("phase-drop:")
          ? null
          : findPostById(overId);
        const targetPhase = overId.startsWith("phase-drop:")
          ? (overId.slice("phase-drop:".length) as CreativePhase)
          : overForPhase
            ? coerceCreativePhase(overForPhase.creativePhase)
            : fromPhase;
        if (targetPhase !== fromPhase) {
          toast.info("Open the video to change its phase.");
          return;
        }
      }

      // Cross-phase drop on a phase header → re-phase + append to TOP.
      // Stays in the dragged row's original campaign (we don't change
      // brand-affiliation via DnD; that would be confusing UX).
      if (overId.startsWith("phase-drop:")) {
        const toPhase = overId.slice("phase-drop:".length) as CreativePhase;
        if (toPhase === fromPhase) return; // no-op
        // Posted is auto-assigned at publish time (worker syncs creativePhase
        // = POSTED), but it is NOT a permanent lock — the user may drag a
        // posted row back into any other phase. The PATCH endpoint already
        // allows a creativePhase change from any status (including PUBLISHED).
        // Codex P1.1: scope by (toPhase, fromCampaign). The destination
        // section is the SAME campaign in a different phase.
        const destRows = sectionRowsFor(toPhase, fromCampaign);
        const top = destRows[0]?.sortOrder ?? 0;
        const { sortOrder, needsRebalance } = computeSortOrder(
          null,
          top > 0 ? { id: "__head__", sortOrder: top } : null,
        );

        updatePosts((prev) =>
          prev.map((p) =>
            p.id === draggedId
              ? { ...p, creativePhase: toPhase, sortOrder }
              : p,
          ),
        );

        const ok = await patchSortOrder(draggedId, sortOrder, toPhase);
        if (!ok) {
          fetchData();
          return;
        }
        if (needsRebalance) {
          // Codex pass-2 P1.A: build snapshot in INTENT order, not by
          // sorting by sortOrder (which can be duplicated at clamps).
          // Drop-on-phase-header always lands AT THE TOP of the
          // destination section.
          await rebalanceSection(toPhase, fromCampaign, [
            { id: draggedId, sortOrder },
            ...destRows.filter((r) => r.id !== draggedId),
          ]);
        }
        return;
      }

      // Within- or cross-phase row drop — overId is another row id.
      if (overId === draggedId) return;
      const overPost = findPostById(overId);
      if (!overPost) return;
      const overPhase = coerceCreativePhase(overPost.creativePhase);
      const overCampaign = overPost.campaignId ?? null;

      // Codex P1.1: cross-CAMPAIGN drops are NOT supported via row-drop.
      // We honour the move-to-phase intent by dropping at the top of the
      // dragged row's own (campaign, overPhase) section. Otherwise the
      // neighbour math would compute against the wrong section and the
      // user's row would visually land in the wrong campaign group.
      const isCrossCampaign = overCampaign !== fromCampaign;
      const isCrossPhase = overPhase !== fromPhase;
      // Posted rows are draggable OUT of Posted (see note above) — no lock.
      if (isCrossCampaign) {
        // Fall back to "drop at top of (fromCampaign, overPhase)" —
        // same behaviour as dropping on the phase header.
        if (overPhase === fromPhase) {
          // Same phase, different campaign: there is no move to make (DnD
          // never changes a post's campaign), so the row just snaps back.
          // Tell the user why rather than reading as a broken drop.
          toast.info("Drag-and-drop can't move posts between UGC deals.");
          return;
        }
        const destRows = sectionRowsFor(overPhase, fromCampaign);
        const top = destRows[0]?.sortOrder ?? 0;
        const { sortOrder, needsRebalance } = computeSortOrder(
          null,
          top > 0 ? { id: "__head__", sortOrder: top } : null,
        );
        updatePosts((prev) =>
          prev.map((p) =>
            p.id === draggedId
              ? { ...p, creativePhase: overPhase, sortOrder }
              : p,
          ),
        );
        const ok = await patchSortOrder(draggedId, sortOrder, overPhase);
        if (!ok) {
          fetchData();
          return;
        }
        if (needsRebalance) {
          // Codex pass-2 P1.A: INTENT order — top of destination.
          await rebalanceSection(overPhase, fromCampaign, [
            { id: draggedId, sortOrder },
            ...destRows.filter((r) => r.id !== draggedId),
          ]);
        }
        return;
      }

      // Same campaign — compute neighbours from the rows the user SAW around
      // the drop: dnd-kit previewed the drop against the over row's shown
      // list (its date section, or its deal group's visible slice), and that
      // list can interleave other deals', other phases' or hidden rows between
      // two rows of this (phase, campaign) section. Neighbours from the section
      // alone landed the row past them, not where the preview showed it.
      //
      // Codex pass-3: ranks are read from `postsRef.current` (the always-live
      // ref), and a shown id that is no longer live and ranked is dropped, so
      // a list one render behind an in-flight PATCH cannot abort the drop.
      const shown = shownContainerOf.get(overId);
      // Flat: a row's date section follows its date, so a drop onto a row in
      // ANOTHER date section cannot move it there (dnd-kit shows no preview
      // across sections either). Refuse it, as a cross-phase flat drop is.
      if (groupModeRef.current === "none" && shown && !shown.ids.includes(draggedId)) {
        toast.info("Change the date to move it to another section.");
        return;
      }
      const liveById = new Map(postsRef.current.map((p) => [p.id, p]));
      const rankOf = (id: string | null): SortOrderRow | null => {
        const rank = id ? liveById.get(id)?.sortOrder : undefined;
        return id && typeof rank === "number" ? { id, sortOrder: rank } : null;
      };
      const shownIds = (
        shown?.ids ?? sectionRowsFor(overPhase, overCampaign).map((r) => r.id)
      ).filter((id) => id === draggedId || rankOf(id) !== null);
      if (!shownIds.includes(overId)) {
        // Race: the overId is no longer live (e.g. it moved during the drag,
        // or sortOrder=0 dropped it). `dropPlacement` falls back to the tail
        // so the drop still lands somewhere visible — silently aborting would
        // strand the user with a snapped-back row and no feedback.
        // eslint-disable-next-line no-console
        console.warn(
          "[planner-dnd] overId missing from live section, falling back to tail",
          { draggedId, overId, section: sectionKey(overPhase, overCampaign) },
        );
      }

      // Owner, 2026-10-23: "allow me to rearange rows in their own sections".
      // The row lands where dnd-kit SHOWED it: after `overId` on a drag down,
      // before it on a drag up. (This always inserted before, so a drag down
      // by one row was a no-op and longer drags down landed one row short.)
      const { prevId, nextId, after } = dropPlacement(shownIds, draggedId, overId);
      const { sortOrder, needsRebalance } = computeSortOrder(
        rankOf(prevId),
        rankOf(nextId),
      );

      // "Show less": the group's shown rows stay shown. The drop lands among
      // them, so it must not push one of them (or the dragged row) past the
      // first-N cut. A hidden row can still come into view if the drop moved
      // a row out of the first N.
      if (shown?.sliced) {
        setKeepVisibleIds((prev) => new Set([...prev, ...shown.ids, draggedId]));
      }

      updatePosts((prev) =>
        prev.map((p) =>
          p.id === draggedId
            ? {
                ...p,
                ...(isCrossPhase ? { creativePhase: overPhase } : {}),
                sortOrder,
              }
            : p,
        ),
      );

      const ok = await patchSortOrder(
        draggedId,
        sortOrder,
        isCrossPhase ? overPhase : undefined,
      );
      if (!ok) {
        fetchData();
        return;
      }

      if (needsRebalance) {
        // Never a per-section re-stamp here. FLAT view: it would hand this
        // section the same `(n-i)*STEP` ranks every other section already has,
        // and the globally sorted list would tie and interleave — undoing the
        // drop. GROUPED: a deal group can hold two campaigns of one brand, with
        // the same collision. Re-derive one descending run over what the view
        // compares: the whole list (flat) or the whole deal group (grouped).
        // The run is built in INTENT order (Codex pass-2 P1.A), from the live
        // rows read after the PATCH above.
        await rebalanceDropGlobally(
          draggedId,
          overId,
          after,
          groupModeRef.current === "none"
            ? null
            : {
                phase: overPhase,
                brandKey: brandGroupKey(
                  (fromCampaign
                    ? campaigns.find((c) => c.id === fromCampaign)
                    : null) as PlannerCampaign | null | undefined,
                ),
              },
        );
      }
    },
    [
      findPostById,
      sectionKey,
      sectionRowsFor,
      patchSortOrder,
      rebalanceSection,
      rebalanceDropGlobally,
      shownContainerOf,
      campaigns,
      fetchData,
      toast,
      updatePosts,
      dealKeysIn,
      commitDealOrder,
      dealOrder,
      allDealKeys,
    ],
  );

  /**
   * The row currently being dragged — passed to <DragOverlay /> so the
   * cursor follows a faded clone while the original snaps back to its
   * sortable slot.
   */
  const activePost = activeId ? findPostById(activeId) ?? null : null;

  /**
   * Ref to createDraftPost so handleRowClick can call into it without a
   * forward-reference compile error (createDraftPost is declared later in
   * this component). Reassigned every render to the latest closure.
   */
  const createDraftRef = useRef<
    (
      campaignId: string,
      scheduledAtIso: string,
      slotIndex: number,
      creativePhase?: CreativePhase,
      openAfterCreate?: boolean,
      /** See `dedupeSalt` on `createDraftPost` — the slot-exhaustion path. */
      dedupeSalt?: string,
      /** See `pendingScope` on `createDraftPost` — which bar is pending. */
      pendingScope?: string,
    ) => Promise<void>
  >(async () => {});

  /**
   * Monotonic counter for placeholder-row clicks. createDraftPost de-dupes
   * by `${campaignId}:${slotIndex}`; using a fresh (negative) slot per click
   * avoids silent debouncing when the user clicks two DIFFERENT placeholders
   * in the same campaign within the in-flight window. Negative slots are
   * disjoint from QUICK_ADD_SLOT (1000) and all positive "+ Add" slots.
   */
  const placeholderClickCounterRef = useRef(0);

  /**
   * Per-placeholder in-flight guard so a rapid double-click on the SAME
   * placeholder cell mints exactly ONE draft (each click otherwise takes a
   * fresh slot key and would slip past createDraftPost's pendingAdds dedup).
   */
  const pendingPlaceholderClicksRef = useRef<Set<string>>(new Set());

  const handleRowClick = useCallback(
    (post: ApiPost) => {
      // A placeholder is a template slot (synthetic, dashed-border). Clicking
      // one mints a REAL DB-backed draft immediately (same path as "+ Add")
      // and opens the slideout in EDIT mode bound to that draft — so the
      // template instantly becomes a normal card and any change (a caption,
      // a video, etc.) persists to the DB instead of a stranded localStorage
      // draft the table never renders. createDraftPost de-dupes by
      // (campaignId, slotIndex); placeholderClickCounterRef hands each click a
      // fresh slot so clicking two placeholders in a row never debounces.
      if (isPlaceholderRow(post.id)) {
        // Double-click guard: one placeholder cell mints at most one draft.
        if (pendingPlaceholderClicksRef.current.has(post.id)) return;
        pendingPlaceholderClicksRef.current.add(post.id);
        const args = deriveSlideoutArgs(post as PlannerPost, today);
        placeholderClickCounterRef.current += 1;
        // MEDIUM fix — build scheduledAt as 09:00 LOCAL (not 09:00 UTC).
        // A `${date}T09:00:00.000Z` literal lands on the PRIOR local day
        // for far-western timezones (UTC-9/-10), so the minted draft
        // wouldn't count toward today's quota (placeholder reappears) and
        // would show on yesterday's row. placeholderScheduledAt(date,0,1)
        // returns the same 09:00-local ISO the placeholder generator uses
        // (it constructs the Date in local time), so the real draft lands
        // on exactly args.date in the user's timezone — matching the
        // local-day counting in buildPlaceholderRows.
        void createDraftRef.current(
          args.campaignId,
          placeholderScheduledAt(args.date, 0, 1),
          -placeholderClickCounterRef.current,
          coerceCreativePhase(post.creativePhase),
          // Opt IN — this is the only caller that does. Clicking a row opens
          // that row; see `openAfterCreate`. Every ADD affordance leaves this
          // alone and therefore stays closed.
          true,
        ).finally(() => {
          pendingPlaceholderClicksRef.current.delete(post.id);
        });
        return;
      }
      const args = deriveSlideoutArgs(post as PlannerPost, today);
      onRowClick(args.campaignId, args.date, args.postId);
    },
    [onRowClick, today],
  );

  const handlePhaseChange = useCallback(
    async (postId: string, nextPhase: CreativePhase) => {
      // Placeholder rows aren't backed by a real ScheduledPost — a PATCH
      // to /api/posts/placeholder:... would 404. Silently ignore phase
      // changes on placeholders; the user has to click the row first to
      // mint a real draft, after which the phase picker works normally.
      if (isPlaceholderRow(postId)) return;
      const { posts: optimistic, previousPhase } = applyOptimisticPhase(
        posts,
        postId,
        nextPhase,
      );
      if (previousPhase === null) return;

      setPendingPhaseSafe((prev) => {
        const next = new Map(prev);
        next.set(postId, previousPhase);
        return next;
      });
      setPosts(optimistic);

      // Invalidate any in-flight fetches issued BEFORE the mutation. If we
      // didn't bump the sequence here a poll started pre-PATCH could
      // resolve after the PATCH succeeds AND after the pending entry is
      // cleared, clobbering the optimistic phase with the pre-PATCH
      // server value (codex-review on creativePhase merge — P2 race).
      fetchSeq.current += 1;

      try {
        const res = await fetch(`/api/posts/${postId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ creativePhase: nextPhase }),
        });
        if (!res.ok) {
          let body: unknown = null;
          try {
            body = await res.json();
          } catch {
            /* ignore */
          }
          setPosts((prev) => rollbackPhase(prev, postId, previousPhase));
          toast.error(toastMessageForError(body));
        } else {
          // The page's status strip counts phases; tell it this one moved.
          notifyPlannerPhaseChanged();
        }
      } catch (err) {
        setPosts((prev) => rollbackPhase(prev, postId, previousPhase));
        toast.error(
          err instanceof Error ? err.message : "Network error changing phase",
        );
      } finally {
        setPendingPhaseSafe((prev) => {
          if (!prev.has(postId)) return prev;
          const next = new Map(prev);
          next.delete(postId);
          return next;
        });
        // Bump again on completion so any fetch that was in-flight DURING
        // the mutation is also discarded — fully closes the race window.
        fetchSeq.current += 1;
      }
    },
    [posts, toast, setPendingPhaseSafe],
  );

  /**
   * Inline reschedule from the DATE cell's hover calendar.
   *
   * Same optimistic-then-reconcile shape as `handlePhaseChange`, and for the
   * same reason: the table polls, so a mutation that isn't reflected locally
   * flickers back to the old value until the next poll lands. `fetchSeq` is
   * bumped on both sides of the PATCH so an in-flight poll can't clobber it.
   */
  const handleInlineReschedule = useCallback(
    async (postId: string, nextLocalValue: string) => {
      if (isPlaceholderRow(postId)) return;
      const parsed = new Date(nextLocalValue);
      if (Number.isNaN(parsed.getTime())) return;
      const nextIso = parsed.toISOString();

      const previous = posts.find((p) => p.id === postId)?.scheduledAt;
      if (previous === undefined) return;
      if (previous === nextIso) return;

      setPosts((prev) =>
        prev.map((p) => (p.id === postId ? { ...p, scheduledAt: nextIso } : p)),
      );
      fetchSeq.current += 1;

      try {
        const res = await fetch(`/api/posts/${postId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scheduledAt: nextIso }),
        });
        if (!res.ok) {
          let body: unknown = null;
          try {
            body = await res.json();
          } catch {
            /* ignore */
          }
          // A Boosted post refused at Swello (or held) still SAVED its new time
          // (`swello` rides the answer): keep it, and say what happened.
          const timeSaved = !!body && typeof body === "object" && typeof (body as { swello?: unknown }).swello === "string";
          if (!timeSaved) {
            setPosts((prev) =>
              prev.map((p) =>
                p.id === postId ? { ...p, scheduledAt: previous } : p,
              ),
            );
          }
          // toastMessageForError's fallback is the PHASE picker's sentence.
          const refusal = toastMessageForError(body);
          toast.error(refusal === "Couldn't change phase" ? "Couldn't reschedule" : refusal);
          return;
        }
        // B8: never a plain "Rescheduled" for a held, blocked, refused or
        // unconfirmed Boosted save; the server's sentence says which.
        const notice = boostedSaveNotice(res.status, await safeJson<unknown>(res), "Rescheduled");
        toast[notice.tone](notice.message);
      } catch (err) {
        setPosts((prev) =>
          prev.map((p) =>
            p.id === postId ? { ...p, scheduledAt: previous } : p,
          ),
        );
        toast.error(
          err instanceof Error ? err.message : "Network error rescheduling",
        );
      } finally {
        fetchSeq.current += 1;
      }
    },
    [posts, toast],
  );

  const handleFootageUpdate = useCallback(
    (postId: string, patch: { creativePhase: string; editorState?: string; footageApprovedAt?: string | null }) => {
      setPosts((prev) =>
        prev.map((p) => (p.id === postId ? { ...p, ...patch } : p)),
      );
      fetchSeq.current += 1;
    },
    [],
  );

  /**
   * Create a DRAFT ScheduledPost row IMMEDIATELY (Notion-style "+ Add"):
   *   1. Mint an optimistic placeholder row + insert it into local state
   *      so the table reflects the click without waiting on the network.
   *   2. POST /api/posts/draft. On 201, reconcile temp→real id so the row
   *      is wired to the DB (no duplicate, no flicker).
   *   3. Leave the slide-out SHUT. Adding a video creates a row and nothing
   *      else (see `openAfterCreate`); only a row CLICK opens the panel.
   *   4. On error, roll back the optimistic row and toast the user.
   *
   * The two entry points (per-phase "+ Add" footer / placeholder, and
   * per-brand "+ New row") share this exact orchestration so the UX is
   * identical whichever button the user clicks. The optimistic placeholder
   * carries `creativePhase: NOT_STARTED` so it appears in the correct
   * phase section immediately, matching the server-side default applied
   * by POST /api/posts/draft.
   */
  const createDraftPost = useCallback(
    async (
      campaignId: string,
      scheduledAtIso: string,
      slotIndex: number,
      creativePhase: CreativePhase = "NOT_STARTED",
      /**
       * Open the slide-out on the new row once it has a real id?
       *
       * ⛔ **DEFAULTS TO `false`, AND ADDING A VIDEO MUST NEVER FLIP IT.**
       *
       * Owner, repeatedly — 2026-08-10 ("when u add a new ropw it shpuldnt
       * trigger the slideout the user should be able to add new roles back to
       * back") and again: *"I've told you this multiple times now but when a
       * person adds a video to their planner, it should not automatically
       * trigger the slide out"*. Creating the row is the whole of what an add
       * button does; the creator stays where they are and opens the row
       * themselves if they want it.
       *
       * THE DEFAULT IS THE FIX. It used to be `true`, which is why every
       * add-a-video affordance except "Add a video" auto-opened: each new call
       * site inherited the wrong behaviour by saying nothing. Now silence means
       * "don't open", so a future add button cannot regress this by omission.
       *
       * The ONE caller that passes `true` is `handleRowClick`'s placeholder
       * branch — and that is a ROW CLICK, not an add. The creator clicked a
       * dashed template row that was already on screen; minting the real draft
       * is an implementation detail of opening it, and swallowing the slide-out
       * there would make clicking a row look broken.
       */
      openAfterCreate = false,
      /**
       * Extra discriminator for the in-flight key, for the ONE case where the
       * resolved timestamp is not unique per press.
       *
       * `nextAddRowSlot` searches 09:00-23:00 across a 14-day lookahead and,
       * when every slot is taken, deliberately falls back to today 23:00 —
       * its docblock accepts a duplicate timestamp because it wants
       * "press the button, get a row" to be UNCONDITIONALLY true. But the key
       * below is built from that timestamp, so on exactly that path two
       * presses compute the same key and the second is swallowed as a
       * double-click. That silently breaks the guarantee the module states.
       * Found by a Codex review; low severity (it needs all 210 searched slots
       * occupied) but it is a real contradiction, so the caller passes a
       * per-press value there and only there.
       */
      dedupeSalt?: string,
      /**
       * WHICH BAR this add came from, so `isAddPending` lights only that bar.
       * The campaign alone is not enough: one deal has a group in every phase,
       * and every no-deal group shares "" — keyed by campaign, one click
       * disabled them all. Defaults to the phase; a deal group passes
       * `${phase}/${brand.key}`.
       */
      pendingScope: string = creativePhase,
    ): Promise<void> => {
      // In-flight guard: a single + Add button is keyed by its
      // (campaignId, slotIndex) so the user can click into different
      // sections in parallel (different keys), but double-clicking the
      // SAME button before the previous draft is created silently
      // de-dupes. Empty campaignId is shared across all per-section
      // adds so the global "Add to status" footer also gets a
      // proper debounce.
      //
      // ⚠️ THE SLOT IS PART OF THE KEY, and it has to be. The Add-row button
      // passes a CONSTANT `slotIndex` (QUICK_ADD_SLOT) and a constant
      // campaignId, so keying on those two alone gives every Add-row click the
      // same key — and the second click of a back-to-back pair would be
      // silently swallowed as a double-click while the first was still in
      // flight. `scheduledAtIso` comes from `nextAddRowSlot`, which reads the
      // (already optimistically inserted) rows and returns a fresh time each
      // press, so consecutive adds get distinct keys and both land. A genuine
      // double-fire within one render still computes the same time, so it is
      // still de-duped — which is what this guard was actually for.
      const addKey = `${campaignId}:${slotIndex}:${pendingScope}:${scheduledAtIso}${dedupeSalt ? `:${dedupeSalt}` : ""}`;
      if (pendingAdds.has(addKey)) {
        return;
      }
      setPendingAdds((prev) => {
        const next = new Set(prev);
        next.add(addKey);
        return next;
      });

      const tempId = makeTempDraftId();
      const placeholder = buildOptimisticDraft({
        tempId,
        campaignId,
        scheduledAtIso,
        creativePhase,
      });

      // 1. Optimistic insert (immutable update — never mutate `posts`).
      //    Also mark this temp id as pending so polling refreshes preserve
      //    the placeholder row instead of dropping it (codex-review-1).
      pendingDraftRef.current.add(tempId);
      setPosts((prev) => [...prev, placeholder as ApiPost]);
      setKeepVisibleIds((prev) => new Set(prev).add(tempId));
      const forgetTemp = () =>
        setKeepVisibleIds((prev) => {
          const next = new Set(prev);
          next.delete(tempId);
          return next;
        });

      try {
        // 2. Persist the draft. The endpoint applies sensible defaults
        //    (NOT_STARTED creativePhase, empty description, null videoId)
        //    and enforces plan gating + campaign ownership.
        const res = await fetch("/api/posts/draft", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(campaignId ? { campaignId } : {}),
            scheduledAt: scheduledAtIso,
            creativePhase,
          }),
        });
        if (!res.ok) {
          // Surface the server's structured message when available so a
          // plan-gated user sees an actionable upgrade prompt instead of
          // a generic "couldn't add row".
          let body: unknown = null;
          try {
            body = await res.json();
          } catch {
            // Tolerate empty / non-JSON bodies.
          }
          pendingDraftRef.current.delete(tempId);
          setPosts((prev) =>
            rollbackOptimisticDraft(prev as OptimisticPost[], tempId) as ApiPost[],
          );
          forgetTemp();
          const serverMessage =
            body &&
            typeof body === "object" &&
            "error" in (body as Record<string, unknown>) &&
            typeof (body as { error: unknown }).error === "string" &&
            (body as { error: string }).error.trim()
              ? (body as { error: string }).error
              : "Couldn't add a video.";
          // ⛳ THE ONLY PLACE THE PANEL BELOW CAN BE RAISED. `setPlanRefusal`
          // was called with `null` and nothing else, so the persistent
          // refusal panel — the whole point of holding this as state — could
          // never render. A plan-gated or account-gated creator got the same
          // 4-second toast with nothing to press that the panel was built to
          // replace. Same decision function as the composer and the accounts
          // screen: a refusal that names no route still keeps its toast,
          // because a panel with no exit is a worse dead end.
          const action = planRefusalAction(body);
          if (action) setPlanRefusal({ message: serverMessage, action });
          else toast.error(serverMessage);
          return;
        }

        const realPost = await safeJson<ApiPost>(res);
        if (realPost === null) {
          throw new Error("Draft-post API returned an empty/invalid body");
        }
        // A row landed, so whatever the last refusal was, it no longer holds.
        setPlanRefusal(null);

        // 3. Replace the placeholder with the canonical server row. We
        //    swap-in-place (not append) so the table doesn't reorder
        //    around the user's cursor.
        setPosts((prev) =>
          reconcileOptimisticDraft(
            prev as OptimisticPost[],
            tempId,
            realPost as OptimisticPost,
          ) as ApiPost[],
        );
        // No longer pending — the row now has a real id and won't be
        // touched by the polling preservation pass.
        pendingDraftRef.current.delete(tempId);
        setKeepVisibleIds((prev) => {
          const next = new Set(prev);
          next.delete(tempId);
          next.add(realPost.id);
          return next;
        });

        // 4. Open the slide-out — ONLY if this call opted in (a row click).
        //    Every add-a-video affordance does not, so it stops here: the row
        //    is already committed, so not opening loses nothing, and the
        //    creator can press the button again immediately.
        if (openAfterCreate) {
          onRowClick(campaignId, scheduledAtIso.slice(0, 10), realPost.id, slotIndex);
        }
      } catch (err) {
        // Network error / unhandled — roll back. Always clean up the
        // pending set so a permanently-failed click doesn't leak a
        // ghost row through subsequent polls.
        pendingDraftRef.current.delete(tempId);
        setPosts((prev) =>
          rollbackOptimisticDraft(prev as OptimisticPost[], tempId) as ApiPost[],
        );
        forgetTemp();
        toast.error(
          err instanceof Error
            ? err.message
            : "Network error: couldn't add a video.",
        );
      } finally {
        // Always release the click guard — even on error paths — so the
        // user can immediately retry the same button.
        setPendingAdds((prev) => {
          if (!prev.has(addKey)) return prev;
          const next = new Set(prev);
          next.delete(addKey);
          return next;
        });
      }
    },
    [onRowClick, toast, pendingAdds],
  );

  // Keep the forward-ref pointer current so handleRowClick's closure can
  // invoke the latest createDraftPost without depending on its identity.
  useEffect(() => {
    createDraftRef.current = createDraftPost;
  }, [createDraftPost]);

  /**
   * "+ New row" inside a brand group → create a real DB-backed draft
   * row immediately (optimistic insert + POST /api/posts/draft), then
   * open the slideout in EDIT mode bound to that draft. Closing the
   * slideout without saving leaves the empty draft in place; editing
   * inside the slideout PATCHes /api/posts/[id] so changes persist.
   *
   * The orphan-draft filter has been relaxed so empty drafts stay
   * visible — the user manages their own queue via the row-level X.
   */
  const handleNewInBrand = useCallback(
    (
      campaignId: string,
      phase: CreativePhase = "NOT_STARTED",
      /** The bar's own pending scope — see `createDraftPost`'s `pendingScope`. */
      pendingScope: string = phase,
    ) => {
      // Same slot rule as the flat view's "Add row": the first LOCAL hour in
      // the creative window that no row occupies yet. A hard-coded 09:00
      // stacked every new row on a slot the daily fill had usually already
      // taken, and — because groups render soonest-first — dropped it at the
      // TOP of a group holding any future-dated row, which is the same
      // broken-position complaint the flat view had.
      const slot = nextAddRowSlot({
        today: format(new Date(), "yyyy-MM-dd"),
        scheduledAtIsos: posts.map((p) => p.scheduledAt),
      });
      // No `openAfterCreate` argument — "+ New video" is an ADD, so it takes
      // the `false` default and leaves the slide-out shut. This is the exact
      // call that used to inherit `true` and pop the panel open on every click.
      void createDraftRef.current(
        campaignId,
        slot.scheduledAt,
        QUICK_ADD_SLOT,
        phase,
        false,
        undefined,
        pendingScope,
      );
    },
    [posts],
  );

  /**
   * Which campaign an "Add row" click attaches to. Unambiguous-only (see
   * `seedCampaignIdForAddRow`) — with one campaign there is nothing to
   * choose, and attaching it is what makes the new row COUNT toward that
   * campaign's day so `ensureDailyRows` doesn't top the day back up to
   * `dailyVideos` and turn one click into two rows.
   */
  const addRowCampaignId = useMemo(
    () => seedCampaignIdForAddRow(campaigns),
    [campaigns],
  );

  /**
   * True while an Add-row draft POST for `campaignId` is in flight — the
   * button disables instead of looking inert on the debounced second click of
   * a double-click.
   *
   * ⚠️ A PREFIX MATCH, AND IT HAS TO BE. `createDraftPost` keys its in-flight
   * guard by `${campaignId}:${slotIndex}:${pendingScope}:${scheduledAtIso}` — the timestamp is
   * in there deliberately, so two back-to-back adds get distinct keys and both
   * land (see the long note on `addKey`). This used to be an exact
   * `pendingAdds.has(`${addRowCampaignId}:${QUICK_ADD_SLOT}`)`, a TWO-part key
   * that no three-part entry can ever equal, so the pending state never lit
   * for ANY creator — not just for those with several deals. The set only ever
   * holds the handful of adds actually outstanding, so scanning it is cheaper
   * than maintaining a second index.
   *
   * ⚠️ TAKES THE CAMPAIGN rather than reading one page-level id. Every
   * organize-section bar sends the campaign `unanimousCampaignId` derives from
   * THAT section's rows, and the pending state has to follow the same id or it
   * reports some other bar's state. The old page-level `addRowCampaignId` is
   * non-empty only when the creator has exactly one deal, so on a creator with
   * several it was wrong on nearly every section.
   *
   * ⚠️ AND TAKES THE BAR'S SCOPE (the phase, or `${phase}/${brand.key}` for a
   * deal group). The same deal has a group in every phase, so a campaign-only
   * prefix lit Teamily's bar in Filming when Teamily's Not started bar was
   * clicked. The "/" keeps a phase scope from prefix-matching a group scope.
   */
  const isAddPending = useCallback(
    (campaignId: string, pendingScope: string) => {
      const prefix = `${campaignId}:${QUICK_ADD_SLOT}:${pendingScope}:`;
      for (const key of pendingAdds) if (key.startsWith(prefix)) return true;
      return false;
    },
    [pendingAdds],
  );

  /**
   * "Add row" — the explicit, on-demand planner row. Same flow as
   * handleNewInBrand: real DB draft (POST /api/posts/draft) + slideout in
   * EDIT mode. The phase the user clicked is carried into the draft so the
   * row lands directly in that section instead of bouncing through
   * NOT_STARTED first.
   *
   * NOT bounded by `Campaign.dailyVideos`. That target drives
   * `lib/posts/ensure-daily-rows.ts`, which is a DEFICIT fill and stops at N
   * — there is no way to ask it for one more. This button is that ask, so a
   * creator on a 3/day campaign who wants a fourth row today gets one. The
   * target is a floor the system guarantees, not a ceiling the user is held
   * to.
   *
   * The slot comes from `nextAddRowSlot`, which skips any local hour a row
   * already occupies. That is what stops this doubling up with the daily
   * rows: on a 3/day campaign whose 09:00/13:00/17:00 rows already exist the
   * new row lands at 10:00, visibly, instead of stacking a second row on
   * 09:00 where it reads as nothing having happened.
   *
   * Every row it can create is REAL and persisted — main has no synthetic
   * client-side placeholder rows any more (they were replaced in #441) — so
   * a click can never produce an invisible row.
   */
  const handleAddToPhase = useCallback(
    (phase: CreativePhase) => {
      const args = deriveAddPostArgs(today);
      // `nextAddRowSlot` builds the timestamp through `placeholderScheduledAt`,
      // i.e. 09:00 LOCAL and not 09:00 UTC. See the handleRowClick note: a UTC
      // literal places the draft on the prior local day for far-western
      // timezones, so it would not count toward today at all.
      const slot = nextAddRowSlot({
        today: args.date,
        scheduledAtIsos: posts.map((p) => p.scheduledAt),
      });
      void createDraftRef.current(
        addRowCampaignId,
        slot.scheduledAt,
        args.slotIndex,
        phase,
        // Do NOT open the slide-out. Owner, 2026-08-10: "when u add a new ropw
        // it shpuldnt trigger the slideout the user should be able to add new
        // roles back to back". The row is committed either way; leaving it
        // closed is what makes a run of clicks lay out a week instead of a
        // click-close-click-close chore.
        false,
        // Only when the slot search was exhausted does the timestamp repeat,
        // and only then does the key need a per-press discriminator.
        slot.exhausted ? String(++addPressSeqRef.current) : undefined,
      );
    },
    [today, posts, addRowCampaignId],
  );


  if (isLoading || !layoutReady) {
    /* Loads INTO the planner's chrome, not in front of it. This used to be a
       bare 40vh centred loader, so the first paint after a load was: a tall
       empty plate, then the whole grid arriving at once — and with the empty
       state now being the grid itself (see the `planner-empty-grid` branch
       below), that plate was the last remaining "placeholder then planner"
       flash on this surface. Rendering the same column-header strip the loaded
       planner uses means the headers are already in place when the rows land;
       only the rows appear.

       Still the shared RippleLoader — there is no second spinner here, and
       `animate-spin` is banned repo-wide (__tests__/design/no-animate-spin). */
    return (
      <div className="space-y-4" data-testid="planner-loading">
        <div className="pl-5 pb-2">
          <PlannerColumnHeaders />
        </div>
        <div className="relative flex h-[32vh] items-center justify-center">
          <RippleLoader variant="drop" className="absolute" />
          <span className="sr-only">Loading your planner</span>
        </div>
      </div>
    );
  }

  return (
    <PlannerDragEnabledContext.Provider value={true}>
    <DndContext
      sensors={activeSensors}
      collisionDetection={dealAwareCollision}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        setActiveId(null);
        setActiveOverPhase(null);
        setActiveDealId(null);
        setDealOverId(null);
      }}
    >
    <div className="space-y-4">
      {/* ⛳ A PLAN REFUSAL IS A WALL, NOT A TOAST. Held above the toolbar so it
          outlives the 4 seconds a toast got, and carrying the route the server
          named (`nextHref`) or the upgrade path `upgradeRequired` implies. */}
      {planRefusal && (
        <PlanRefusalNotice
          testId="planner-plan-refusal"
          title={planRefusal.message}
          action={planRefusal.action}
        />
      )}
      {/* One toolbar line: search · [group & sort & view ▾] · count. */}
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        {/* Full-width on its own line below sm. As a flex-1 sibling it lost
            the width race against the view switch and the two selects and
            collapsed to zero — an invisible search box, not a narrow one. */}
        <div className="relative order-last w-full min-w-0 sm:order-none sm:w-auto sm:flex-1 sm:max-w-xs">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-themed-dim" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search posts…"
            aria-label="Search posts or brands"
            className="w-full min-h-11 sm:min-h-0 pl-8 pr-2.5 py-1.5 rounded-md bg-[var(--input-bg)] border border-[var(--input-border)] text-[13px] text-themed placeholder:text-themed-dim focus:outline-none focus:border-[var(--color-primary)] focus:ring-1 focus:ring-[var(--color-primary)] transition-colors"
          />
        </div>
        {/* Figure readout — micro caps, tabular numerals. */}
        <div className="ml-auto text-[11px] font-semibold uppercase tracking-[0.14em] nums text-themed-dim whitespace-nowrap">
          {totalVisiblePosts} posts
          {hiddenPostCount > 0 && (
            <span
              className="ml-1 text-themed-muted"
              title="This board is at its display limit. Older finished posts are hidden; everything still in production is shown."
            >
              · {hiddenPostCount} older hidden
            </span>
          )}
        </div>
        {/* ── Group & sort: ONE compact custom menu, not two native selects ──
            Owner 2026-08-02: "combine these two things and make it compact,
            have a custom selector menu component instead of the native
            dropdowns". `PlannerViewMenu` owns the shared Radix dropdown-menu
            markup (components/shadcn/dropdown-menu) — roles, roving-focus
            keyboard model, Escape/outside-click and portalling for free.

            The View section that later joined it (List/Calendar, then Board)
            is GONE since 2026-11-14: the views are tabs on the page (owner:
            "The calendar and the board view should show up in this navbar.
            It shouldn't be hidden Then remove it from the organizing orgnaize
            button"). This menu is List-only and is the LAST control on the
            row; the count sits to its left.

            BEHAVIOUR IS UNCHANGED for Group/Sort: still two independent radio
            groups writing through the SAME `handleGroupModeChange` /
            `handleSortModeChange` callbacks, so both localStorage keys
            (`planner:groupMode`, `planner:sortMode`) and the
            `groupMode === "none"` flat discriminator the drag-order code
            branches on behave exactly as before. */}
        <div className="flex min-w-0 items-center">
          <PlannerViewMenu
            groupMode={groupMode}
            onGroupModeChange={handleGroupModeChange}
            sortMode={sortMode}
            onSortModeChange={handleSortModeChange}
          />
        </div>
      </div>

      {query.trim() && sections.length === 0 && (
        <EmptyState
          icon={Inbox}
          title="No matches"
          description="No posts match your search."
        />
      )}

      {/* ── FLAT (default): light date headings over one ungrouped list ── */}
      {groupMode === "none" &&
        dateSections.map((section) => {
          const deviated = deviations.has(dateSectionKey(section.key));
          const expanded = section.defaultCollapsed ? deviated : !deviated;
          /* ⚠️ ONE binding, read by BOTH `isPending` and `onAdd` below. The
             pending lookup and the draft POST must never be able to name two
             different deals — that drift is the bug this fixes, and computing
             the id twice is exactly how it came back. */
          const sectionCampaignId =
            unanimousCampaignId(section.posts) || addRowCampaignId;
          return (
            <DateSection
              key={section.key}
              section={section}
              expanded={expanded}
              onToggle={() => toggleDateSection(section.key)}
              sortableIds={dndIdsByDateSection.get(section.key) ?? []}
            >
              {section.posts.map((post) => (
                <SortableRow
                  key={post.id}
                  post={post as ApiPost}
                  onClick={() => handleRowClick(post as ApiPost)}
                  isPending={pendingPhase.has(post.id)}
                  onPhaseChange={(next) => handlePhaseChange(post.id, next)}
                  onScheduleChange={(next) =>
                    handleInlineReschedule(post.id, next)
                  }
                  onFootageUpdate={(patch) =>
                    handleFootageUpdate(post.id, patch)
                  }
                  brandColor={campaignColorFor(post.campaignId)}
                  campaignName={campaignNameFor(post.campaignId)}
                  rowBoosted={rowBoostedFor(post)}
                  brandId={campaignBrandIdFor(post.campaignId)}
                  campaign={campaignFor(post.campaignId)}
                  isPlaceholder={isPlaceholderRow(post.id)}
                  onDeleteRequest={() =>
                    handleRowDeleteRequest(post as ApiPost)
                  }
                />
              ))}

              {/* ── "ADD ROW", RESTORED IN THE FLAT VIEW ──────────────────
                  Owner, 2026-08-09: "on the planner page what happened to
                  add row button ... it was there in previous versions of
                  ripple". He was right, and nothing was missing from the
                  wiring: handleAddToPhase → optimistic row → POST
                  /api/posts/draft has always been here, and so has
                  EmptyStatusRow. Both were rendered ONLY inside the
                  `groupMode === "phase"` branch below, and "none" (flat,
                  date-grouped) is the DEFAULT group mode — so a creator who
                  never opened the grouping menu had no way to add a planner
                  row at all.

                  It sits under the rows it adds to, not in the toolbar: the
                  section IS the answer to "where will this land?".

                  Not on `posted`: that section is the published archive.
                  Offering "add row" under it would imply you can schedule
                  into the past, and the row would jump to another section
                  immediately anyway (sections derive from scheduledAt, and a
                  new row is dated today or later). */}
              {section.key !== "posted" && (
                <EmptyStatusRow
                  phase="NOT_STARTED"
                  variant="footer"
                  section={{ key: section.key, label: section.label }}
                  isPending={isAddPending(sectionCampaignId, `flat/${section.key}`)}
                  /* Seeded from THIS date's rows. A date section routinely
                     mixes deals, and when it does `unanimousCampaignId`
                     returns "" and the row gets none — see its docblock.
                     `addRowCampaignId` is the fallback and not a guess: it is
                     non-empty only when the creator has exactly one campaign,
                     in which case there was never a second answer. */
                  onAdd={() =>
                    handleNewInBrand(
                      sectionCampaignId,
                      "NOT_STARTED",
                      `flat/${section.key}`,
                    )
                  }
                />
              )}
            </DateSection>
          );
        })}

      {/* The load FAILED and we have nothing on screen. Distinct from an empty
          planner and it must stay distinct: telling someone with 5,000 posts
          that they have none is worse than telling them the request broke,
          because it invites them to start re-creating work that already
          exists. Only shown when there is genuinely nothing to render —
          rows already on screen survive a blip and the next poll recovers. */}
      {loadFailed && posts.length === 0 && (
        <div data-testid="planner-load-failed">
          <EmptyState
            icon={AlertTriangle}
            title="Couldn't load your planner"
            description="This is a loading problem, not an empty planner. Your posts are safe. Retry, and if it keeps failing the server is returning an error."
          />
          <div className="mt-4 flex justify-center">
            <button
              type="button"
              onClick={() => void fetchData()}
              className="glass-button-primary px-3 py-2 text-body-sm font-medium"
            >
              Try again
            </button>
          </div>
        </div>
      )}

      {/* ⚠️ The opening of this branch — the negated load flag, the group-mode
          check and the brace — is matched as a LITERAL, on ONE LINE, by
          components/posts/__tests__/planner-load-failure-not-empty.test.ts,
          which also uses it as the end marker when it slices the failed-load
          branch above. Do not reflow those terms across lines: the guard stops
          finding the branch it guards, and it fails pointing at itself rather
          than at whatever broke. (The literal is deliberately not repeated in
          this comment — two copies would make that slice end here instead.) */}
      {!loadFailed && groupMode === "none" &&
        /* The condition is "no UPCOMING section", NOT "no sections at all"
           (#1281). buildDateSections drops empty buckets, and `posted` is
           deliberately denied a footer — you cannot schedule into the past. So
           a creator whose posts have ALL been published rendered exactly one
           section, `posted`, with no footer on it and no empty-state below it:
           no way to add a row anywhere on the page. Reported 2026-08-09 with
           126 posted and nothing upcoming. */
        !dateSections.some((s) => s.key !== "posted") &&
        !query.trim() && (
        /* ── AN EMPTY PLANNER IS STILL A PLANNER ────────────────────────────
           Owner 2026-08, verbatim: "for nothing scheduled yet i dont want a
           placeholder i just want the people to see the post planner empty and
           ready to add more rows."

           This branch used to render `ui/EmptyState` — the display surface,
           graticule and signal band — as a poster moment. That put a marketing
           plate IN FRONT OF the planner: a new creator's first look at the tool
           was an advert for it rather than the thing itself, and the grid they
           were about to fill in was nowhere on screen.

           So the empty state is now the planner's OWN chrome, rendered empty:
           the same "Up next" section heading a populated planner opens with,
           the same `PlannerColumnHeaders` strip `BrandTable` uses, and the same
           `EmptyStatusRow` quick-add that every populated section carries in
           its footer. Nothing here is a second, empty-only affordance — every
           piece is the real one, which is the point: what you see empty is
           exactly what you get once it fills.

           The entry point is NOT removed, only folded in: the quick-add is a
           BUTTON wired to POST /api/posts/draft (`handleAddToPhase`), so it
           creates the first row in place rather than linking away.

           "Up next" is read from PLANNER_DATE_SECTION_LABELS rather than
           re-typed, because that is genuinely where the row this button creates
           lands (a new draft is scheduled ahead — see placeholderScheduledAt).

           ⚠️ Guarded by __tests__/components/EmptyStatusRow.test.ts and
           components/posts/__tests__/planner-load-failure-not-empty.test.ts,
           which slice this file from the `planner-empty-grid` test id. */
        <section
          data-testid="planner-empty-grid"
          aria-labelledby="planner-empty-section"
        >
          {/* Deliberately NOT a <button>: the real DateSection heading is a
              collapse toggle, and a toggle over zero rows is a control that
              does nothing. Same type, same rhythm, same hairline rule — minus
              the affordance that would lie. */}
          <div
            id="planner-empty-section"
            className="w-full flex items-center gap-2 py-2 px-1 -mx-1"
          >
            {/* Holds the 3.5 chevron's width so the label sits on the same
                x-position it will once there are rows to collapse. */}
            <span className="w-3.5 shrink-0" aria-hidden />
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
              {PLANNER_DATE_SECTION_LABELS.upNext}
            </span>
            <span className="text-micro nums text-themed-dim">0</span>
            <div className="flex-1 h-px bg-[var(--hairline)] ml-1" />
          </div>

          {/* pl-5 matches DateSection's expanded body, so the headers and the
              add-row sit exactly where real rows will. */}
          <div className="pl-5 pb-2 space-y-2">
            <PlannerColumnHeaders />
            <EmptyStatusRow
              phase="NOT_STARTED"
              variant="empty"
              section={{ key: "empty", label: "planner" }}
              /* `handleAddToPhase` sends `addRowCampaignId`, so that is the
                 deal this bar's pending state belongs to. */
              isPending={isAddPending(addRowCampaignId, "NOT_STARTED")}
              onAdd={() => handleAddToPhase("NOT_STARTED")}
            />
          </div>
        </section>
      )}

      {/* ── PHASE grouping (opt-in): the original two-level view ───────── */}
      {groupMode === "phase" &&
        sections.map((phaseGroup) => {
        const expanded = isPhaseExpanded(phaseGroup.phase, deviations);
        const isDropHighlight = activeOverPhase === phaseGroup.phase && activeId !== null;
        const sortableIds = dndIdsByPhase.get(phaseGroup.phase) ?? [];

        return (
          <PhaseSection
            key={phaseGroup.phase}
            phase={phaseGroup.phase}
            totalPosts={phaseGroup.totalPosts}
            expanded={expanded}
            isDropHighlight={isDropHighlight}
            onToggle={() => handleTogglePhase(phaseGroup.phase)}
            sortableIds={sortableIds}
          >
            {phaseGroup.isEmpty ? (
              <EmptyStatusRow
                phase={phaseGroup.phase}
                variant="empty"
                /* `handleAddToPhase` sends `addRowCampaignId` — same deal. */
                isPending={isAddPending(addRowCampaignId, phaseGroup.phase)}
                onAdd={() => handleAddToPhase(phaseGroup.phase)}
              />
            ) : (
              <>
                {phaseGroup.brandGroups.map((brand) => {
                  /* ⚠️ ONE binding for this group's add bar `isPending` AND
                     its `onAdd` — see the identical note in the flat view
                     above. Seeded from THIS deal group's rows.

                     A brand group holding TWO of the brand's deals resolves
                     to none, never to a pick (a row on the wrong deal is worse
                     than one on none — see `unanimousCampaignId`). That row
                     lands in the no-deal group; accepted, not a bug.

                     The no-deal group takes NO `addRowCampaignId` fallback:
                     on a one-deal creator it would put the row on that deal,
                     so it would land in the deal's group, not the one clicked.
                     The fallback can only ever fire for that group (a deal
                     group is unanimous, and a mixed one means 2+ deals, when
                     the fallback is "" anyway). */
                  const groupCampaignId =
                    brand.key === brandGroupKey(null)
                      ? ""
                      : unanimousCampaignId(brand.posts) || addRowCampaignId;
                  // "/" so a phase-only scope can never prefix-match it.
                  const groupPendingScope = `${phaseGroup.phase}/${brand.key}`;
                  return (
                  <BrandTable
                    key={brand.key}
                    phase={phaseGroup.phase}
                    brand={brand}
                    dndId={dealDndId(phaseGroup.phase, brand.key)}
                    dropEdge={
                      activeDealId && dealOverId === dealDndId(phaseGroup.phase, brand.key)
                        ? dropEdgeFor(
                            phaseGroup.brandGroups.map((b) => b.key),
                            parseDealDndId(activeDealId)?.key ?? "",
                            brand.key,
                          )
                        : null
                    }
                    onMoveStep={(step) =>
                      handleDealMoveStep(phaseGroup.phase, brand.key, step)
                    }
                    expanded={isBrandExpanded(
                      phaseGroup.phase,
                      brand.key,
                      deviations,
                    )}
                    onToggle={() =>
                      handleToggleBrand(phaseGroup.phase, brand.key)
                    }
                    onRowClick={handleRowClick}
                    onPhaseChange={handlePhaseChange}
                    onScheduleChange={handleInlineReschedule}
                    onFootageUpdate={handleFootageUpdate}
                    pendingPhase={pendingPhase}
                    onDeleteRequest={handleRowDeleteRequest}
                    campaignNameFor={campaignNameFor}
                    rowBoostedFor={rowBoostedFor}
                    campaignBrandIdFor={campaignBrandIdFor}
                    campaignFor={campaignFor}
                    isShowAll={isShowAll(phaseGroup.phase, brand.key, showAllSet)}
                    keepVisible={keepVisibleIds}
                    onToggleShowAll={() =>
                      handleToggleShowAll(phaseGroup.phase, brand.key)
                    }
                    addPending={isAddPending(groupCampaignId, groupPendingScope)}
                    onAdd={() =>
                      handleNewInBrand(
                        groupCampaignId,
                        phaseGroup.phase,
                        groupPendingScope,
                      )
                    }
                  />
                  );
                })}
                {/* No section-level bar after the groups: every deal group
                    ends with its own (see BrandTable). A section bar here
                    would sit right under the last group's bar. */}
              </>
            )}
          </PhaseSection>
        );
      })}
    </div>

    {/* FIX 4 — DragOverlay: faded clone follows the cursor while the
        original snaps back into place via the sortable transform. */}
    <DragOverlay dropAnimation={null}>
      {activeDealId ? (
        <DealDragGhost
          label={(() => {
            const d = parseDealDndId(activeDealId);
            return (
              sections
                .find((s) => s.phase === d?.section)
                ?.brandGroups.find((b) => b.key === d?.key)?.label ?? ""
            );
          })()}
        />
      ) : activePost ? (
        <DragGhost
          title={
            isPlaceholderRow(activePost.id)
              ? "Click to fill slot"
              : rowTitle(activePost)
          }
        />
      ) : null}
    </DragOverlay>

    {/* Deferred-delete undo popup — stacks, most recent on top; Cmd+Z /
        Ctrl+Z (wired in usePlannerDeferredDelete) undoes the most recent. */}
    <PlannerUndoSnackbar
      pending={pendingDeletes}
      onUndo={undoDelete}
      durationMs={PLANNER_UNDO_MS}
    />
    </DndContext>
    </PlannerDragEnabledContext.Provider>
  );
}

// ─── FIX 4 — Phase section wrapper (droppable + sortable context) ─────────

interface PhaseSectionProps {
  readonly phase: CreativePhase;
  readonly totalPosts: number;
  readonly expanded: boolean;
  readonly isDropHighlight: boolean;
  readonly onToggle: () => void;
  readonly sortableIds: ReadonlyArray<string>;
  readonly children: React.ReactNode;
}

function PhaseSection({
  phase,
  totalPosts,
  expanded,
  isDropHighlight,
  onToggle,
  sortableIds,
  children,
}: PhaseSectionProps) {
  const pill = PHASE_PILL_STYLES[phase];
  // Phase header is itself a droppable so a user can drop AT the
  // section level (e.g. on an empty phase or to "append to top").
  const { setNodeRef } = useDroppable({ id: `phase-drop:${phase}` });

  return (
    <section
      aria-labelledby={`phase-${phase}`}
      ref={setNodeRef}
      /* Drop target = the selection language: `--sel` tint plus a 1px accent
         edge. No ring-offset halo — depth here is a border, not a glow. */
      className={`transition-colors duration-state ease-state ${
        isDropHighlight
          ? "ring-2 ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] ring-offset-2 ring-offset-transparent bg-[color-mix(in_srgb,var(--color-primary)_4%,transparent)]]"
          : ""
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        className="group w-full flex items-center gap-2 py-2 hover:bg-[var(--surface-hover)] rounded-lg px-1 -mx-1 transition-colors"
        aria-expanded={expanded}
        aria-controls={`phase-content-${phase}`}
        id={`phase-${phase}`}
      >
        <motion.span
          animate={{ rotate: expanded ? 90 : 0 }}
          transition={{ type: "spring", stiffness: 400, damping: 25 }}
          className="text-themed-muted"
        >
          <ChevronRight className="w-4 h-4" />
        </motion.span>
        {/* Tag, not pill: 2px radius (the <24px-tall exception), 1px
            current-colour border, transparent fill. `pill.className` still
            supplies the per-phase tint — see the report note about
            lib/planner/creative-phase.ts sitting outside Tailwind's content
            globs. */}
        <span
          className={`inline-flex items-center px-2 py-0.5 rounded-sm text-micro ${pill.className}`}
        >
          {pill.label}
        </span>
        <span className="text-micro nums text-themed-dim">
          {totalPosts} {totalPosts === 1 ? "post" : "posts"}
        </span>
        <div className="flex-1 h-px bg-[var(--surface-secondary)] ml-2" />
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            id={`phase-content-${phase}`}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="overflow-hidden"
          >
            {/* Inter-group rhythm. `space-y-4` put 16px between the end of
                one brand group (its "+ New row" line) and the next group's
                chip, and with six or seven groups in a status that repeated
                band is what stopped the planner reading as a dense table
                (owner, 2026-08-20: "in organzied view, theres weird gaps
                between the table rows"). The ROWS are untouched — the 44px
                row is a standing ruling — this only tightens the space
                AROUND the groups. */}
            <div className="pl-5 py-1 space-y-1.5">
              <SortableContext
                items={sortableIds as string[]}
                strategy={verticalListSortingStrategy}
              >
                {children}
              </SortableContext>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

// ─── Flat date section (droppable + sortable context) ─────────────────────

interface DateSectionProps {
  readonly section: PlannerDateSection;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly sortableIds: ReadonlyArray<string>;
  readonly children: React.ReactNode;
}

/**
 * A LIGHT heading over a flat run of rows — "UP NEXT", "THIS WEEK",
 * "POSTED (139) ▾ expand". Deliberately quieter than `PhaseSection`'s coloured
 * status pill: these are signposts in a chronological list, not a taxonomy the
 * user has to learn.
 */
function DateSection({
  section,
  expanded,
  onToggle,
  sortableIds,
  children,
}: DateSectionProps) {
  return (
    <section aria-labelledby={`date-section-${section.key}`}>
      <button
        type="button"
        onClick={onToggle}
        className="group w-full flex items-center gap-2 py-2 px-1 -mx-1 rounded-lg hover:bg-[var(--surface-hover)] transition-colors"
        aria-expanded={expanded}
        aria-controls={`date-section-content-${section.key}`}
        id={`date-section-${section.key}`}
      >
        <motion.span
          animate={{ rotate: expanded ? 90 : 0 }}
          transition={{ type: "spring", stiffness: 400, damping: 25 }}
          className="text-themed-dim"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </motion.span>
        <span className="text-[11px] font-medium uppercase tracking-wider text-themed-muted">
          {section.label}
        </span>
        <span className="text-micro nums text-themed-dim">
          {section.totalPosts}
        </span>
        <div className="flex-1 h-px bg-[var(--glass-border)] ml-1" />
        {!expanded && (
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim group-hover:text-themed-muted">
            Expand
          </span>
        )}
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            id={`date-section-content-${section.key}`}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="pl-5 pb-1">
              <SortableContext
                items={sortableIds as string[]}
                strategy={verticalListSortingStrategy}
              >
                {children}
              </SortableContext>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

// ─── FIX 4 — DragOverlay ghost ────────────────────────────────────────────

function DragGhost({ title }: { title: string }) {
  return (
    <div className="px-2.5 py-2 rounded-md bg-[var(--surface-secondary)] border border-themed overlay-shadow opacity-95 max-w-md">
      <div className="flex items-center gap-2 text-themed text-sm font-medium truncate">
        <GripVertical className="w-3.5 h-3.5 text-themed-dim shrink-0" />
        <span className="truncate">{title}</span>
      </div>
    </div>
  );
}

interface BrandTableProps {
  phase: CreativePhase;
  brand: BrandGroup;
  /** dnd-kit id of this deal group (`deal:<phase>:<key>`). View-only drag. */
  dndId: string;
  /** Where a deal being dragged over this group would land; null otherwise. */
  dropEdge: "before" | "after" | null;
  /** Keyboard reorder from the header grip (ArrowUp / ArrowDown). */
  onMoveStep: (step: -1 | 1) => void;
  expanded: boolean;
  onToggle: () => void;
  onRowClick: (post: ApiPost) => void;
  onPhaseChange: (postId: string, next: CreativePhase) => void;
  /** Inline reschedule from a row's DATE cell (local `YYYY-MM-DDTHH:MM`). */
  onScheduleChange: (postId: string, nextLocalValue: string) => void;
  onFootageUpdate: (postId: string, patch: { creativePhase: string; editorState?: string; footageApprovedAt?: string | null }) => void;
  /** Same campaign-name lookup the flat view uses — a brand can hold several
   *  campaigns, so the group header's `brand.label` alone doesn't say which. */
  campaignNameFor: (campaignId: string | null | undefined) => string | null;
  /** ⛳ Boosted lookup. A brand group can hold a MIX of boosted and normal
   *  deals AND a mix of rails inside ONE deal, so this is resolved per row
   *  from the row's own stamped rail, never on the group or the deal. */
  rowBoostedFor: (post: RowRailSource) => boolean;
  /** Campaign org lookup — scopes the row's send-clips gate. */
  campaignBrandIdFor: (campaignId: string | null | undefined) => string | null;
  /** Campaign lookup for the row's approval gate (its change-time floor). */
  campaignFor: (campaignId: string | null | undefined) => ApiCampaign | null | undefined;
  pendingPhase: ReadonlyMap<string, CreativePhase>;
  /** FIX 2 — row-level X icon → request delete (placeholder/dialog/optimistic). */
  onDeleteRequest: (post: ApiPost) => void;
  /** FIX 3 — true when the user has clicked "Show all (N)". */
  isShowAll: boolean;
  /** FIX 3 — toggle the "Show all" expansion for this brand. */
  onToggleShowAll: () => void;
  /** Rows added this session: never hidden by "Show less" (sliceBrandPosts). */
  keepVisible: ReadonlySet<string>;
  /** True while THIS group's "Add video" draft POST is in flight. */
  addPending: boolean;
  /** "Add video" in this group: a draft in this group's phase and deal. */
  onAdd: () => void;
}

function BrandTable({
  phase,
  brand,
  dndId,
  dropEdge,
  onMoveStep,
  expanded,
  onToggle,
  onRowClick,
  onPhaseChange,
  onScheduleChange,
  onFootageUpdate,
  campaignNameFor,
  rowBoostedFor,
  campaignBrandIdFor,
  campaignFor,
  pendingPhase,
  onDeleteRequest,
  isShowAll: isShowAllProp,
  onToggleShowAll,
  keepVisible,
  addPending,
  onAdd,
}: BrandTableProps) {
  const dealDrag = useDealGroupDrag(dndId);
  // The add bar's spoken name. `brand.label` is lower-cased (it is also a
  // grouping key; the header upper-cases it in CSS), so read the deal's own
  // casing the same way `brandLabelForCampaign` does.
  const groupCampaign = campaignFor(brand.posts.find((p) => p.campaignId)?.campaignId);
  const spokenBrandLabel =
    groupCampaign?.brand?.brandName?.trim() ||
    groupCampaign?.name?.trim() ||
    "Uncategorized";
  return (
    <div
      ref={dealDrag.groupRef}
      data-testid="planner-deal-group"
      data-deal-key={brand.key}
      className={`relative ${dealDrag.isDragging ? "opacity-40" : ""}`}
    >
      {dropEdge && <DealDropLine edge={dropEdge} />}
      {/* The header is the drag source (pointer: anywhere on it, 6px to
          start, so a plain click still collapses). The grip is the row
          grip's look plus the keyboard path. */}
      <div
        ref={dealDrag.headerRef}
        onPointerDown={dealDrag.onPointerDown}
        className="group relative mb-1.5 flex w-fit"
      >
      <DealGroupGrip label={brand.label} onMoveStep={onMoveStep} />
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="group flex items-center gap-2 hover:bg-[var(--surface-hover)] rounded-md px-1 -mx-1 py-0.5 transition-colors"
      >
        <motion.span
          animate={{ rotate: expanded ? 90 : 0 }}
          transition={{ type: "spring", stiffness: 400, damping: 25 }}
          className="text-themed-dim"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </motion.span>
        {/* Brand identity keeps its own colour (data, not palette): a 7px
            square mark in the brand hue plus a micro-caps label. */}
        <span
          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-sm text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
          style={{ backgroundColor: `${brand.color}1A` }}
        >
          <span
            className="w-[7px] h-[7px] shrink-0"
            style={{ backgroundColor: brand.color }}
          />
          {brand.label}
        </span>
        <span className="text-micro nums text-themed-dim">{brand.posts.length}</span>
      </button>
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="space-y-2">
              {/* Column headers — match the per-row block grid so labels line
                  up over their cells. Shared with the EMPTY planner via
                  components/posts/PlannerColumnHeaders so the two can never
                  drift into labelling different columns. */}
              <PlannerColumnHeaders />

              {(() => {
                // FIX 3 — slice to first ROW_LIMIT_PER_BRAND real rows
                // unless the user has clicked "Show all". Placeholders
                // always render and are excluded from the count.
                const slice = sliceBrandPosts({
                  posts: brand.posts,
                  isShowAll: isShowAllProp,
                  keepVisible,
                });
                return slice.visible.map((post) => (
                  <SortableRow
                    key={post.id}
                    post={post as ApiPost}
                    onClick={() => onRowClick(post as ApiPost)}
                    isPending={pendingPhase.has(post.id)}
                    onPhaseChange={(next) => onPhaseChange(post.id, next)}
                    onScheduleChange={(next) => onScheduleChange(post.id, next)}
                    onFootageUpdate={(patch) => onFootageUpdate(post.id, patch)}
                    brandColor={brand.color}
                    campaignName={campaignNameFor(post.campaignId)}
                    rowBoosted={rowBoostedFor(post)}
                    brandId={campaignBrandIdFor(post.campaignId)}
                    campaign={campaignFor(post.campaignId)}
                    isPlaceholder={isPlaceholderRow(post.id)}
                    onDeleteRequest={() => onDeleteRequest(post as ApiPost)}
                  />
                ));
              })()}

              {/* FIX 3 — "Show all (N)" / "Show less" footer. Renders
                  only when the brand has more than ROW_LIMIT_PER_BRAND
                  real rows. Placeholders are excluded from the count. */}
              {(() => {
                const slice = sliceBrandPosts({
                  posts: brand.posts,
                  isShowAll: isShowAllProp,
                  keepVisible,
                });
                if (!slice.showLink) return null;
                return (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleShowAll();
                    }}
                    aria-expanded={isShowAllProp}
                    className="w-full flex min-h-11 sm:min-h-0 items-center justify-center gap-1.5 px-2.5 py-1.5 text-[12px] text-themed-dim hover:text-[var(--link)] hover:bg-[var(--surface-hover)] transition-colors rounded-md"
                  >
                    {isShowAllProp
                      ? "Show less"
                      : `Show all (${slice.realCount})`}
                  </button>
                );
              })()}

              {/* ── EVERY DEAL GROUP ENDS WITH ITS OWN ADD BAR ─────────────
                  Owner, 2026-10-23: "there should be add new vid button for
                  every category there isnt one for teamily". This SUPERSEDES
                  the 2026-08-23 "one bar per section" reading: with the bar at
                  the section's foot, only the LAST deal group in a section had
                  one, and every group above it (Teamily) had none.

                  Kept from 2026-08-23: the BIGGER footer variant, and the same
                  standard in every organize view — the flat view already ends
                  each date section with its bar. Placed after the rows and
                  after Show all / Show less, in both of its states; it lives in
                  the group's body, so a collapsed group shows none.

                  The test id carries the group key: a phase section holds one
                  bar per group, so a phase-only id would repeat. */}
              <EmptyStatusRow
                phase={phase}
                variant="footer"
                section={{
                  key: `${phase}-${brand.key}`,
                  label: `${spokenBrandLabel} ${PHASE_PILL_STYLES[phase].label}`,
                }}
                isPending={addPending}
                onAdd={onAdd}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

interface RowProps {
  readonly post: ApiPost;
  readonly onClick: () => void;
  readonly isPending: boolean;
  readonly onPhaseChange: (next: CreativePhase) => void;
  /**
   * Inline reschedule from the DATE cell. Receives a `YYYY-MM-DDTHH:MM` LOCAL
   * value (what `DateTimePicker` emits); the table converts it to an ISO
   * instant before it reaches the API.
   */
  readonly onScheduleChange: (nextLocalValue: string) => void;
  readonly onFootageUpdate: (patch: { creativePhase: string; editorState?: string; footageApprovedAt?: string | null }) => void;
  /** Brand color drives the left edge accent on each block-card row. */
  readonly brandColor: string;
  /**
   * Campaign name for the row (owner, 2026-08-12: colour alone isn't
   * identity). Null for a placeholder / campaign-less row — renders nothing.
   */
  readonly campaignName: string | null;
  /** The post's campaign org — scopes the row's send-clips gate. */
  readonly brandId?: string | null;
  /**
   * The post's campaign as the board loaded it: null = no campaign, undefined
   * = not on the board. Its approval gate decides whether a new time re-holds
   * a FAILED Boosted row, and so the calendar's floor.
   */
  readonly campaign?: ApiCampaign | null;
  /**
   * ⛳ IS THIS ROW BOOSTED? (owner, 2026-08-14 — "the boosted ones should look
   * different"). Renders `BoostedMark` beside the campaign tag and tints the
   * row. The ROW'S resolved rail, not its deal's fulfilment: see
   * `rowBoostedFor`.
   */
  readonly rowBoosted: boolean;
  /**
   * Synthetic placeholder row generated from a campaign's dailyVideos
   * quota — not a real ScheduledPost. Renders with a muted, dashed-border
   * card so the user sees it's a slot to fill, not an existing draft.
   */
  readonly isPlaceholder?: boolean;
  /** FIX 2 — request delete via the row-level X icon. */
  readonly onDeleteRequest: () => void;
  /**
   * "Drive fills your plan": true when the row's campaign has an ACTIVE
   * Drive watch folder, so the "Awaiting video" chip can explain that the
   * slot fills automatically from Drive.
   */
}

/**
 * The batches to POST to /api/posts/rebalance-sort-order, minus every in-flight
 * "Add video" row (`temp:` id). That row keeps its optimistic client slot, but
 * the server has no such id, and one in a batch 403s the whole batch. The
 * server's section does not hold it either, so the full-section check still
 * passes. A batch left empty is dropped (the endpoint rejects an empty one).
 */
function persistableSections<S extends { readonly rows: ReadonlyArray<{ readonly id: string }> }>(
  sections: ReadonlyArray<S>,
): S[] {
  return sections
    .map((s) => ({ ...s, rows: s.rows.filter((r) => !isOptimisticDraft(r.id)) }))
    .filter((s) => s.rows.length > 0);
}

/**
 * FIX 4 — Sortable wrapper for `Row`. Each real post becomes a dnd-kit
 * sortable; placeholders skip useSortable so they remain in place and
 * can't be dragged or accept drops.
 */
function SortableRow(props: RowProps) {
  // Placeholders aren't reorderable — render the plain Row directly so
  // dnd-kit doesn't attach listeners.
  if (props.isPlaceholder) {
    return <Row {...props} dragAttrs={null} dragListeners={null} dragRef={null} isDragging={false} dragEnabled={false} />;
  }
  return <SortableRowInner {...props} />;
}

// Whether a row presents as draggable (grab cursor / grip / sortable ARIA).
// Now always true for REAL rows in every sort mode — grabbing a row in a date
// sort auto-switches to custom order (handleDragStart). Placeholder rows still
// pass dragEnabled={false} directly. Provided at the DndContext.
const PlannerDragEnabledContext = createContext(true);

function SortableRowInner(props: RowProps) {
  // An "Add video" row whose POST is still in flight has no server id: it is
  // neither draggable nor a drop target until it reconciles. It stays a
  // (disabled) sortable so dnd-kit still measures it and shifts rows round it.
  const dragEnabled =
    useContext(PlannerDragEnabledContext) && !isOptimisticDraft(props.post.id);
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: props.post.id, disabled: !dragEnabled });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    // Hide the original during drag — the DragOverlay renders the
    // ghost. Without this, dnd-kit's slot stays visible and competes
    // with the overlay, which looks janky.
    opacity: isDragging ? 0.4 : 1,
  };

  return (
    <div ref={setNodeRef} style={style}>
      <Row
        {...props}
        dragAttrs={dragEnabled ? (attributes as unknown as Record<string, unknown>) : null}
        dragListeners={dragEnabled ? ((listeners as unknown as Record<string, unknown>) ?? null) : null}
        dragRef={null}
        isDragging={isDragging}
        dragEnabled={dragEnabled}
      />
    </div>
  );
}

interface RowRenderProps extends RowProps {
  readonly dragAttrs: Record<string, unknown> | null;
  readonly dragListeners: Record<string, unknown> | null;
  readonly dragRef: ((node: HTMLElement | null) => void) | null;
  readonly isDragging: boolean;
  /** True only in Custom-order mode — gates the drag affordance (cursor/grip). */
  readonly dragEnabled: boolean;
}

function Row({
  post,
  onClick,
  isPending,
  onPhaseChange,
  onScheduleChange,
  onFootageUpdate,
  brandColor,
  campaignName,
  rowBoosted,
  brandId,
  campaign,
  isPlaceholder,
  onDeleteRequest,
  dragAttrs,
  dragListeners,
  isDragging,
  dragEnabled,
}: RowRenderProps) {
  const phase: CreativePhase = coerceCreativePhase(post.creativePhase);
  const phasePill = PHASE_PILL_STYLES[phase];
  // A pill that cannot be changed must not advertise that it can — the hover
  // ring and the chevron are suppressed for every locked case. View-as is
  // read-only (the server 403s the PATCH), so it locks the pill too.
  const { readOnly } = useImpersonation();
  const phaseLocked = isPending || isPlaceholder || readOnly;
  const thumb = post.video?.thumbnailUrl ?? null;
  // "Drive fills your plan" row states. Placeholders are synthetic (not
  // ScheduledPost rows) so they never show the chip/marker.
  const filledFromDrive = !isPlaceholder && isFilledFromDrive(post);
  // Owner 2026-08-03 (raised twice): "there shouldn't be this incomplete
  // thing... on the rows". Task #129's "Incomplete" pill (a targetless
  // SCHEDULED row can never publish) used to render here; it does not
  // anymore. The underlying predicate is untouched — lib/posts/recover-
  // scheduled.ts's alert sweep still catches the same rows server-side —
  // this only removes the row-level visual marker. See
  // lib/posts/targetless-status.ts for the shared predicate and
  // components/posts/PostCalendar.tsx for the calendar view's matching
  // removal. NOTE: today nothing on the planner surface shows this state to
  // the creator anymore; PlannerSlideout does not surface it either.
  // "Why this works" format context. Null (renders
  // nothing) for every row with no trendingFormatId, matching today exactly.
  const formatContext = !isPlaceholder ? formatContextFor(post) : null;
  // Brand review link. Placeholder rows are synthetic (no ScheduledPost, so no
  // video and no token); everything else is the server's decision verbatim —
  // this component never decides eligibility, and it never sees a raw token.
  const reviewLink = !isPlaceholder ? (post.reviewLink ?? null) : null;
  // FIX 2 — X icon visibility delegated to the pure decision helper so
  // the rule stays consistent with handleRowDeleteRequest's branching.
  const showDelete =
    deleteActionFor({
      postId: post.id,
      status: post.status,
      creativePhase: post.creativePhase,
    }) !== "hidden";
  // ⛳ Boosted change freeze — the row is with the partner, so the X is dead.
  // Same predicate the DELETE route uses, read from the row's own resolved
  // rail; placeholder rows are synthetic and have neither field.
  const boostedDeleteLock = isPlaceholder ? null : boostedFreezeLockReason(post);

  // Whether the DATE cell offers the inline calendar. Mirrors the PATCH
  // route's own `editableStatuses`, so the affordance can never appear on a
  // row whose reschedule would 409/403 — see lib/planner/inline-reschedule.ts.
  // At Swello it also reads the returned per-account times: inside Swello's
  // 2h lock the server answers 423, so the control is not drawn (owner,
  // 2026-10-17: "why am I not able to change these posting times anymore").
  const canEditSchedule = canRescheduleInline({
    status: post.status,
    isPlaceholder,
    description: post.description,
    publishTransport: post.publishTransport,
    targets: post.targets,
  });
  const scheduledLabel = formatScheduled(post.scheduledAt);
  // A HELD Boosted post is already scheduled with Swello; approval is only the
  // posting gate, and it has a deadline (spec §2.7). null for every other row.
  const heldNow = isPlaceholder ? null : heldApproval(post);
  const providerTimes = (post.targets ?? []).flatMap(target => {
    const terminalStatus = target.status && ["FAILED", "CANCELLED"].includes(target.status) ? target.status.toLowerCase() : null;
    const hasTime = !!target.remoteScheduledFor && Number.isFinite(Date.parse(target.remoteScheduledFor));
    return hasTime || terminalStatus ? [{
      time: hasTime ? target.remoteScheduledFor : null,
      label: providerScheduleLabel(target),
      facebookCrosspost: target.connectedAccount?.platform === "INSTAGRAM" && target.igFacebookCrosspost === true,
      status: terminalStatus ?? target.providerStatus,
      permalink: target.providerPermalink,
    }] : [];
  });

  // The row's one change-time control, shared by both DATE layouts below.
  const schedulePicker = (
    <DateTimePicker
      value={toLocalDatetimeValue(post.scheduledAt)}
      onChange={onScheduleChange}
      // A row this save leaves held (held now, or a FAILED row it re-holds)
      // needs the held floor (lead-time.ts), Boosted 3h otherwise.
      minLeadMinutes={isPlaceholder ? 0 : inlineRescheduleMinLeadMinutes(post, campaign)}
      // This onChange SAVES (a reschedule). Owner, 2026-10-16: "it's
      // changing and confirming without me clicking done".
      commitOnDone
      openOnHover
      triggerVariant="bare"
      triggerAriaLabel={`Change date and time, currently ${scheduledLabel}`}
      triggerContent={
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <CalendarDays
            aria-hidden="true"
            className="h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover/date:opacity-70 group-focus-visible/date:opacity-70"
          />
          {scheduledLabel}
        </span>
      }
      className="group/date -mx-1 -my-0.5 inline-flex max-w-full items-center rounded-lg px-1 py-0.5 text-themed-muted tabular-nums underline decoration-themed/40 underline-offset-2 transition-colors cursor-pointer hover:bg-[var(--surface-hover)] hover:text-themed hover:decoration-current focus-visible:bg-[var(--surface-hover)] focus-visible:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--background)]"
    />
  );
  // At Swello the per-platform chips are the truth about when each platform
  // posts, so they keep their own line; the requested time (still changeable
  // outside Swello's lock) keeps the DATE column, labelled so it cannot be
  // read as one of the chips.
  const requestedPickerCell = providerTimes.length > 0 && canEditSchedule;

  // Block-card row visual — restores the pre-Notion-table per-post block
  // look: rounded card, brand-color left border, more padding, soft border,
  // hover:shadow lift. Keeps the same column layout so existing meta cells
  // (Phase, Platforms, Reference, Scheduled) render in place.
  // Drag listeners are spread onto the row container (not the tiny grip
  // icon button) so users can click-and-drag anywhere on the row to
  // reorder. dnd-kit PointerSensor has activationConstraint distance=6,
  // so a click without movement still triggers `onClick` (slideout open);
  // 6+ px of movement starts a drag. The grip icon stays as a visual
  // affordance + keyboard activation target.
  const rowDragProps =
    !isPlaceholder && dragListeners && dragAttrs
      ? {
          ...(dragAttrs as Record<string, unknown>),
          ...(dragListeners as Record<string, (e: unknown) => void>),
        }
      : {};

  return (
    <div
      role="row"
      data-placeholder={isPlaceholder ? "true" : undefined}
      data-testid="planner-row"
      onClick={onClick}
      {...rowDragProps}
      className={`group relative grid grid-cols-[28px_minmax(0,1fr)_auto] gap-x-2.5 gap-y-1 sm:grid-cols-[28px_minmax(0,3fr)_minmax(110px,1fr)_minmax(130px,165px)] sm:gap-3 px-2.5 py-2 text-xs items-center transition-colors border-b ${
        isPlaceholder
          ? "border-dashed border-themed bg-transparent text-themed-muted hover:bg-[var(--surface-hover)] cursor-pointer"
          : `border-themed bg-[var(--surface)] hover:bg-[var(--surface-hover)] ${dragEnabled ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"}`
      } ${isDragging ? "overlay-shadow rounded-md border-b-0" : ""}`}
    >
      {/* Drag-handle visual cue. The actual drag listeners live on the
          row container (above) — this icon is a discoverability + keyboard
          affordance only. */}
      {!isPlaceholder && dragEnabled && (
        <div
          aria-hidden="true"
          className="absolute -left-5 top-1/2 -translate-y-1/2 p-1 text-themed-dim opacity-0 group-hover:opacity-100 pointer-events-none"
        >
          <GripVertical className="w-3.5 h-3.5" />
        </div>
      )}

      {/* FIX 2 — Hover-reveal X delete icon. Real <button> for a11y
          (Tab + Enter / Space). Hidden for POSTED rows entirely. */}
      {showDelete && (
        <button
          type="button"
          aria-label={
            isPlaceholder
              ? "Dismiss this placeholder slot"
              : "Delete this post"
          }
          disabled={boostedDeleteLock !== null}
          title={boostedDeleteLock ?? undefined}
          onClick={(e) => {
            e.stopPropagation();
            if (boostedDeleteLock) return;
            onDeleteRequest();
          }}
          onKeyDown={(e) => {
            // Prevent the row-level click handler from firing when the
            // user activates the icon with Enter / Space.
            if (e.key === "Enter" || e.key === " ") e.stopPropagation();
          }}
          className="absolute top-1.5 right-1.5 p-1 rounded-md text-themed-dim opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] hover:text-[var(--color-danger)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--background)] transition-opacity disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-themed-dim disabled:group-hover:opacity-60"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
      <div className="row-span-2 sm:row-span-1 w-7 h-7 rounded overflow-hidden bg-[var(--surface-hover)] flex items-center justify-center shrink-0">
        {post.video?.id ? (
          // Uses the stored JPEG when present; otherwise lazily captures the
          // first frame from the video stream and caches it server-side.
          // This is why Drive-imported videos (which skip the browser-upload
          // thumbnail step) now show a thumbnail instead of a blank icon.
          <VideoThumbnail
            videoId={post.video.id}
            preloadedUrl={thumb ?? undefined}
          />
        ) : (
          <ImageIcon className="w-3.5 h-3.5 text-themed-dim" />
        )}
      </div>

      {/* ⛳ THE BOOSTED MARK IS A CELL-LEVEL CHILD, NOT A TITLE-LINE ONE
          (owner, 2026-08-31: "these are not centered vertically").

          THE REAL CAUSE, because it is not what it looks like: the mark and
          the phase pill are NOT in one container at all. The mark sat at the
          end of the TITLE LINE inside this cell, and the phase pill lives in
          the NEXT grid column. This cell is two lines tall (title + the
          campaign tag under it) while the phase cell is one, and the row grid
          is `items-center` — so each cell is centred on the row independently:
          the pill landed on the row's centre line, the mark on the title's,
          exactly half the campaign-tag line apart (measured: 336.5 vs 344.5).
          Nothing was the wrong SIZE; they simply had two different centres.

          So the mark becomes a direct flex child of the cell, and the cell
          centres its children. Its centre is now the cell's centre, which IS
          the phase pill's centre — and it stays that way if either badge
          changes height, or if the campaign tag / Drive marker lines below
          appear or disappear.

          Horizontal position is unchanged: the title button was already
          `flex-1`, so the mark was already pinned to this cell's right edge.
          `shrink-0` so a long title can never squeeze it out. One shared mark
          — see components/posts/BoostedMark.tsx. */}
      <div
        role="cell"
        className="col-span-2 sm:col-span-1 flex min-w-0 items-center gap-1.5"
      >
        <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClick();
            }}
            className={`text-left min-w-0 flex-1 truncate rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--background)] ${
              isPlaceholder ? "text-themed-dim italic" : "text-themed font-medium"
            }`}
          >
            {isPlaceholder ? "Click to fill slot" : rowTitle(post)}
          </button>
        </div>
        {/* Campaign tag — owner, 2026-08-12: "put back the tag of what
            campaign the vid belongs to". Since 2026-11-14 it is the shared
            `DealTag` (owner: "The campaign should include the icon of the UGC
            deal"): the deal's logo tile, or its initial in the deal colour,
            plus the name, so a deal looks the same here, on the board and on
            the calendar. `tone="muted"` here only: on a row the deal is the
            secondary line, and the row title must lead. Renders nothing for a campaign-less row (no
            "undefined" chip). DealTag truncates, so a long campaign name
            can't push the row's phase/date columns out of place at 390px.
            The boosted mark is NOT here — see the title-line comment above:
            this tag is the campaign's IDENTITY, the rail is not. */}
        {campaignName && (
          <span
            className="mt-0.5 flex min-w-0"
            data-testid="planner-row-campaign-tag"
          >
            <DealTag
              size="md"
              tone="muted"
              campaign={{
                id: campaign?.id ?? "",
                name: campaignName,
                color: campaign?.color ?? brandColor,
                logoUrl: campaign?.logoUrl ?? null,
              }}
            />
          </span>
        )}
        {/* Owner 2026-08-02: "attach video shouldn't be on the row". The row
            is already a single click-target that opens the slide-out (D8), and
            the slide-out now carries the attach affordance itself (the
            "No video attached yet" card in PlannerSlideout.renderExistingPost
            plus the blank-draft upload form) — so a second, competing link
            under the title was noise, not a second path. Do NOT re-add it here
            without ALSO checking the slide-out still offers attach: those two
            were the only attach entry points a videoless SCHEDULED row ever
            had. */}
        {/* Provenance marker: this row's video came from the Drive ingest
            filling a planned slot. */}
        {filledFromDrive && (
          <span
            className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim"
            title="This video was added automatically from your Drive folder"
            data-testid="filled-from-drive-marker"
          >
            <HardDriveDownload className="w-3 h-3" aria-hidden="true" />
            {FILLED_FROM_DRIVE_LABEL}
          </span>
        )}
        {formatContext && (
          <span
            className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-medium text-[var(--link)]"
            title={formatContext.whyThisWorks ?? undefined}
            data-testid="format-context-marker"
          >
            <Sparkles className="w-3 h-3" aria-hidden="true" />
            {formatContext.name}
          </span>
        )}
        {/* Brand review link — the owner's "link on all Ripple rows with a
            video, with a hover copy button". Renders nothing at all unless the
            server said this row is eligible AND has a token. The copy button
            inside reveals on THIS row's `group` hover (and on keyboard focus);
            the "Review link" label itself is always visible, because it is
            also the creator's only signal that a live public URL exists for
            their video. */}
        {reviewLink && (
          <ReviewLinkShare
            link={reviewLink}
            variant="row"
            // The row's own post id, which is what makes the affordance
            // PERMANENT rather than a 7-day pulse: a link whose TTL lapsed is
            // re-minted by the copy click (POST /api/posts/[id]/review-link).
            // Safe here because this table only ever renders the signed-in
            // creator's OWN rows — under "View as" the list ships
            // `reviewLink: null`, so nothing is rendered at all.
            postId={post.id}
            className="mt-0.5 max-w-full"
          />
        )}
        </div>
      </div>

      <div
        // The row action used to sit in a BLOCK stack under the status chip,
        // which pushed those rows from 50px to ~78px — the planner's own
        // density defect, on the two rows that most need to be scanned. The
        // cell is a wrapping flex row instead, so the chip and the action
        // share a line whenever the column is wide enough (it is, at every
        // width the 4-column grid applies) and fall back to today's stack
        // when it is not.
        // A held row's chip ("Waiting for approval · approve by ...") takes
        // the row's full width on a phone; its date moves to its own line
        // below (B13: at 320px the chip had ~100px and its text spilled).
        // On that line the date sits flush under the chip: `-ml-4` cancels the
        // trigger's hover-only calendar icon, which is invisible but 16px wide.
        className={`col-start-2 flex min-w-0 flex-wrap items-center gap-1.5 sm:col-start-3 ${heldNow ? "col-span-2 sm:col-span-1" : ""}`}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.stopPropagation();
          }
        }}
      >
        <StatusPicker
          current={phase}
          onSelect={onPhaseChange}
          disabled={phaseLocked}
        >
          {/* Owner 2026-08-02: "if I hover over the certain phase there should
              be an effect indicating it can change". The pill is a real button
              (StatusPicker's trigger) with aria-haspopup/aria-expanded and a
              focus-visible ring, so this affordance is NOT hover-only: the
              chevron reveals on `group-focus-visible/phase` too, which is what
              keyboard users get. The chevron's box is always in layout (only
              its opacity animates) so hovering never reflows the row. */}
          <span
            data-testid="phase-pill"
            className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-sm text-micro ring-1 ring-inset ring-transparent transition-[box-shadow,background-color] duration-state ease-state ${phasePill.className} ${
              phaseLocked
                ? "opacity-60"
                : "group-hover/phase:ring-current/50 group-focus-visible/phase:ring-current/50"
            }`}
          >
            {phasePill.label}
            {!phaseLocked && (
              <ChevronDown
                aria-hidden="true"
                className="-mr-0.5 h-2.5 w-2.5 opacity-0 transition-opacity group-hover/phase:opacity-70 group-focus-visible/phase:opacity-70"
              />
            )}
          </span>
        </StatusPicker>
        {!isPlaceholder ? (
          <>
            {/* The row STATES the hold; it takes no footage decision. The
                "Approve video" button that used to live here went on
                2026-09-01 (owner: *"remove it from the row, you cant even
                watch the video"*), and with it the last prop this needed
                beyond the two video ids. `onFootageUpdate` is unchanged and
                still serves the slide-out paths above. */}
            <FootageWorkflowActions
              creativePhase={phase}
              videoId={post.video?.id ?? post.videoId ?? null}
              editedVideoId={post.editedVideoId}
            />
            {post.atEditors ? (
              /* Same TAG idiom as "Approved" below: a tinted, low-contrast
                 chip, never a filled pill. It is a READ of the live edit
                 request, so it clears itself when the cut lands or the
                 request is cancelled. No em dash, no raw palette class. */
              <span
                className="inline-flex items-center rounded-md bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-warning)]"
                data-testid="at-editors-tag"
              >
                With editors
              </span>
            ) : null}
            {heldNow ? <WaitingForApprovalChip held={heldNow} testId="row-waiting-for-approval-chip" /> : null}
            {post.footageApprovedAt && phase === "FEEDBACK" ? (
              /* Status TAG per spec: 1px current-colour border, 2px radius,
                 transparent fill — never a filled pill. `--color-success` is
                 5.54:1 in Day / 10.11:1 in Night on their grounds. */
              <span
                className="inline-flex items-center rounded-md bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-success)]"
                data-testid="footage-approved-tag"
              >
                Approved
              </span>
            ) : null}
          </>
        ) : null}
      </div>

      {/* ─── DATE — the row's second changeable-in-place cell ───────────────
          Owner 2026-08-02: "same with the date and time, use the calendar
          component thats already built and just have it show up when I hover".
          "Same with" is the phase pill above, which had just been given a
          hover affordance — so this is the matching treatment for the date,
          driven by the SAME `components/ui/DateTimePicker` the slide-out and
          the composer already schedule with. There is no second calendar.

          Hover is NOT the only way in, and that is deliberate: `openOnHover`
          adds a mouse path on top of the button's existing tap and Enter/Space
          paths, with `aria-expanded` on the trigger and focus moved into the
          popover on keyboard activation. A hover-only reveal shipped twice on
          the review page's eye icon the same day and was dead on touch and
          keyboard both times.

          The wrapper stops click AND Enter/Space from reaching the row (which
          opens the slide-out) — same guard the phase cell uses. It also covers
          the portaled popover, because React events bubble through the
          component tree, not the DOM tree. */}
      <div
        // Addressable on its own. The row spreads dnd-kit's `attributes`, which
        // include `role="button"` — that OVERRIDES the row's `role="row"`, so
        // the row computes an accessible name from its contents and therefore
        // matches `getByRole("button", { name: /Change date and time/ })` too.
        // Any selector that isn't scoped inside this cell silently grabs the
        // row instead (and then "hover" hovers 1,336px of empty space).
        data-testid="planner-date-cell"
        className={providerTimes.length
          ? `col-start-2 col-span-2 ${requestedPickerCell && heldNow ? "row-start-4" : "row-start-3"} sm:col-start-2 sm:col-span-3 sm:row-start-2 min-w-0 flex flex-col gap-1`
          : heldNow
            ? "col-start-2 col-span-2 row-start-3 -ml-4 sm:col-start-4 sm:col-span-1 sm:row-start-auto sm:ml-0 min-w-0 flex justify-start"
            : "col-start-3 sm:col-start-4 min-w-0 flex justify-end sm:justify-start"}
        // The row spreads dnd-kit's drag listeners on itself, so a press that
        // starts in this cell would otherwise arm a row drag.
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.stopPropagation();
          }
        }}
      >
        {providerTimes.length === 0 && (canEditSchedule ? (
          schedulePicker
        ) : (
          /* Not reschedulable through PATCH /api/posts/[id] (published,
             publishing, cancelled, a tutorial row, or a synthetic placeholder).
             It renders as plain text with no affordance — a calendar that
             opened and then 409'd would be the "Assign Staff" defect again. */
          <span className="whitespace-nowrap px-1 text-mono-data nums text-themed-muted">
            {scheduledLabel}
          </span>
        ))}
        {providerTimes.length > 0 && <ProviderScheduleTimes times={providerTimes} compact />}
        {providerTimes.length > 0 && providerTimes.length < (post.targets?.length ?? 0) && <span className="text-micro text-themed-dim">Other account times not returned</span>}
      </div>
      {requestedPickerCell && (
        <div
          data-testid="planner-requested-time-cell"
          // One line on a phone ("Requested <time>"), stacked in the DATE column
          // on desktop with the label over the time's text (the picker keeps
          // 16px for its hover icon, hence sm:pl-4).
          className={`${heldNow ? "col-start-2 col-span-2 row-start-3" : "col-start-3 row-start-2 justify-end"} sm:col-start-4 sm:col-span-1 sm:row-start-1 sm:justify-start min-w-0 flex flex-row items-baseline gap-1.5 whitespace-nowrap sm:flex-col sm:items-start sm:gap-0`}
          // Same guards as the DATE cell above: no row drag, no slide-out.
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.stopPropagation();
            }
          }}
        >
          <span className="text-micro text-themed-dim sm:pl-4">Requested</span>
          {schedulePicker}
        </div>
      )}
    </div>
  );
}
