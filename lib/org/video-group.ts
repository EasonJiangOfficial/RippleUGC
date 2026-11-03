/**
 * ONE video, however many platforms it went out on.
 *
 * Owner, 2026-10-28: "each block should be data from all the different
 * platforms the video was posted on. It shouldn't be a block per platform."
 *
 * The Videos card (lib/community/dashboard/content.ts, per-creator path) and
 * the coach slideout (lib/org/post-detail.ts) both group a creator's synced
 * rows here, so the tile's numbers and the slideout's numbers are the same
 * best-platform figures over the same rows.
 *
 * Two rows are the same VIDEO when they are joined, transitively, by any of:
 *  - the same clip: one permalink ({@link clipKey}, the rule the calendar and
 *    pay use for a boosted deal's PARTNER + Post-for-Me rail pair), or the same
 *    platform post id (one post fetched by two providers,
 *    lib/platform-post-identity.ts);
 *  - the same UnifiedVideo (the cross-platform matcher linked them);
 *  - the same Ripple scheduled post (one post published to several platforms,
 *    the edge pay's lib/video-identity.ts uses; a Facebook crosspost leg rides
 *    its Instagram target's scheduled post).
 * The matchers' caption and posting-time heuristics are deliberately NOT
 * here: they ignore MatchExclusion and feed pay. Rows with no shared edge stay
 * apart, which is also how a manual unmatch is respected.
 *
 * Within one clip the copies are the SAME post, so the most-viewed copy counts
 * and the rest are dropped (max, never sum). Across clips the video's figures
 * are its BEST platform copy, never the sum. Owner, 2026-11-03: "for views on a
 * vid dont combine them it should be the max out of teh platfroms". Each count
 * (views, likes, comments, shares, saves) is the max over the clips; that is
 * the same best-per-video rule creator totals and pay use
 * (bestViewsByVideo, lib/community/dashboard/top-creators.ts; video.bestViews,
 * lib/pay-aggregate.ts). The per-clip rows in `clips` stay each platform's own.
 *
 * PURE: no Prisma, no I/O, no mutation of inputs.
 */
import { clipKey, clipSearchToken } from "@/lib/finances/cross-rail-dedupe";
import { metricReported } from "@/lib/platform-metric-support";

export interface SameVideoInputRow {
  /** PlatformPost row id. */
  id: string;
  platform: string;
  platformPostId: string;
  permalinkUrl: string | null;
  connectedAccountId?: string | null;
  /** The posting account's current UGC deal (ConnectedAccount.campaignId). */
  campaignId: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  savedCount: number;
  postedAt: Date | null;
  unifiedVideoId: string | null;
  /** `scheduledPostTarget?.scheduledPostId ?? facebookCrosspostTarget?.scheduledPostId`. */
  scheduledPostId: string | null;
}

/** A video's figures: each is the best platform copy's (max), never a sum. */
export interface VideoTotals {
  views: number;
  likes: number;
  comments: number;
  /** Best (max) over the clips whose platform reports shares; null when none does. */
  shares: number | null;
  /** Best (max) over the clips whose platform reports saves; null when none does. */
  saves: number | null;
  /** (likes + comments) / views; null at 0 views. */
  engagementRate: number | null;
}

export interface SameVideoGroup<R extends SameVideoInputRow = SameVideoInputRow> {
  /** Every row of the video, rail and provider duplicates included, ascending. */
  memberIds: string[];
  /** The most-viewed clip; ties go to the higher id (the calendar's rule, lib/targets/daily-target.ts). */
  representative: R;
  /** Every platform of the video, in display order. */
  platforms: string[];
  /** The representative's UGC deal: the deal the calendar dates this video on. */
  dealId: string | null;
  /** Earliest member postedAt; null only when no member has one. */
  firstPostedAt: Date | null;
  /** Every member's postedAt (nulls dropped), for range checks. */
  memberPostedAt: Date[];
  totals: VideoTotals;
  /** One row per platform copy (each clip's most-viewed row), oldest first. */
  clips: R[];
  /** Per entry of `clips`, every row id of that clip (its rail / provider duplicates). */
  clipMemberIds: string[][];
}

/** Display order of the four synced platforms; anything else sorts after. */
const PLATFORM_ORDER = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"];

function platformRank(p: string): number {
  const i = PLATFORM_ORDER.indexOf(p);
  return i === -1 ? PLATFORM_ORDER.length : i;
}

/**
 * The clip identity of a permalink, or null. A permalink with no last path
 * segment (`https://www.tiktok.com/`) names no clip, so it never joins rows:
 * the same guard the slideout's group read applies before it searches.
 */
function validClip(platform: string, permalink: string | null): string | null {
  const key = clipKey(platform, permalink);
  return key && clipSearchToken(permalink) ? key : null;
}

class Dsu {
  private readonly parent = new Map<string, string>();
  add(x: string): void {
    if (!this.parent.has(x)) this.parent.set(x, x);
  }
  find(x: string): string {
    let root = x;
    while (this.parent.get(root) !== root) root = this.parent.get(root)!;
    let cur = x;
    while (cur !== root) {
      const next = this.parent.get(cur)!;
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb < ra ? ra : rb, rb < ra ? rb : ra);
  }
}

