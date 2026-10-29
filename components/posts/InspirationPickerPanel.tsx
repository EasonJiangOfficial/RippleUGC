"use client";

/**
 * InspirationPickerPanel — Notion-style right-side slide-in for picking a
 * reference video from the Pro-gated inspiration catalogue.
 *
 * Sources:
 *   * TrendVideo            — niche-wide discovered corpus
 *   * PublicCreatorVideo    — per-creator scraped video
 *
 * Wire:
 *   * GET  /api/inspiration/videos?cursor=&limit=&type= — Pro-gated.
 *   * PATCH /api/posts/[id]/reference-video — Pro-gated, links / unlinks.
 *   * POST  /api/posts/[id]/reference-video/from-url — Pro-gated, 10/min;
 *     the paste row and the "This UGC deal" tab attach through it.
 *
 * UX:
 *   * Tabs: All | Trending, preceded by the two campaign-scoped tabs —
 *     "This campaign" and "Niche" — whenever the surface that opened the
 *     picker is campaign-scoped (`campaignScoped`, or a non-null
 *     `campaignId`). Switching a tab resets the accumulated list and the
 *     cursor (start fresh). A one-line hint under the tab row says what the
 *     ACTIVE tab is showing — see TAB_HINTS.
 *   * The two campaign-scoped tabs answer two different questions and neither
 *     is a subset of the other:
 *       - "This campaign" — videos scraped from the inspiration ACCOUNTS this
 *         campaign tracks (GET /api/campaigns/[id]/inspiration).
 *       - "Niche"         — everything in the LIBRARY that shares this
 *         campaign's niche, tracked or not
 *         (GET /api/campaigns/[id]/inspiration/niche-videos, which resolves
 *         the niche server-side via `resolveCampaignNicheId`).
 *   * Neither tab ever renders blank. "No campaign picked yet", "this campaign
 *     has no niche", and "nothing in <niche> yet" are three DIFFERENT true
 *     statements and each is said out loud, with a way onwards. The first of
 *     the three carries an inline campaign chooser when the opener supplies
 *     `campaignOptions` + `onCampaignChange`, so the way onwards is a click
 *     here rather than a trip to a control several steps away.
 *   * "All" is newest-first but round-robined across creators server-side, so
 *     one prolific creator can't own the first page; "Trending" is ranked by
 *     engagement velocity, not recency. Both live in
 *     lib/inspiration/videos-list.ts.
 *   * Paste-a-link row (`ReferenceFromUrlInput`) directly under the tab row,
 *     on every tab and notice, in attach AND pick-only mode — so every surface
 *     that opens this picker can take a pasted link (owner, 2026-10-28).
 *   * Search field — client-side substring filter over what's loaded
 *     (server-side search is a follow-up).
 *   * Infinite scroll via IntersectionObserver on a sentinel at the
 *     bottom of the grid. Stops fetching when `nextCursor` is null.
 *   * Keyboard: ArrowUp/Down/Left/Right navigate the grid, Enter selects.
 *   * Esc closes (handled by a window keydown listener in addition to
 *     SlideoutPanel's backdrop click).
 *   * Click outside the panel (the backdrop) cancels selection.
 *   * Clicking a card swaps the grid for a PREVIEW sub-view (Back to list
 *     returns, without closing the panel). Both preview sub-views —
 *     `PickerPreview` for the catalogue tabs, `CampaignPreview` for "This
 *     campaign" — render `VideoDetailBody`, the SAME body the three
 *     inspiration slide-outs use, and supply only their own action rows. The
 *     panel widens to max-w-5xl while a preview is open (the two-column body
 *     needs the room; the 2-col grid does not).
 *
 * Error handling:
 *   * 403 on PATCH (non-Pro) → "Pro required" toast + upgrade link.
 *   * Other 4xx/5xx on PATCH → toast the server's error message, leave
 *     the panel open so the user can retry.
 *   * Listing fetch failure → inline retry button in the grid area.
 */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import {
  Search,
  X as XIcon,
  AlertTriangle,
  ChevronRight,
  ArrowLeft,
  FileText,
  ExternalLink,
  Link as LinkIcon,
  Check,
  Eye,
  Heart,
  Plus,
  ChevronDown,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import {
  SlideoutPanel,
  SLIDEOUT_LAYER_ELEVATED,
} from "@/components/ui/SlideoutPanel";
import { Spinner } from "@/components/ui/Spinner";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { InstagramIcon, TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import { ReferenceFromUrlInput } from "@/components/posts/ReferenceFromUrlInput";
import { EmbedFrame } from "@/components/posts/ReferenceVideoViewer";
import { VideoDetailBody } from "@/components/inspiration/VideoDetailBody";
import { useReferenceTranscript } from "@/components/posts/useReferenceTranscript";
import { TranscriptStatusLine } from "@/components/posts/TranscriptStatusLine";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { PLAN_BILLING_HREF } from "@/lib/plan/refusal-action";
import {
  copyLinkLabel,
  deriveEmbed,
  filterInspirationByQuery,
  keyForCard,
  mergeInspirationPages,
  nextFocusIndex,
  resolveCopyLinkUrl,
  safeExternalHref,
  snapshotFromCard,
  toPlayerPlatform,
  viewOnLabel,
  formatReferenceMetric,
  decodeSnapshot,
  type InspirationVideoPage,
  type ReferenceVideoCard,
  type ReferenceVideoSnapshot,
  type ReferenceVideoTabFilter,
  type ReferenceVideoType,
} from "@/lib/planner/reference-video";
import { formatHandle } from "@/lib/platform-display";
import {
  normaliseCampaignVideos,
  isCampaignSourceScraping,
  buildCampaignAttachBody,
  type CampaignVideoCard,
  type CampaignInspirationSourceWire,
  type CampaignInspirationPlatform,
} from "@/lib/inspiration/campaign-videos";
import { filterAndSortCampaignCards } from "@/lib/inspiration/campaign-video-grid";
import { type InspirationVideoSort } from "@/lib/inspiration/video-sort";
import { InspirationGridControls } from "@/components/inspiration/InspirationGridControls";
import { useUnmountSafeTimeout } from "@/lib/hooks/useUnmountSafeTimeout";

// ─── Props ──────────────────────────────────────────────────────────────────

/**
 * ⛳ A REFERENCE CHOSEN BEFORE THE POST EXISTS.
 *
 * The batch Plan flow picks a reference PER PLANNED VIDEO, and at that moment
 * no post exists: rows are minted at submit by `POST /api/posts/batch-plan`, so
 * that its `(userId, flow, batchRunId, ref)` claim is what makes a double
 * submit safe. Minting a draft just to hold a reference would put those rows
 * back on the un-claimed `/api/posts/draft` route and reintroduce the exact
 * duplication that claim exists to stop.
 *
 * So in pick-only mode the panel performs NO attach. It hands back everything
 * needed to replay the same request later, against the row the batch really
 * creates. Two kinds, because the two tabs attach through two routes:
 *
 *   catalogue  PATCH /api/posts/[id]/reference-video      {type, referenceVideoId}
 *   from-url   POST  /api/posts/[id]/reference-video/from-url {url}
 *
 * The snapshot is the LOCAL one, for rendering the choice immediately. The
 * server still resolves the canonical snapshot when the attach really runs — a
 * client snapshot is never trusted as the record.
 */
export type PendingReference =
  | {
      readonly kind: "catalogue";
      readonly type: ReferenceVideoType;
      readonly referenceVideoId: string;
      readonly snapshot: ReferenceVideoSnapshot;
    }
  | {
      readonly kind: "from-url";
      readonly url: string;
      readonly snapshot: ReferenceVideoSnapshot;
    };

export interface InspirationPickerPanelProps {
  /**
   * The post the pick attaches to, or `null` in pick-only mode — see
   * {@link PendingReference} and `onPickOnly`.
   */
  readonly postId: string | null;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onPicked: (update: {
    type: ReferenceVideoType;
    referenceVideoId: string;
    snapshot: ReferenceVideoSnapshot;
    /** The post's script AFTER the attach — the server auto-fills it from the
     *  reference's stored transcript when the script was empty. Parents use it
     *  to reflect the fill immediately instead of waiting for the next poll. */
    script?: string | null;
    /** The post's caption AFTER the attach — the server auto-fills it from the
     *  reference's caption (hashtags stripped) when the caption was empty. */
    description?: string | null;
  }) => void;
  /**
   * Optional pending-state signal. Called with `pending=true` when an
   * attach PATCH starts and `pending=false` when it settles (success
   * OR failure). The parent table uses this to mark the row in a Set
   * so a concurrently-resolving 15s poll doesn't clobber the newly
   * attached reference (codex-review-pass-3-2).
   */
  readonly onPendingChange?: (postId: string, pending: boolean) => void;
  /**
   * Pick-only mode. When present the panel attaches NOTHING and reports the
   * choice instead, for the caller to replay once a post exists. `postId` is
   * null in this mode. A pasted link is reported too (`kind: "from-url"`),
   * unscraped: the caller's replay POSTs it to the from-url route.
   */
  readonly onPickOnly?: (picked: PendingReference) => void;
  /**
   * The post's campaign id. When set, the "This campaign" and "Niche" tabs are
   * shown FIRST — the first browses the campaign's own scraped inspiration
   * videos, the second every library video sharing the campaign's niche. Both
   * let the user attach one as a reference OR use its transcript.
   *
   * This is THREADED FROM THE COMPOSER, never re-derived here by guessing at
   * the post: the composer owns the campaign choice and knows it before the
   * picker can open.
   */
  readonly campaignId?: string | null;
  /**
   * Declares that the surface that opened the picker is CAMPAIGN-SCOPED — the
   * new-video composer, where a campaign is chosen as part of the flow.
   *
   * It exists because `campaignId` alone cannot distinguish the two reasons it
   * is null: "this post has no campaign and never will" (a planner row) from
   * "the composer has not got to the campaign yet". The first must keep
   * showing exactly two tabs; the second must show all four and say what is
   * missing. Guessing that apart from `null` vs `undefined` would work today
   * and break silently the first time a caller wrote `?? undefined`.
   */
  readonly campaignScoped?: boolean;
  /**
   * The campaigns the opener can switch this post between, and the callback to
   * do it. Supplied together or not at all.
   *
   * They exist so the "No campaign picked yet" notice is an ACTION rather than
   * an instruction. On the composer the campaign lives at the platforms step,
   * three steps AFTER the reference step the picker opens from — so telling the
   * user to "choose this post's campaign" points at a control that is both
   * ahead of them and hidden behind this slideout, and the only way to obey it
   * is close → Continue ×3 → pick → Back ×3 → reopen. With the chooser inline,
   * the campaign is picked where it is needed and the tab fills in place. The
   * chosen id is owned by the OPENER (it is the same value its own campaign
   * control writes), so picking here and picking there are one decision.
   */
  readonly campaignOptions?: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
  }>;
  readonly onCampaignChange?: (campaignId: string) => void;
  /**
   * Called when the user picks "Use transcript" on an inspiration video. The
   * planner slideout uses it to fill the Script field. Omit to hide the action.
   */
  readonly onUseTranscript?: (transcript: string, videoId: string) => void;
}

/**
 * Visible catalogue tabs. `public_creator` remains a valid
 * `ReferenceVideoTabFilter` / API `?type=` value (listRecent still serves it)
 * but is no longer exposed in the picker UI — owner ruling 2026-07-27:
 * "remove creator accounts tab it's not intuitive".
 */
type CatalogueTab = "all" | "trend";
/** Catalogue tabs PLUS the two campaign-scoped tabs. */
type PickerTab = CatalogueTab | "campaign" | "niche";
/**
 * Tabs whose rows arrive as catalogue `ReferenceVideoCard`s and therefore share
 * ONE grid, one search box, one keyboard model, one preview and one attach
 * path. "niche" is here and "campaign" is not because the campaign tab's rows
 * are `CampaignVideoCard`s off a different endpoint with a different attach
 * route — see the module doc.
 */
type GridTab = CatalogueTab | "niche";

const TABS: ReadonlyArray<{ id: CatalogueTab; label: string }> = [
  { id: "all", label: "All" },
  // Ranked by engagement velocity (the same trendScore the Inspiration page's
  // "Trending Now" uses), not by how recently we scraped the row.
  { id: "trend", label: "Trending" },
];

/** The campaign-scoped tabs, in front of the catalogue ones. */
const CAMPAIGN_TABS: ReadonlyArray<{ id: PickerTab; label: string }> = [
  { id: "campaign", label: "This UGC deal" },
  { id: "niche", label: "Niche" },
];

/**
 * One short line under the tab row saying what the ACTIVE tab is showing.
 * The niche line is the generic one — once the niche resolves, `nicheHint`
 * names it instead.
 */
const TAB_HINTS: Record<PickerTab, string> = {
  campaign: "Videos scraped from the inspiration accounts added to this UGC deal.",
  niche:
    "Everything in the library that shares this UGC deal's niche — not only the accounts it tracks.",
  all: "Everything in the inspiration library, newest first and spread across creators.",
  trend:
    "The fastest-moving videos right now, ranked by views per hour, same as Trending Now on the Inspiration page.",
};

/** The hint once the campaign's niche is known — says WHICH niche, by name. */
export function nicheHint(nicheName: string): string {
  return `Everything in the library tagged “${nicheName}” — this UGC deal's niche, not only the accounts it tracks.`;
}

const PAGE_SIZE = 24;
const COLUMN_COUNT = 2;
/** How many campaign videos to show before "Show more" (the endpoint returns
 *  ALL of them in one response, so we page locally). */
const CAMPAIGN_PAGE_SIZE = 12;

// ─── Component ──────────────────────────────────────────────────────────────

export function InspirationPickerPanel({
  postId,
  onPickOnly,
  open,
  onClose,
  onPicked,
  onPendingChange,
  campaignId,
  campaignScoped,
  campaignOptions,
  onCampaignChange,
  onUseTranscript,
}: InspirationPickerPanelProps) {
  const toast = useToast();

  // The notice can only be an action when there is both something to choose
  // FROM and somewhere to write the choice TO.
  const campaignChooser =
    onCampaignChange && campaignOptions && campaignOptions.length > 0
      ? { options: campaignOptions, onChange: onCampaignChange }
      : null;

  // Campaign-scoped tabs appear when the SURFACE is campaign-scoped, even if
  // no campaign is chosen yet — they then say so rather than vanishing.
  const hasCampaignTabs = Boolean(campaignScoped || campaignId);
  const tabs: ReadonlyArray<{ id: PickerTab; label: string }> = useMemo(
    () => (hasCampaignTabs ? [...CAMPAIGN_TABS, ...TABS] : TABS),
    [hasCampaignTabs],
  );

  // Tab + search. Default to the campaign tab only when there IS a campaign
  // (that's the post's own inspiration — the most relevant starting point).
  // Opening onto a tab that can only apologise would be worse than "All".
  const [tab, setTab] = useState<PickerTab>(campaignId ? "campaign" : "all");
  const [query, setQuery] = useState("");

  // Listing state — accumulated across pages.
  const [items, setItems] = useState<readonly ReferenceVideoCard[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Pending PATCH (debounce double-clicks). State is for rendering the
  // disabled/loading state on the card; the REF is the actual lock —
  // state updates are async and two rapid clicks can race the state
  // setter and both pass the guard (codex-review-3).
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  const submittingKeyRef = useRef<string | null>(null);
  // Monotonic sequence so a late-arriving response from a superseded
  // request can't clobber a newer one.
  const submitSeq = useRef(0);

  // Keyboard focus index inside the filtered grid.
  const [focusIndex, setFocusIndex] = useState(0);

  // ─── Niche tab state ─────────────────────────────────────────────────────
  //
  // The niche is resolved SERVER-side from the campaign (own niche, else the
  // master's — `resolveCampaignNicheId`), so the client never guesses it. Two
  // pieces of state because "not asked yet" and "asked, there is no niche" are
  // different things to say: `nicheResolved` gates the apology so it can't
  // flash before the first response lands.
  const [niche, setNiche] = useState<{ id: string; name: string } | null>(null);
  const [nicheResolved, setNicheResolved] = useState(false);

  // When set, the panel shows an inline preview of this card (playback +
  // transcript + attach) instead of the grid — this is the "click a video →
  // attach OR transcribe" prompt. Cleared on Back / panel open.
  const [previewCard, setPreviewCard] = useState<ReferenceVideoCard | null>(
    null,
  );

  // Refs.
  const fetchSeq = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);

  // ─── Campaign inspiration tab state ──────────────────────────────────────
  const [campaignSources, setCampaignSources] = useState<
    readonly CampaignInspirationSourceWire[]
  >([]);
  const [campaignNicheId, setCampaignNicheId] = useState<string | null>(null);
  const [campaignLoading, setCampaignLoading] = useState(false);
  const [campaignError, setCampaignError] = useState<string | null>(null);
  const [campaignVisible, setCampaignVisible] = useState(CAMPAIGN_PAGE_SIZE);
  const [previewCampaignCard, setPreviewCampaignCard] =
    useState<CampaignVideoCard | null>(null);
  // Add-source form (mirrors InspirationSection).
  const [newUsername, setNewUsername] = useState("");
  const [newPlatform, setNewPlatform] =
    useState<CampaignInspirationPlatform>("INSTAGRAM");
  const [addingSource, setAddingSource] = useState(false);
  const [addSourceError, setAddSourceError] = useState<string | null>(null);
  const campaignFetchSeq = useRef(0);

  const campaignCards = useMemo(
    () => normaliseCampaignVideos(campaignSources),
    [campaignSources],
  );
  const anyScraping = useMemo(
    () => campaignSources.some((s) => isCampaignSourceScraping(s)),
    [campaignSources],
  );

  // Fetch ALL campaign inspiration (the endpoint returns every source's videos
  // in one response — no cursor). `showSpinner=false` for background polls.
  const fetchCampaign = useCallback(
    async (showSpinner: boolean) => {
      if (!campaignId) return;
      const mySeq = ++campaignFetchSeq.current;
      if (showSpinner) setCampaignLoading(true);
      setCampaignError(null);
      try {
        const res = await fetch(`/api/campaigns/${campaignId}/inspiration`);
        if (mySeq !== campaignFetchSeq.current) return; // stale
        if (!res.ok) {
          let msg = "Failed to load UGC deal inspiration.";
          try {
            const eb = (await res.json()) as { error?: string };
            if (eb?.error) msg = eb.error;
          } catch {
            /* ignore */
          }
          setCampaignError(msg);
          return;
        }
        const body = (await res.json()) as {
          sources?: readonly CampaignInspirationSourceWire[];
          campaignNicheId?: string | null;
        };
        if (mySeq !== campaignFetchSeq.current) return; // stale
        setCampaignSources(body.sources ?? []);
        setCampaignNicheId(
          typeof body.campaignNicheId === "string" ? body.campaignNicheId : null,
        );
      } catch (err) {
        if (mySeq !== campaignFetchSeq.current) return;
        setCampaignError(
          err instanceof Error
            ? err.message
            : "Network error loading inspiration.",
        );
      } finally {
        if (mySeq === campaignFetchSeq.current && showSpinner) {
          setCampaignLoading(false);
        }
      }
    },
    [campaignId],
  );

  // Poll every 4s while any source is still scraping (mirrors InspirationSection).
  useEffect(() => {
    if (!open || tab !== "campaign" || !anyScraping) return;
    const interval = setInterval(() => {
      void fetchCampaign(false);
    }, 4000);
    return () => clearInterval(interval);
  }, [open, tab, anyScraping, fetchCampaign]);

  // Add an inspiration source (competitor account) to this campaign.
  const handleAddSource = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const username = newUsername.trim();
      if (!username || !campaignId) return;
      setAddingSource(true);
      setAddSourceError(null);
      try {
        const res = await fetch(`/api/campaigns/${campaignId}/inspiration`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, platform: newPlatform }),
        });
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        if (!res.ok) {
          setAddSourceError(
            data && typeof data.error === "string"
              ? data.error
              : "Failed to add source.",
          );
          return;
        }
        setNewUsername("");
        // Refresh — the new source is still scraping, so the poll kicks in.
        await fetchCampaign(false);
      } catch {
        setAddSourceError("Network error.");
      } finally {
        setAddingSource(false);
      }
    },
    [newUsername, newPlatform, campaignId, fetchCampaign],
  );

  // Attach a campaign inspiration video as a reference — POST its postUrl to
  // the existing from-url route (no new enum). Reuses the SAME lock + pending
  // signal as the catalogue attach so rapid clicks can't double-POST.
  const handleAttachCampaign = useCallback(
    async (card: CampaignVideoCard) => {
      const body = buildCampaignAttachBody(card);
      if (!body) return; // no postUrl → not attachable
      if (submittingKeyRef.current) return;
      submittingKeyRef.current = card.id;
      setSubmittingKey(card.id);
      const mySeq = ++submitSeq.current;
      // ⛳ PICK-ONLY: keep the URL the route would have scraped, and replay the
      // same POST once the batch's row exists.
      if (onPickOnly || !postId) {
        submittingKeyRef.current = null;
        setSubmittingKey(null);
        if (onPickOnly) {
          onPickOnly({
            kind: "from-url",
            url: body.url,
            snapshot: {
              title: card.caption,
              thumbnailUrl: card.thumbnailUrl,
              videoUrl: null,
              postUrl: card.postUrl,
              platform: card.platform,
              createdAt: new Date().toISOString(),
            },
          });
        }
        return;
      }
      onPendingChange?.(postId, true);
      try {
        const res = await fetch(
          `/api/posts/${postId}/reference-video/from-url`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        );
        if (mySeq !== submitSeq.current) return; // superseded
        if (!res.ok) {
          if (res.status === 403) {
            toast.error(
              "Reference videos are a Pro feature. Upgrade to enable.",
            );
          } else if (res.status === 429) {
            toast.error("Too many attaches. Wait a moment and try again.");
          } else if (res.status === 400) {
            toast.error("That link can't be attached as a reference.");
          } else {
            let msg = "Failed to attach reference video.";
            try {
              const eb = (await res.json()) as { error?: string };
              if (eb?.error) msg = eb.error;
            } catch {
              /* ignore */
            }
            toast.error(msg);
          }
          return;
        }
        const data = (await res.json()) as {
          referenceVideoType?: ReferenceVideoType | null;
          referenceVideoId?: string | null;
          referenceVideoSnapshot?: unknown;
          script?: string | null;
          description?: string | null;
        };
        if (!data.referenceVideoType || !data.referenceVideoId) {
          toast.error("Attach failed. Please try again.");
          return;
        }
        const snapshot: ReferenceVideoSnapshot =
          decodeSnapshot(data.referenceVideoSnapshot) ?? {
            title: card.caption,
            thumbnailUrl: card.thumbnailUrl,
            videoUrl: card.postUrl,
            postUrl: card.postUrl,
            platform: card.platform,
            createdAt: new Date().toISOString(),
          };
        onPicked({
          type: data.referenceVideoType,
          referenceVideoId: data.referenceVideoId,
          snapshot,
          script: data.script,
          description: data.description,
        });
      } catch (err) {
        if (mySeq !== submitSeq.current) return;
        toast.error(
          err instanceof Error
            ? err.message
            : "Network error attaching reference.",
        );
      } finally {
        if (mySeq === submitSeq.current) {
          submittingKeyRef.current = null;
          setSubmittingKey(null);
        }
        onPendingChange?.(postId, false);
      }
    },
    [postId, toast, onPicked, onPendingChange, onPickOnly],
  );

  // Use a campaign video's transcript (fills the planner Script field).
  const handleUseCampaignTranscript = useCallback(
    (card: CampaignVideoCard) => {
      if (card.transcript && onUseTranscript) {
        onUseTranscript(card.transcript, card.id);
        onClose();
      }
    },
    [onUseTranscript, onClose],
  );

  // ─── Fetch one page ─────────────────────────────────────────────────────

  const fetchPage = useCallback(
    async (
      nextTab: GridTab,
      nextCursor: string | null,
      replaceList: boolean,
    ) => {
      // The niche tab has nothing to ask for without a campaign — it renders
      // its own "pick a campaign" block instead. Bail BEFORE touching the
      // loading flag so no spinner flashes on a request that never happens.
      if (nextTab === "niche" && !campaignId) return;
      const mySeq = ++fetchSeq.current;
      setLoading(true);
      setLoadError(null);
      try {
        const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
        if (nextCursor) params.set("cursor", nextCursor);
        let url: string;
        if (nextTab === "niche") {
          // The campaign owns the niche resolution — see the route's doc.
          url = `/api/campaigns/${campaignId}/inspiration/niche-videos?${params.toString()}`;
        } else {
          // `nextTab` is narrowed to a catalogue filter here; the cast is the
          // compiler's, not a widening — GridTab minus "niche" IS the wire type.
          params.set("type", nextTab satisfies ReferenceVideoTabFilter);
          url = `/api/inspiration/videos?${params.toString()}`;
        }
        const res = await fetch(url);
        if (mySeq !== fetchSeq.current) return; // stale
        if (!res.ok) {
          let msg = "Failed to load inspiration videos.";
          try {
            const body = (await res.json()) as { error?: string };
            if (body?.error) msg = body.error;
          } catch {
            /* ignore */
          }
          if (res.status === 403) {
            msg = "Inspiration videos are a Pro feature.";
          }
          setLoadError(msg);
          if (replaceList) setItems([]);
          setHasMore(false);
          return;
        }
        const page = (await res.json()) as InspirationVideoPage & {
          /** Niche tab only. `null` ⇒ this campaign has no niche. */
          niche?: { id: string; name: string } | null;
        };
        if (mySeq !== fetchSeq.current) return; // stale
        if (nextTab === "niche") {
          setNiche(page.niche ?? null);
          setNicheResolved(true);
        }
        const pageItems = page.items ?? [];
        setItems((prev) =>
          replaceList ? pageItems : mergeInspirationPages(prev, pageItems),
        );
        setCursor(page.nextCursor);
        setHasMore(Boolean(page.nextCursor));
        if (replaceList) setFocusIndex(0);
      } catch (err) {
        if (mySeq !== fetchSeq.current) return;
        setLoadError(
          err instanceof Error ? err.message : "Network error loading videos.",
        );
        setHasMore(false);
      } finally {
        if (mySeq === fetchSeq.current) setLoading(false);
      }
    },
    [campaignId],
  );

  // ─── Initial load + tab switch reset ────────────────────────────────────

  useEffect(() => {
    if (!open) return;
    // Reset BOTH previews on every (re)open / tab switch so a stale preview
    // from another tab never lingers.
    setPreviewCard(null);
    setPreviewCampaignCard(null);
    if (tab === "campaign") {
      setCampaignVisible(CAMPAIGN_PAGE_SIZE);
      // `fetchCampaign` no-ops without a campaign; the tab renders the
      // "pick a campaign" block in that case.
      void fetchCampaign(true);
      return;
    }
    setItems([]);
    setCursor(null);
    setHasMore(true);
    setFocusIndex(0);
    if (tab === "niche") {
      // Re-resolve on every entry — the campaign (and so the niche) can have
      // changed since the last visit.
      setNiche(null);
      setNicheResolved(false);
      if (!campaignId) {
        // Nothing to page through, so the sentinel must not keep asking.
        setHasMore(false);
        return;
      }
    }
    // `tab` is narrowed to a grid tab here (campaign returned above).
    fetchPage(tab, null, true);
  }, [open, tab, campaignId, fetchPage, fetchCampaign]);

  // ─── Infinite scroll via IntersectionObserver ────────────────────────────

  const sentinelCallback = useCallback(
    (node: HTMLDivElement | null) => {
      // Disconnect previous observer when the sentinel changes — IO
      // doesn't re-fire on a node it's already observing if React
      // re-attaches it after a re-render with the same ref.
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
      sentinelRef.current = node;
      if (!node) return;
      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry?.isIntersecting) return;
          if (loading || !hasMore || loadError) return;
          // The campaign tab has no keyset pagination (and isn't rendered here),
          // so never drive the catalogue fetch from it. Also narrows `tab` to a
          // catalogue filter for fetchPage.
          if (tab === "campaign") return;
          fetchPage(tab, cursor, false);
        },
        { rootMargin: "200px" },
      );
      observer.observe(node);
      observerRef.current = observer;
    },
    [tab, cursor, hasMore, loading, loadError, fetchPage],
  );

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      if (observerRef.current) observerRef.current.disconnect();
    };
  }, []);

  // ─── Filter ─────────────────────────────────────────────────────────────

  const filtered = useMemo(
    () => filterInspirationByQuery(items, query),
    [items, query],
  );

  // Keep focus in range when the filtered list shrinks (e.g. user typed
  // a query that excludes the currently-focused card).
  useEffect(() => {
    if (focusIndex >= filtered.length) {
      setFocusIndex(filtered.length === 0 ? 0 : filtered.length - 1);
    }
  }, [filtered.length, focusIndex]);

  // ─── Pick (PATCH /api/posts/[id]/reference-video) ───────────────────────

  const handlePick = useCallback(
    async (card: ReferenceVideoCard) => {
      const key = keyForCard(card);
      // Ref-based lock — state updates are async, so two rapid clicks
      // can race past a `if (submittingKey)` guard. The ref is set
      // synchronously here so the second click sees the lock immediately
      // (codex-review-3).
      if (submittingKeyRef.current) return;
      submittingKeyRef.current = key;
      setSubmittingKey(key);
      const mySeq = ++submitSeq.current;
      // Mark the post as having a pending mutation so a stale 15s poll
      // resolving after our PATCH commits doesn't clobber the newly
      // attached reference (codex-review-pass-3-2).
      // ⛳ PICK-ONLY: no post yet, so no attach. Report and stop.
      if (onPickOnly || !postId) {
        submittingKeyRef.current = null;
        setSubmittingKey(null);
        if (onPickOnly) {
          onPickOnly({
            kind: "catalogue",
            type: card.type,
            referenceVideoId: card.id,
            snapshot: snapshotFromCard(card),
          });
        }
        return;
      }
      onPendingChange?.(postId, true);
      try {
        const res = await fetch(
          `/api/posts/${postId}/reference-video`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              type: card.type,
              referenceVideoId: card.id,
            }),
          },
        );
        // Late-arriving response from a superseded request is dropped
        // (codex-review-3): if the user clicked card A, cancelled by
        // clicking card B via the inner lock, then a third response
        // from a future race shouldn't toast/select.
        if (mySeq !== submitSeq.current) return;
        if (!res.ok) {
          let msg = "Failed to attach reference video.";
          try {
            const body = (await res.json()) as { error?: string };
            if (body?.error) msg = body.error;
          } catch {
            /* ignore */
          }
          if (res.status === 403) {
            toast.error(
              "Reference videos are a Pro feature. Upgrade to enable.",
            );
          } else {
            toast.error(msg);
          }
          return;
        }
        // Server returns the canonical snapshot — fall back to the local
        // snapshot if the parse fails (shouldn't happen, but defensive).
        let snapshot: ReferenceVideoSnapshot = snapshotFromCard(card);
        let script: string | null | undefined;
        let description: string | null | undefined;
        try {
          const body = (await res.json()) as {
            referenceVideoSnapshot?: ReferenceVideoSnapshot | null;
            script?: string | null;
            description?: string | null;
          };
          if (body?.referenceVideoSnapshot) snapshot = body.referenceVideoSnapshot;
          script = body?.script;
          description = body?.description;
        } catch {
          /* keep local snapshot */
        }
        onPicked({
          type: card.type,
          referenceVideoId: card.id,
          snapshot,
          script,
          description,
        });
      } catch (err) {
        if (mySeq !== submitSeq.current) return;
        toast.error(
          err instanceof Error
            ? err.message
            : "Network error attaching reference.",
        );
      } finally {
        if (mySeq === submitSeq.current) {
          submittingKeyRef.current = null;
          setSubmittingKey(null);
        }
        // Always clear pending — even on cancellation by a superseding
        // submit — so the row doesn't get stuck in the merger forever.
        onPendingChange?.(postId, false);
      }
    },
    [postId, toast, onPicked, onPendingChange, onPickOnly],
  );

  // ─── Paste-a-link attach (POST .../reference-video/from-url) ─────────────
  //
  // The from-url endpoint already attaches the reference and returns the
  // canonical snapshot. We forward it through `onPicked` so the linked-state
  // render path is identical to picking an existing library card. The
  // endpoint always points at a PublicCreatorVideo, but we trust the
  // returned `type`. When the snapshot fails to decode (shouldn't happen)
  // we synthesize an empty-but-valid one so the optimistic UI still renders.
  const handleAttachedFromUrl = useCallback(
    (update: {
      type: ReferenceVideoType;
      referenceVideoId: string;
      snapshot: ReferenceVideoSnapshot | null;
      script?: string | null;
      description?: string | null;
    }) => {
      const snapshot: ReferenceVideoSnapshot = update.snapshot ?? {
        title: null,
        thumbnailUrl: null,
        videoUrl: null,
        postUrl: null,
        platform: null,
        createdAt: new Date().toISOString(),
      };
      onPicked({
        type: update.type,
        referenceVideoId: update.referenceVideoId,
        snapshot,
        // The from-url route fills an empty caption and script like the PATCH
        // route does; without these the open slide-out kept the old caption.
        script: update.script,
        description: update.description,
      });
    },
    [onPicked],
  );

  // ─── Keyboard navigation ────────────────────────────────────────────────

  const handleGridKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (filtered.length === 0) return;
      if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight"
      ) {
        e.preventDefault();
        const next = nextFocusIndex(
          focusIndex,
          e.key,
          filtered.length,
          COLUMN_COUNT,
        );
        setFocusIndex(next);
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const card = filtered[focusIndex];
        if (card) setPreviewCard(card);
      }
    },
    [filtered, focusIndex],
  );

  // Esc support — SlideoutPanel doesn't listen for Escape, so we add it here.
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onClose]);

  // ─── Preview scroll reset ───────────────────────────────────────────────
  //
  // The panel's content sits in ONE internal `overflow-y-auto` scroller shared
  // by the grid and the preview. Swapping the grid for a preview does not
  // reset `scrollTop`, so clicking a card further down the grid used to open
  // the preview already scrolled past its own toolbar — the user's first sight
  // of the video they just picked was its middle, with "Back to list" and
  // "Attach as reference" above the fold. Cheap to notice only once the
  // preview got tall enough to hold the scroll (it now carries a full insights
  // column and a full-width script). Scrolling the preview's own top into view
  // on entry fixes it without SlideoutPanel needing to expose its scroller.
  const previewKey = previewCard
    ? keyForCard(previewCard)
    : previewCampaignCard
      ? previewCampaignCard.id
      : null;
  const previewTopRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!previewKey) return;
    previewTopRef.current?.scrollIntoView({ block: "start" });
  }, [previewKey]);

  // ─── Render ─────────────────────────────────────────────────────────────

  // The paste row's mode follows the panel's: pick-only hands the link back,
  // a post id attaches it. With neither there is nowhere for a link to go.
  const pasteRow = onPickOnly ? (
    <ReferenceFromUrlInput onPickOnly={onPickOnly} compact />
  ) : postId ? (
    <ReferenceFromUrlInput
      postId={postId}
      onAttached={handleAttachedFromUrl}
      onPendingChange={onPendingChange}
      compact
    />
  ) : null;

  return (
    <SlideoutPanel
      open={open}
      onClose={onClose}
      title={
        previewCard || previewCampaignCard
          ? "Preview video"
          : "Inspiration & references"
      }
      // CONDITIONAL, mirroring `title` above. The grid is a 2-column layout
      // (COLUMN_COUNT) of small tiles and looks sparse and stranded at
      // max-w-5xl; the preview is the shared two-column VideoDetailBody and has
      // no room for its insights column at max-w-xl. Widening only while a
      // preview is open is what lets both be right — and max-w-5xl is exactly
      // what the three other inspiration slide-outs already use.
      width={previewCard || previewCampaignCard ? "max-w-5xl" : "max-w-xl"}
      // This panel opens ON TOP of the Auto Poster slideout. Without the
      // elevated layer it shares the base z-index and renders BEHIND the
      // planner — the user clicks an inspiration video and sees nothing.
      layer={SLIDEOUT_LAYER_ELEVATED}
    >
      {previewCard ? (
        <div ref={previewTopRef}>
          <PickerPreview
            card={previewCard}
            attaching={submittingKey === keyForCard(previewCard)}
            onBack={() => setPreviewCard(null)}
            onAttach={() => handlePick(previewCard)}
          />
        </div>
      ) : previewCampaignCard ? (
        <div ref={previewTopRef}>
          <CampaignPreview
            card={previewCampaignCard}
            attaching={submittingKey === previewCampaignCard.id}
            canUseTranscript={Boolean(onUseTranscript)}
            onBack={() => setPreviewCampaignCard(null)}
            onAttach={() => handleAttachCampaign(previewCampaignCard)}
            onUseTranscript={() =>
              handleUseCampaignTranscript(previewCampaignCard)
            }
          />
        </div>
      ) : (
      <div className="space-y-4">
        {/* Tabs + a one-line explainer for whichever tab is active */}
        <div className="space-y-1.5">
          <div
            role="tablist"
            aria-label="Source filter"
            // flex-wrap is the guard, not the current state: MEASURED at 390px,
            // all four tabs ("This campaign" / Niche / All / Trending) still
            // fit on one row. It stays so a longer label later wraps instead of
            // overflowing the slideout horizontally.
            className="inline-flex flex-wrap items-center gap-1 p-1 surface-secondary rounded-lg w-fit max-w-full"
          >
            {tabs.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(t.id)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${
                    active
                      ? "bg-[var(--surface)] text-themed shadow-sm"
                      : "text-themed-dim hover:text-themed-muted"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
          <p
            className="text-[11px] leading-snug text-themed-dim"
            data-testid="picker-tab-hint"
          >
            {tab === "niche" && niche ? nicheHint(niche.name) : TAB_HINTS[tab]}
          </p>
        </div>

        {/* ⛳ PASTE A LINK — ONE ROW, EVERY TAB, BOTH MODES. Owner, 2026-10-28:
            *"everywhere you're allowing the user to attach reference videos, I
            should be able to paste in a link."* It sat inside the grid-only
            branch behind `postId && !onPickOnly`, so the "This UGC deal" tab
            (the default whenever a deal is passed), both "No UGC deal picked
            yet" notices and every pick-only surface (/editing single, the
            batch cards) had none. Here, above the tab branches, it renders
            wherever the picker does. Attach mode scrapes onto the post; pick-only
            hands back a `from-url` PendingReference the caller replays. */}
        {pasteRow}

        {tab === "campaign" ? (
          campaignId ? (
            <CampaignTabContent
              cards={campaignCards}
              sources={campaignSources}
              campaignNicheId={campaignNicheId}
              loading={campaignLoading}
              error={campaignError}
              visible={campaignVisible}
              scraping={anyScraping}
              submittingKey={submittingKey}
              onShowMore={() =>
                setCampaignVisible((v) => v + CAMPAIGN_PAGE_SIZE)
              }
              onResetVisible={() => setCampaignVisible(CAMPAIGN_PAGE_SIZE)}
              onRetry={() => void fetchCampaign(true)}
              onPreview={(c) => setPreviewCampaignCard(c)}
              username={newUsername}
              onUsernameChange={setNewUsername}
              platform={newPlatform}
              onPlatformChange={setNewPlatform}
              adding={addingSource}
              addError={addSourceError}
              onAddSource={handleAddSource}
            />
          ) : (
            // Campaign-scoped surface, no campaign chosen yet. Say that — a
            // blank grid here reads as "your campaign has nothing", which is a
            // different and untrue statement — and, when the opener can take
            // the choice, ask for it HERE instead of naming a control the user
            // has not reached yet.
            <PickerNotice
              title="No UGC deal picked yet"
              body={
                campaignChooser
                  ? "Pick it here and this tab fills with the videos its inspiration accounts have posted."
                  : "Choose this post's UGC deal and this tab fills with the videos its inspiration accounts have posted."
              }
              chooser={campaignChooser}
              onBrowseAll={() => setTab("all")}
            />
          )
        ) : tab === "niche" && !campaignId ? (
          <PickerNotice
            title="No UGC deal picked yet"
            body={
              campaignChooser
                ? "A UGC deal's niche is what scopes this tab. Pick one here and every library video in that niche shows up."
                : "A UGC deal's niche is what scopes this tab. Choose one and every library video in that niche shows up here."
            }
            chooser={campaignChooser}
            onBrowseAll={() => setTab("all")}
          />
        ) : tab === "niche" && nicheResolved && !niche ? (
          // The campaign exists but carries no niche (its own, its master's, or
          // its brand's same-name master — all three resolved server-side).
          // Nothing the picker can fix, so it says who can and moves on.
          <PickerNotice
            title="This UGC deal has no niche yet"
            body="A niche is set on the UGC deal itself. Once it has one, every video tagged to that niche lands here."
            onBrowseAll={() => setTab("all")}
          />
        ) : (
          <>
        {/* Search */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-themed-dim" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by title or platform…"
            aria-label="Search reference videos"
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-[var(--surface-secondary)] border border-themed text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
          />
        </div>

        {/* Grid — semantically a list of selectable items, visually a 2-col
         * CSS grid. We use role="list" + role="listitem" on the container
         * and let each card stay a native <button>. The old role="grid" /
         * role="gridcell" pattern stripped the button semantics from the
         * cards and didn't define a row structure — AT couldn't model
         * "selectable video buttons" reliably (codex-review-5). */}
        <div
          role="list"
          aria-label="Inspiration videos"
          tabIndex={0}
          onKeyDown={handleGridKeyDown}
          className="grid grid-cols-2 gap-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] rounded-lg p-0.5"
        >
          {filtered.map((card, idx) => (
            <div key={keyForCard(card)} role="listitem">
              <Card
                card={card}
                focused={idx === focusIndex}
                submitting={submittingKey === keyForCard(card)}
                onClick={() => setPreviewCard(card)}
              />
            </div>
          ))}
        </div>

        {/* Empty state. The niche tab gets its OWN sentence: "no inspiration
         *  videos yet" would be false there — the library is full, it just has
         *  nothing in THIS niche. */}
        {!loading && !loadError && filtered.length === 0 && (
          <div className="text-center text-sm text-themed-dim py-6">
            {query.trim()
              ? "No matches. Try a different search."
              : tab === "niche" && niche
                ? `Nothing in the “${niche.name}” niche has been added to the library yet.`
                : "No inspiration videos yet."}
          </div>
        )}

        {/* Error state */}
        {loadError && (
          <div className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-3 text-sm text-[var(--color-danger)] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <div className="flex-1">
              <div>{loadError}</div>
              {loadError.toLowerCase().includes("pro") && (
                <Link
                  href={PLAN_BILLING_HREF}
                  className="inline-flex items-center gap-1 mt-2 text-xs font-medium underline"
                >
                  Upgrade to Pro
                  <ChevronRight className="w-3 h-3" />
                </Link>
              )}
              <button
                type="button"
                // Inside the catalogue branch `tab` is already narrowed to a
                // catalogue filter (the campaign tab renders a different block).
                onClick={() => fetchPage(tab, null, true)}
                className="ml-2 mt-2 text-xs font-medium underline"
              >
                Retry
              </button>
            </div>
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setLoadError(null)}
              className="ml-auto p-0.5 rounded text-themed-dim hover:text-themed"
            >
              <XIcon className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Sentinel + loading indicator */}
        <div ref={sentinelCallback} className="py-3 flex justify-center">
          {loading && <RippleLoader variant="inline" />}
          {!loading && !hasMore && filtered.length > 0 && (
            <div className="text-[10px] text-themed-dim uppercase tracking-wider">
              end of list
            </div>
          )}
        </div>
          </>
        )}
      </div>
      )}
    </SlideoutPanel>
  );
}

// ─── Honest empty states ────────────────────────────────────────────────────
//
// The three ways a campaign-scoped tab can have nothing to show are three
// DIFFERENT facts, and each one gets its own sentence:
//
//   1. no campaign chosen yet          → the composer hasn't got there
//   2. campaign chosen, but no niche   → nobody has set one on the campaign
//   3. niche set, but nothing in it    → the library genuinely has no rows
//
// (3) is a one-line message inside the grid; (1) and (2) replace the grid
// entirely, because a search box and a paste-a-link field over an empty grid
// implies the filter is the problem when it isn't. All three offer the same
// escape hatch — the full library is one click away and always has rows.

function PickerNotice({
  title,
  body,
  chooser,
  onBrowseAll,
}: {
  readonly title: string;
  readonly body: string;
  /**
   * Optional inline campaign chooser. Present only for the "No campaign picked
   * yet" pair, and only when the opener both HAS campaigns to offer and can
   * accept the choice — see `campaignOptions` on the panel's props. Without it
   * the notice keeps its original instructional copy, because there is then
   * genuinely nothing to pick here.
   */
  readonly chooser?: {
    readonly options: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    readonly onChange: (campaignId: string) => void;
  } | null;
  readonly onBrowseAll: () => void;
}) {
  return (
    <div
      data-testid="picker-notice"
      className="rounded-xl border border-dashed border-themed px-4 py-10 text-center"
    >
      <p className="text-sm font-medium text-themed">{title}</p>
      <p className="mx-auto mt-1.5 max-w-xs text-xs leading-relaxed text-themed-dim">
        {body}
      </p>
      {chooser && (
        <div className="mx-auto mt-4 max-w-xs text-left">
          <label
            htmlFor="picker-notice-campaign"
            className="block text-xs font-medium text-themed-muted"
          >
            UGC Deal
          </label>
          <div className="relative mt-1.5">
            <select
              id="picker-notice-campaign"
              data-testid="picker-notice-campaign"
              value=""
              onChange={(e) => {
                if (e.target.value) chooser.onChange(e.target.value);
              }}
              className="w-full appearance-none rounded-xl border border-themed bg-[var(--surface-secondary)] py-2.5 pl-3 pr-9 text-sm text-themed transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              <option value="">Select a UGC deal…</option>
              {chooser.options.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-themed-dim"
              aria-hidden
            />
          </div>
        </div>
      )}
      <div className="mt-4">
        <Button type="button" variant="secondary" onClick={onBrowseAll}>
          Browse the whole library
        </Button>
      </div>
    </div>
  );
}

// ─── Card ──────────────────────────────────────────────────────────────────

/**
 * Exported ONLY so the visual harness (`/review/harness/contrast-sev1`) renders
 * the REAL glyph instead of a copy that silently drifts.
 */
export function PlatformGlyph({ platform }: { platform: string }) {
  const common = "w-3.5 h-3.5";
  switch (platform.toLowerCase()) {
    case "instagram":
      return <InstagramIcon className={`${common} text-[var(--color-instagram)]`} />;
    // ON-DARK, not theme-following. This glyph only ever renders inside the
    // `bg-black/60` chip below, so a token that flips with the theme is wrong
    // in one theme by construction: `text-themed` resolved to the #1B2A4A ink
    // in Day and sat on a near-black chip, and `text-themed-dim` measured
    // 2.14:1 there — the chip is the card's only platform signal, so a user
    // could not tell which platform an inspiration video came from.
    // (Instagram above keeps its brand pink deliberately; it is a platform
    // colour, and it clears 4.5:1 on the chip over a real thumbnail.)
    case "tiktok":
      return <TikTokIcon className={`${common} text-white`} />;
    case "youtube":
      return <YouTubeIcon className={`${common} text-white`} />;
    default:
      return (
        <span className="text-[10px] text-white uppercase">
          {platform.slice(0, 2)}
        </span>
      );
  }
}

interface CardProps {
  readonly card: ReferenceVideoCard;
  readonly focused: boolean;
  readonly submitting: boolean;
  readonly onClick: () => void;
}

function Card({ card, focused, submitting, onClick }: CardProps) {
  const date = useMemo(() => {
    try {
      return format(parseISO(card.createdAt), "MMM d, yyyy");
    } catch {
      return "";
    }
  }, [card.createdAt]);

  // Views/likes badges so the user can spot high-performers to model.
  // formatReferenceMetric returns null for absent/zero → badge hidden.
  const views = formatReferenceMetric(card.viewCount);
  const likes = formatReferenceMetric(card.likeCount);

  return (
    <button
      // Native button — no role override. The visual "focused" state is
      // a Tailwind ring, not real DOM focus, so we expose it via
      // aria-pressed for AT (the row IS pressed-style-selected when it's
      // the keyboard-navigated item). codex-review-5.
      type="button"
      aria-pressed={focused}
      aria-label={`Preview ${card.title?.trim() || "untitled"}`}
      onClick={onClick}
      disabled={submitting}
      className={`group flex flex-col text-left w-full rounded-lg border border-themed overflow-hidden surface-card hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] transition-colors ${
        focused ? "ring-2 ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]" : ""
      } ${submitting ? "opacity-60 cursor-wait" : ""}`}
    >
      <div className="aspect-[9/16] bg-[var(--surface-secondary)] relative overflow-hidden">
        {card.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={card.thumbnailUrl}
            alt=""
            className="w-full h-full object-cover"
            loading="lazy"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-themed-dim text-[10px]">
            no preview
          </div>
        )}
        <div className="absolute top-1 left-1 px-1 py-0.5 rounded bg-black/60 backdrop-blur-sm">
          <PlatformGlyph platform={card.platform} />
        </div>
        {views && (
          <div className="absolute bottom-1 left-1 flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
            <Eye className="h-2.5 w-2.5" aria-hidden />
            <span>{views}</span>
            {likes && (
              <>
                <Heart className="ml-0.5 h-2.5 w-2.5" aria-hidden />
                <span>{likes}</span>
              </>
            )}
          </div>
        )}
      </div>
      <div className="p-2 space-y-0.5">
        <div className="text-[11px] font-medium text-themed truncate">
          {card.title?.trim() || "Untitled"}
        </div>
        <div className="text-[10px] text-themed-dim">{date}</div>
      </div>
    </button>
  );
}

// ─── Inline preview ──────────────────────────────────────────────────────────
//
// Shown when a card is clicked: play the video, attach it as the reference, OR
// pull its transcript — all without leaving the picker. Transcription reuses
// the same hook + 202-polling as the attached-reference viewer; attaching
// reuses the parent's handlePick (so the linked-state render path is identical
// to picking from the grid).
//
// The BODY is `VideoDetailBody` — the same composition the three inspiration
// slide-outs use. Owner report (2026-07-29): "why doesnt this slidout have all
// the metrics And allow the user just to play on the component instead of
// having to go to Instagram or TikTok ... This should still be the same
// component." Before that this sub-view rendered ZERO metrics and played
// through `EmbedFrame`, which only truly plays YouTube iframes and raw `.mp4`
// URLs — so every Instagram and TikTok card fell through to a static poster
// with a full-bleed "View on Instagram" pill. Only the ACTION ROW below is
// picker-specific now.

interface PickerPreviewProps {
  readonly card: ReferenceVideoCard;
  readonly attaching: boolean;
  readonly onBack: () => void;
  readonly onAttach: () => void | Promise<void>;
}

function PickerPreview({ card, attaching, onBack, onAttach }: PickerPreviewProps) {
  const toast = useToast();
  const snapshot = useMemo(() => snapshotFromCard(card), [card]);
  const effectiveUrl = snapshot.videoUrl ?? snapshot.postUrl;
  const platform = toPlayerPlatform(card.platform);
  // YouTube has no playable-media path anywhere in this codebase, so
  // `canPlayInline` is false for it and InlineVideoPlayer would only ever show
  // its permanently-unsupported shell. The privacy-enhanced iframe stays the
  // player for YT cards — the same override ReferenceVideoViewer makes.
  const youtubeEmbed = useMemo(
    () =>
      platform === "YOUTUBE"
        ? deriveEmbed({ platform: snapshot.platform, videoUrl: effectiveUrl })
        : null,
    [platform, snapshot.platform, effectiveUrl],
  );
  const {
    transcript,
    transcribing,
    transcriptError,
    transcriptStatus,
    budgetExhausted,
    pollExpired,
    requestTranscript,
  } = useReferenceTranscript({
    referenceType: card.type,
    referenceVideoId: card.id,
  });
  // The STORED script from the insights payload VideoDetailBody already
  // fetches — free, no ASR spend. A freshly-transcribed one wins when the user
  // pressed "Get transcript" (same precedence as ReferenceVideoViewer).
  const [storedTranscript, setStoredTranscript] = useState<string | null>(null);
  const effectiveTranscript = transcript ?? storedTranscript;

  const externalHref = safeExternalHref(effectiveUrl);

  // Copy the IG/TikTok source link so the user doesn't have to open the video
  // and copy the URL by hand. `resolveCopyLinkUrl` prefers the permalink and
  // falls back to `videoUrl`; the button is hidden when neither field is a safe
  // external URL. (Catalogue cards carry a real `postUrl` as of the
  // picker-preview unification — see InspirationVideoCard.)
  const copyUrl = resolveCopyLinkUrl(snapshot);
  const [copied, setCopied] = useState(false);
  const armTimeout = useUnmountSafeTimeout();
  const handleCopyLink = useCallback(async () => {
    if (!copyUrl) return;
    try {
      await navigator.clipboard.writeText(copyUrl);
      setCopied(true);
      toast.success("Link copied");
      armTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy link");
    }
  }, [copyUrl, toast, armTimeout]);

  return (
    <div className="space-y-4">
      {/* Toolbar row: Back + the picker's actions.
       *
       * The actions are FULL-WIDTH here rather than in VideoDetailBody's
       * left-column `actions` slot (where ReferenceVideoViewer's single Unlink
       * button sits happily). The picker has three, and a 280px column forced
       * them into a vertical stack that pushed "Copy … link" below the panel's
       * internal scroll fold at a 900px viewport — captured and seen. Attaching
       * is the entire purpose of this panel, so its primary CTA must not
       * require a scroll to reach. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 py-2 text-xs font-medium text-themed-dim hover:text-themed"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to list
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="primary"
            onClick={() => void onAttach()}
            disabled={attaching}
          >
            {attaching ? (
              <span className="inline-flex items-center gap-2">
                <Spinner size="sm" />
                Attaching…
              </span>
            ) : (
              "Attach as reference"
            )}
          </Button>

          <div className="inline-flex flex-col items-start gap-0.5">
            <Button
              type="button"
              variant="secondary"
              onClick={requestTranscript}
              // Budget-exhausted denials must not offer a retry that's a
              // guaranteed no-op until the daily counter resets — same
              // reasoning as InlineVideoPlayer's isPermanentlyUnsupported.
              disabled={transcribing || budgetExhausted}
            >
              {transcribing ? (
                <span className="inline-flex items-center gap-2">
                  <Spinner size="sm" />
                  Transcribing…
                </span>
              ) : (
                <span className="inline-flex items-center gap-2">
                  <FileText className="w-4 h-4" />
                  {transcript ? "Show transcript" : "Get transcript"}
                </span>
              )}
            </Button>
            <TranscriptStatusLine
              status={transcriptStatus}
              className="text-[10px] text-themed-dim"
              onResume={
                pollExpired && !budgetExhausted
                  ? () => void requestTranscript()
                  : null
              }
            />
          </div>

          {/* Copy IG/TikTok source link */}
          {copyUrl && (
            <Button type="button" variant="secondary" onClick={handleCopyLink}>
              <span className="inline-flex items-center gap-2">
                {copied ? (
                  <Check className="w-4 h-4" />
                ) : (
                  <LinkIcon className="w-4 h-4" />
                )}
                {copied ? "Copied" : copyLinkLabel(snapshot.platform)}
              </span>
            </Button>
          )}
        </div>
      </div>

      <VideoDetailBody
        id={card.id}
        source={card.type}
        platform={platform}
        // NOT re-wrapped in selfHealingThumbUrl: the listing endpoint already
        // healed this URL server-side (videos-list.ts's normaliseTrend /
        // normalisePcv), so wrapping again would point /api/thumbnail at
        // itself. Campaign cards are the opposite case — see CampaignPreview.
        posterUrl={card.thumbnailUrl}
        // The "Open on <Platform>" escape hatch InlineVideoPlayer renders in
        // its FAILED state — the whole reason the catalogue DTO now carries a
        // permalink. Without it a failed play here would be a dead end.
        postUrl={card.postUrl ?? undefined}
        title={snapshot.title?.trim() || "Untitled"}
        subtitle={
          <>
            <span className="uppercase tracking-wider">
              {snapshot.platform ?? "-"}
            </span>
            {externalHref && (
              <a
                href={externalHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline"
              >
                {viewOnLabel(snapshot.platform)}
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </>
        }
        player={
          youtubeEmbed ? (
            <EmbedFrame
              embed={youtubeEmbed}
              snapshot={snapshot}
              externalUrl={effectiveUrl}
            />
          ) : undefined
        }
        // No left-column `actions`: this surface's controls live in the
        // full-width toolbar above (see the comment there).
        transcript={effectiveTranscript}
        onStoredTranscript={setStoredTranscript}
        transcriptExtra={
          transcriptError ? (
            <div className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-3 text-xs text-[var(--color-danger)]">
              {transcriptError}
            </div>
          ) : undefined
        }
      />
    </div>
  );
}

// ─── Campaign tab ─────────────────────────────────────────────────────────────
//
// Browses the campaign's OWN scraped inspiration videos (a different source than
// the catalogue) + an add-source form. Each video → preview → attach as a
// reference (via from-url) OR use its transcript.

interface CampaignTabContentProps {
  readonly cards: readonly CampaignVideoCard[];
  readonly sources: readonly CampaignInspirationSourceWire[];
  readonly campaignNicheId: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly visible: number;
  readonly scraping: boolean;
  readonly submittingKey: string | null;
  readonly onShowMore: () => void;
  readonly onResetVisible: () => void;
  readonly onRetry: () => void;
  readonly onPreview: (card: CampaignVideoCard) => void;
  readonly username: string;
  readonly onUsernameChange: (v: string) => void;
  readonly platform: CampaignInspirationPlatform;
  readonly onPlatformChange: (p: CampaignInspirationPlatform) => void;
  readonly adding: boolean;
  readonly addError: string | null;
  readonly onAddSource: (e: React.FormEvent) => void;
}

function CampaignTabContent({
  cards,
  sources,
  campaignNicheId,
  loading,
  error,
  visible,
  scraping,
  submittingKey,
  onShowMore,
  onResetVisible,
  onRetry,
  onPreview,
  username,
  onUsernameChange,
  platform,
  onPlatformChange,
  adding,
  addError,
  onAddSource,
}: CampaignTabContentProps) {
  const [filterCreator, setFilterCreator] = useState("all");
  const [sortBy, setSortBy] = useState<InspirationVideoSort>("recent");
  const filteredCards = useMemo(
    () =>
      filterAndSortCampaignCards(
        sources,
        cards,
        filterCreator,
        sortBy,
        campaignNicheId,
      ),
    [sources, cards, filterCreator, sortBy, campaignNicheId],
  );
  const shown = filteredCards.slice(0, visible);
  return (
    <div className="space-y-4">
      {/* Add an inspiration source */}
      <form onSubmit={onAddSource} className="space-y-2">
        <p className="text-[11px] text-themed-dim">
          Add a creator to pull their recent videos, then attach one as a
          reference or use its transcript.
        </p>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg surface-secondary p-0.5 shrink-0">
            {(["INSTAGRAM", "TIKTOK"] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => onPlatformChange(p)}
                aria-pressed={platform === p}
                className={`px-2 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-colors ${
                  platform === p
                    ? "bg-[var(--surface)] text-themed shadow-sm"
                    : "text-themed-dim hover:text-themed-muted"
                }`}
              >
                {p === "INSTAGRAM" ? (
                  <InstagramIcon className="w-3.5 h-3.5" />
                ) : (
                  <TikTokIcon className="w-3.5 h-3.5" />
                )}
                {p === "INSTAGRAM" ? "IG" : "TikTok"}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={username}
            onChange={(e) => onUsernameChange(e.target.value)}
            placeholder="@username"
            aria-label="Inspiration creator username"
            className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-[var(--surface-secondary)] border border-themed text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
          />
          <Button
            type="submit"
            variant="secondary"
            disabled={adding || !username.trim()}
          >
            {adding ? (
              <Spinner size="sm" />
            ) : (
              <span className="inline-flex items-center gap-1">
                <Plus className="w-4 h-4" />
                Add
              </span>
            )}
          </Button>
        </div>
        {addError && (
          <p className="text-[11px] text-[var(--color-danger)]">{addError}</p>
        )}
      </form>

      {cards.length > 0 && (
        <InspirationGridControls
          filterCreator={filterCreator}
          onFilterCreator={(value) => {
            setFilterCreator(value);
            onResetVisible();
          }}
          sortBy={sortBy}
          onSortBy={(value) => {
            setSortBy(value);
            onResetVisible();
          }}
          sources={sources.map((s) => ({
            id: s.id,
            username: s.username,
            videoCount: s.videos.length,
          }))}
          campaignNicheId={campaignNicheId}
        />
      )}

      {/* Scrape-in-progress hint */}
      {scraping && (
        <div className="flex items-center gap-2 text-xs text-themed-dim">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
          Fetching the latest videos…
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-3 text-sm text-[var(--color-danger)] flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <div className="flex-1">
            {error}
            <button
              type="button"
              onClick={onRetry}
              className="ml-2 text-xs font-medium underline"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {/* Grid */}
      {shown.length > 0 && (
        <div
          role="list"
          aria-label="UGC Deal inspiration videos"
          className="grid grid-cols-2 gap-3"
        >
          {shown.map((card) => (
            <div key={card.id} role="listitem">
              <CampaignCard
                card={card}
                submitting={submittingKey === card.id}
                onClick={() => onPreview(card)}
              />
            </div>
          ))}
        </div>
      )}

      {/* Show more (local paging — endpoint returns all at once) */}
      {filteredCards.length > visible && (
        <div className="flex justify-center">
          <Button type="button" variant="secondary" onClick={onShowMore}>
            Show more
          </Button>
        </div>
      )}

      {/* Loading */}
      {loading && shown.length === 0 && (
        <div className="py-6 flex justify-center">
          <RippleLoader variant="inline" />
        </div>
      )}

      {/* Empty */}
      {!loading && !scraping && !error && cards.length === 0 && (
        <div className="text-center text-sm text-themed-dim py-6">
          No inspiration videos yet. Add a creator above to browse their recent
          posts.
        </div>
      )}

      {!loading && !error && cards.length > 0 && filteredCards.length === 0 && (
        <div className="text-center text-sm text-themed-dim py-6">
          No videos match this filter. Try another creator or sort.
        </div>
      )}
    </div>
  );
}

interface CampaignCardProps {
  readonly card: CampaignVideoCard;
  readonly submitting: boolean;
  readonly onClick: () => void;
}

function CampaignCard({ card, submitting, onClick }: CampaignCardProps) {
  const date = useMemo(() => {
    try {
      return format(parseISO(card.postedAt), "MMM d, yyyy");
    } catch {
      return "";
    }
  }, [card.postedAt]);
  const views = formatReferenceMetric(card.viewCount);
  const likes = formatReferenceMetric(card.likeCount);
  return (
    <button
      type="button"
      aria-label={`Preview ${card.caption?.trim() || "untitled"}`}
      onClick={onClick}
      disabled={submitting}
      className={`group flex flex-col text-left w-full rounded-lg border border-themed overflow-hidden surface-card hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] transition-colors ${
        submitting ? "opacity-60 cursor-wait" : ""
      }`}
    >
      <div className="aspect-[9/16] bg-[var(--surface-secondary)] relative overflow-hidden">
        {card.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={card.thumbnailUrl}
            alt=""
            className="w-full h-full object-cover"
            loading="lazy"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-themed-dim text-[10px]">
            no preview
          </div>
        )}
        <div className="absolute top-1 left-1 px-1 py-0.5 rounded bg-black/60 backdrop-blur-sm">
          <PlatformGlyph platform={card.platform} />
        </div>
        {views && (
          <div className="absolute bottom-1 left-1 flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
            <Eye className="h-2.5 w-2.5" aria-hidden />
            <span>{views}</span>
            {likes && (
              <>
                <Heart className="ml-0.5 h-2.5 w-2.5" aria-hidden />
                <span>{likes}</span>
              </>
            )}
          </div>
        )}
      </div>
      <div className="p-2 space-y-0.5">
        <div className="text-[11px] font-medium text-themed truncate">
          {card.caption?.trim() || "Untitled"}
        </div>
        <div className="text-[10px] text-themed-dim flex items-center gap-1 truncate">
          <span className="truncate">{formatHandle(card.sourceUsername)}</span>
          {date && (
            <>
              <span>·</span>
              <span className="shrink-0">{date}</span>
            </>
          )}
        </div>
      </div>
    </button>
  );
}

// ─── Campaign preview ─────────────────────────────────────────────────────────

interface CampaignPreviewProps {
  readonly card: CampaignVideoCard;
  readonly attaching: boolean;
  readonly canUseTranscript: boolean;
  readonly onBack: () => void;
  readonly onAttach: () => void | Promise<void>;
  readonly onUseTranscript: () => void;
}

function CampaignPreview({
  card,
  attaching,
  canUseTranscript,
  onBack,
  onAttach,
  onUseTranscript,
}: CampaignPreviewProps) {
  const snapshot: ReferenceVideoSnapshot = useMemo(
    () => ({
      title: card.caption,
      thumbnailUrl: card.thumbnailUrl,
      videoUrl: card.postUrl,
      postUrl: card.postUrl,
      platform: card.platform,
      createdAt: card.postedAt,
    }),
    [card],
  );
  const effectiveUrl = snapshot.videoUrl ?? snapshot.postUrl;
  const externalHref = safeExternalHref(effectiveUrl);
  // A campaign card's `id` IS a PublicCreatorVideo id — the `source:
  // "campaign"` discriminator is a UI-only tag choosing the ATTACH path
  // (from-url vs. the enum PATCH), NOT a different backing model. See
  // lib/inspiration/campaign-videos.ts's module doc. So the id can be passed
  // verbatim to the insights, play, and thumbnail routes as
  // PUBLIC_CREATOR_VIDEO — no new endpoint, no new enum.
  const platform = toPlayerPlatform(card.platform);
  // Campaign thumbnails come off the campaign endpoint as RAW provider URLs
  // (campaign-videos.ts's `thumbnailUrl: v.thumbnailUrl ?? null`), unlike the
  // catalogue's, which videos-list.ts has already healed server-side. Signed
  // IG/TikTok CDN URLs expire within hours, so these MUST be routed through
  // /api/thumbnail or the poster silently rots to a broken image.
  const posterUrl = selfHealingThumbUrl(
    card.id,
    "PUBLIC_CREATOR_VIDEO",
    card.thumbnailUrl,
  );
  // Views/likes are no longer rendered inline here: VideoInsightsPanel now
  // shows views, velocity, likes AND comments, plus engagement rate, creator
  // rank, and post details. Keeping the old two-metric line would duplicate
  // two of those tiles a few pixels away. This sub-view showing exactly
  // "185 views · 2 likes" is what the owner's report was a screenshot of.
  const [storedTranscript, setStoredTranscript] = useState<string | null>(null);
  // The campaign endpoint already ships a transcript for these rows; the
  // insights payload is the fallback for rows scraped before it did.
  const effectiveTranscript = card.transcript ?? storedTranscript;

  return (
    <div className="space-y-4">
      {/* Toolbar row — same reasoning as PickerPreview's: full-width so the
       *  primary CTA never falls below the panel's internal scroll fold. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 py-2 text-xs font-medium text-themed-dim hover:text-themed"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to list
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {card.canAttach && (
            <Button
              type="button"
              variant="primary"
              onClick={() => void onAttach()}
              disabled={attaching}
            >
              {attaching ? (
                <span className="inline-flex items-center gap-2">
                  <Spinner size="sm" />
                  Attaching…
                </span>
              ) : (
                "Attach as reference"
              )}
            </Button>
          )}
          {canUseTranscript && card.transcript && (
            <Button type="button" variant="secondary" onClick={onUseTranscript}>
              <span className="inline-flex items-center gap-2">
                <FileText className="w-4 h-4" />
                Use transcript
              </span>
            </Button>
          )}
        </div>
      </div>

      {!card.canAttach && (
        <p className="text-[11px] text-themed-dim">
          This video has no shareable link, so it can&apos;t be attached as a
          reference{card.transcript ? ", but you can use its transcript." : "."}
        </p>
      )}

      <VideoDetailBody
        id={card.id}
        source="PUBLIC_CREATOR_VIDEO"
        platform={platform}
        posterUrl={posterUrl}
        postUrl={card.postUrl ?? undefined}
        title={snapshot.title?.trim() || "Untitled"}
        subtitle={
          <>
            <span className="uppercase tracking-wider">
              {snapshot.platform ?? "-"}
            </span>
            {externalHref && (
              <a
                href={externalHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline"
              >
                {viewOnLabel(snapshot.platform)}
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </>
        }
        // No left-column `actions`: this surface's controls live in the
        // full-width toolbar above.
        transcript={effectiveTranscript}
        onStoredTranscript={setStoredTranscript}
      />
    </div>
  );
}
