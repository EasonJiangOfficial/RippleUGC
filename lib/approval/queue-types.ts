/**
 * Client-safe shapes for the on-site approval queue (Auto Feedback UI).
 *
 * Mirrors the JSON returned by GET /api/brand/approval. Pure types — NO server
 * imports — so client components (the queue page + cards) and their tests share
 * one definition without dragging Prisma into the browser bundle.
 */

export interface ApprovalQueueTarget {
  readonly id: string;
  readonly connectedAccount: {
    readonly id: string;
    readonly platform: string;
    readonly username: string;
  } | null;
}

export interface ApprovalQueuePost {
  readonly id: string;
  readonly description: string | null;
  readonly scheduledAt: string;
  readonly rejectionReason: string | null;
  readonly createdAt: string;
  readonly user: {
    readonly id: string;
    readonly name: string | null;
    readonly email: string;
  } | null;
  readonly campaign: {
    readonly id: string;
    readonly name: string;
  } | null;
  readonly video: {
    readonly id: string;
    readonly filename: string;
    /** Signed, short-TTL preview URL (null when the object is missing). */
    readonly videoUrl: string | null;
  } | null;
  readonly targets: readonly ApprovalQueueTarget[];
  /**
   * True when Approve will debit the creator's boosted credits.
   * Optional so older cached payloads still typecheck; absent ⇒ no spend.
   */
  readonly premiumRail?: boolean;
  /** Billed Instagram -> Facebook crossposts (one more unit each). Absent ⇒ 0. */
  readonly facebookCrosspostUnits?: number;
}

/** Display name for the creator who submitted a held post. */
export function approvalCreatorName(post: ApprovalQueuePost): string {
  return post.user?.name ?? post.user?.email ?? "Unknown creator";
}

/** Distinct platforms a held post targets, upper-cased + de-duplicated. */
export function approvalPlatforms(post: ApprovalQueuePost): string[] {
  const seen = new Set<string>();
  for (const t of post.targets) {
    const p = t.connectedAccount?.platform;
    if (p) seen.add(p.toUpperCase());
  }
  return [...seen];
}