function unionShared<R extends SameVideoInputRow>(
  sets: readonly Dsu[],
  rows: readonly R[],
  key: (r: R) => string | null,
): void {
  const anchor = new Map<string, string>();
  for (const r of rows) {
    const k = key(r);
    if (!k) continue;
    const a = anchor.get(k);
    if (a === undefined) anchor.set(k, r.id);
    else for (const s of sets) s.union(a, r.id);
  }
}

/** Most views wins; `preferHigherId` decides an exact tie. */
function mostViewed<R extends SameVideoInputRow>(rows: readonly R[], preferHigherId: boolean): R {
  return rows.reduce((a, b) => {
    if (b.viewCount !== a.viewCount) return b.viewCount > a.viewCount ? b : a;
    return preferHigherId === (b.id > a.id) ? b : a;
  });
}

const time = (d: Date | null): number => d?.getTime() ?? 0;

/** Max of a metric over the clips whose platform reports it; null when none does. */
function reportedMax<R extends SameVideoInputRow>(
  clips: readonly R[],
  metric: "shares" | "saves",
): number | null {
  const reporting = clips.filter((c) => metricReported(c.platform, metric));
  if (reporting.length === 0) return null;
  return Math.max(...reporting.map((c) => (metric === "shares" ? c.shareCount : c.savedCount)));
}

/**
 * Group rows into videos. Groups come back in the order their first row was
 * seen, so a caller that pinned a deterministic read order keeps it.
 */
export function groupSameVideo<R extends SameVideoInputRow>(rows: readonly R[]): SameVideoGroup<R>[] {
  const video = new Dsu();
  const clip = new Dsu();
  for (const r of rows) {
    video.add(r.id);
    clip.add(r.id);
  }
  // Clip edges join both the clip and the video; the two cross-post edges
  // join only the video.
  unionShared([video, clip], rows, (r) => {
    const k = validClip(r.platform, r.permalinkUrl);
    return k ? `clip:${k}` : null;
  });
  unionShared([video, clip], rows, (r) =>
    r.platformPostId ? `post:${r.platform}::${r.platformPostId}` : null,
  );
  unionShared([video], rows, (r) => r.unifiedVideoId || null);
  unionShared([video], rows, (r) => r.scheduledPostId || null);

  const byVideo = new Map<string, R[]>();
  for (const r of rows) {
    const root = video.find(r.id);
    const list = byVideo.get(root);
    if (list) list.push(r);
    else byVideo.set(root, [r]);
  }

  const out: SameVideoGroup<R>[] = [];
  for (const members of byVideo.values()) {
    const byClip = new Map<string, R[]>();
    for (const r of members) {
      const root = clip.find(r.id);
      const list = byClip.get(root);
      if (list) list.push(r);
      else byClip.set(root, [r]);
    }
    const clipped = [...byClip.values()]
      .map((copies) => ({ rep: mostViewed(copies, false), ids: copies.map((c) => c.id).sort() }))
      .sort(
        (a, b) =>
          time(a.rep.postedAt) - time(b.rep.postedAt) || (a.rep.id < b.rep.id ? -1 : a.rep.id > b.rep.id ? 1 : 0),
      );
    const clips = clipped.map((c) => c.rep);
    const representative = mostViewed(clips, true);
    const memberPostedAt = members.map((m) => m.postedAt).filter((d): d is Date => d instanceof Date);
    const firstPostedAt = memberPostedAt.reduce<Date | null>(
      (min, d) => (min === null || d.getTime() < min.getTime() ? d : min),
      null,
    );
    const views = Math.max(...clips.map((c) => c.viewCount));
    const likes = Math.max(...clips.map((c) => c.likeCount));
    const comments = Math.max(...clips.map((c) => c.commentCount));
    out.push({
      memberIds: members.map((m) => m.id).sort(),
      representative,
      platforms: [...new Set(clips.map((c) => c.platform))].sort(
        (a, b) => platformRank(a) - platformRank(b) || (a < b ? -1 : a > b ? 1 : 0),
      ),
      dealId: representative.campaignId,
      firstPostedAt,
      memberPostedAt,
      totals: {
        views,
        likes,
        comments,
        shares: reportedMax(clips, "shares"),
        saves: reportedMax(clips, "saves"),
        engagementRate: views > 0 ? (likes + comments) / views : null,
      },
      clips,
      clipMemberIds: clipped.map((c) => c.ids),
    });
  }
  return out;
}

/**
 * True when any member of the video was posted inside `[gte, lte]`; an open
 * window keeps every video. A cross-post whose best platform is outside the
 * window but whose other platform is inside still counts (the
 * `representativeDateInRange` rule, lib/brand/creator-videos.ts).
 */
export function postedInWindow(
  group: Pick<SameVideoGroup, "memberPostedAt">,
  window: { gte?: Date; lte?: Date },
): boolean {
  if (!window.gte && !window.lte) return true;
  const lo = window.gte?.getTime() ?? -Infinity;
  const hi = window.lte?.getTime() ?? Infinity;
  return group.memberPostedAt.some((d) => d.getTime() >= lo && d.getTime() <= hi);
}
