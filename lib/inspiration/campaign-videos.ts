/**
 * Campaign inspiration videos → unified picker rows.
 *
 * The reference-video picker (`InspirationPickerPanel`) shows a catalogue of
 * `TrendVideo` / `PublicCreatorVideo` rows (each a real `ReferenceVideoType`).
 * A campaign ALSO has its own scraped competitor videos (model
 * `PublicCreatorVideo` under an `InspirationSource`), served by
 * `GET /api/campaigns/[id]/inspiration` as `{ sources: [...] }`.
 *
 * To let a creator attach one of THOSE as a reference, we DON'T invent a third
 * `ReferenceVideoType` (that would force a Prisma enum migration + plumb a new
 * type through the attach route, snapshot decoder, viewer, and retry/copy
 * paths). Instead a campaign row is a UI-only `source: "campaign"` card that
 * attaches by POSTing its `postUrl` to the existing
 * `POST /api/posts/[id]/reference-video/from-url` route — which validates the
 * URL, reuses/creates a library row, and returns the canonical
 * `{ referenceVideoType, referenceVideoId, referenceVideoSnapshot }`.
 *
 * This module is PURE (no React, no Prisma client, no `fetch`) so it is unit
 * testable in the mirror and safe to import from anywhere.
 */

export type CampaignInspirationPlatform = "INSTAGRAM" | "TIKTOK";

/** One scraped video as returned by `GET /api/campaigns/[id]/inspiration`. */
export interface CampaignInspirationVideoWire {
  readonly id: string;
  readonly platformVideoId: string;
  readonly caption: string | null;
  readonly thumbnailUrl: string | null;
  readonly postUrl: string | null;
  readonly viewCount: number;
  readonly likeCount: number;
  readonly commentCount: number;
  /** ISO 8601 string (the API serialises a DateTime). */
  readonly postedAt: string;
  readonly transcript: string | null;
}

/** One scraped source (a competitor account) with its videos. */
export interface CampaignInspirationSourceWire {
  readonly id: string;
  readonly platform: CampaignInspirationPlatform;
  readonly username: string;
  readonly lastScrapedAt: string | null;
  readonly scrapeError: string | null;
  readonly publicCreatorId?: string | null;
  /** MANUAL = creator-added; CAMPAIGN = auto-synced. Omitted → CAMPAIGN. */
  readonly origin?: "MANUAL" | "CAMPAIGN" | null;
  /** Drives the Same niche filter — matches campaignNicheId when set. */
  readonly popularNicheId?: string | null;
  readonly videos: readonly CampaignInspirationVideoWire[];
}

/**
 * A campaign inspiration video, normalised into the shape the unified picker
 * grid renders. Discriminated by `source: "campaign"` so the panel can tell it
 * apart from catalogue `ReferenceVideoCard`s (which carry a real enum `type`).
 */
export interface CampaignVideoCard {
  readonly source: "campaign";
  readonly id: string;
  readonly sourceId: string;
  readonly sourceUsername: string;
  readonly platform: CampaignInspirationPlatform;
  readonly caption: string | null;
  readonly thumbnailUrl: string | null;
  /** The permalink we feed to `from-url` to attach. Null ⇒ cannot attach. */
  readonly postUrl: string | null;
  readonly viewCount: number;
  readonly likeCount: number;
  readonly postedAt: string;
  readonly transcript: string | null;
  /**
   * Whether an "Attach as reference" action should be offered. Requires a
   * non-empty `postUrl`; the server STILL re-validates the URL allowlist
   * (HTTP(S) TikTok/Instagram/YouTube) — this only hides the action when there
   * is no link at all so we never offer a guaranteed-failing attach.
   */
  readonly canAttach: boolean;
}

function safeCount(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Flatten + de-duplicate the campaign inspiration sources into a single,
 * newest-first list of cards. De-duped by video `id` (the same scraped video
 * can surface under more than one source row), tie-broken by `id` for a stable
 * deterministic order even when two videos share a `postedAt`.
 */
export function normaliseCampaignVideos(
  sources: readonly CampaignInspirationSourceWire[] | null | undefined,
): CampaignVideoCard[] {
  if (!sources || sources.length === 0) return [];
  const seen = new Set<string>();
  const out: CampaignVideoCard[] = [];
  for (const s of sources) {
    for (const v of s.videos ?? []) {
      if (!v || typeof v.id !== "string" || v.id.length === 0) continue;
      if (seen.has(v.id)) continue;
      seen.add(v.id);
      const postUrl =
        typeof v.postUrl === "string" && v.postUrl.trim().length > 0
          ? v.postUrl.trim()
          : null;
      out.push({
        source: "campaign",
        id: v.id,
        sourceId: s.id,
        sourceUsername: s.username,
        platform: s.platform,
        caption: v.caption ?? null,
        thumbnailUrl: v.thumbnailUrl ?? null,
        postUrl,
        viewCount: safeCount(v.viewCount),
        likeCount: safeCount(v.likeCount),
        postedAt: v.postedAt,
        transcript:
          typeof v.transcript === "string" && v.transcript.trim().length > 0
            ? v.transcript
            : null,
        canAttach: postUrl !== null,
      });
    }
  }
  out.sort((a, b) => {
    if (a.postedAt !== b.postedAt) return a.postedAt < b.postedAt ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return out;
}

/**
 * Is this source still mid-scrape? Mirrors `InspirationSection`'s rule: no
 * videos yet AND never scraped. A set `scrapeError` or `lastScrapedAt`
 * (even with zero videos) means the scrape finished — stop the spinner.
 */
export function isCampaignSourceScraping(
  s: Pick<CampaignInspirationSourceWire, "videos" | "lastScrapedAt" | "scrapeError">,
): boolean {
  if (s.scrapeError) return false;
  return (s.videos?.length ?? 0) === 0 && !s.lastScrapedAt;
}

/**
 * Build the EXACT body for the from-url attach POST. Strict `{ url }` — the
 * route rejects anything else and resolves the canonical reference server-side
 * (never trust a client snapshot). Returns null when the card has no postUrl.
 */
export function buildCampaignAttachBody(
  card: Pick<CampaignVideoCard, "postUrl">,
): { url: string } | null {
  if (!card.postUrl) return null;
  return { url: card.postUrl };
}
