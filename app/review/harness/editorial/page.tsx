/**
 * Visual-verification harness — the EDITORIAL redesign candidate for
 * `/review/[token]`. See `e2e/visual/README.md` for the harness convention.
 *
 * Gated out of production builds exactly like the sibling `public-review`
 * harness: `next build` / `next start` / any Vercel deploy run with
 * NODE_ENV=production, so this route only exists under `next dev`.
 *
 * WHY THIS ONE READS THE DATABASE and the sibling harness does not: the owner's
 * complaint is that the REAL page is bland, so a candidate built on invented
 * fixtures proves nothing. This reads one real post from the local disposable
 * copy of the database and renders it. It is a read-only SELECT, and there is
 * no approve or deny transport wired at all, so a screenshot can never publish
 * to a live social account.
 *
 * Query params:
 *   ?token=<reviewPublicId>  which real post to render. Defaults to a real
 *                            PENDING_APPROVAL row.
 *   ?status=PENDING          render the decision UI against a post whose real
 *                            status is terminal. Labelled, never silent.
 *   ?ref=<postId>            borrow the reference video attached to ANOTHER
 *                            real post. Needed because only 1 of 925 tokened
 *                            posts has a reference of its own, so without this
 *                            the reference module could not be captured at all.
 *   ?noref=1                 suppress the reference, to prove the layout does
 *                            not collapse without one.
 */
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getPublicUrl } from "@/lib/storage-url";
import { EditorialReview } from "@/components/review/EditorialReview";
import type {
  EditorialReviewData,
  EditorialReference,
} from "@/components/review/editorial-types";

export const dynamic = "force-dynamic";

/** A real PENDING_APPROVAL row in the local copy. */
const DEFAULT_TOKEN = "a0e664d76309feac220aa3da118d73ab";

/**
 * The local copy hands out bare-bucket S3 URLs, which answer 403 without
 * credentials. Production serves the same object keys from the CDN. Rewriting
 * the host is what lets a local capture show the real poster frame instead of
 * an empty box, and it is confined to this dev-only harness.
 */
function viaCdn(url: string | null): string | null {
  if (!url) return null;
  return url.replace(
    /^https:\/\/[^/]*\.s3\.[^/]*\.amazonaws\.com/,
    "https://media.rippleugc.com",
  );
}

function publicUrlOrNull(path: string | null | undefined): string | null {
  if (!path) return null;
  try {
    return viaCdn(getPublicUrl(path));
  } catch {
    return null;
  }
}

/** Coarse public status, mirroring `toPublicStatus` closely enough to look at. */
function coarseStatus(status: string): string {
  if (status === "PENDING_APPROVAL") return "PENDING";
  if (status === "PUBLISHED" || status === "PARTIALLY_PUBLISHED")
    return "ALREADY_PUBLISHED";
  if (status === "SCHEDULED" || status === "PUBLISHING")
    return "SCHEDULED_NO_APPROVAL_NEEDED";
  return "CLOSED";
}

/**
 * Resolve the reference video: snapshot for the durable half, a live lookup
 * for the metrics. The lookup is allowed to miss — the source tables churn and
 * roughly a quarter of PUBLIC_CREATOR_VIDEO references no longer have a
 * surviving row, which is exactly why every metric is nullable.
 */
async function loadReference(post: {
  referenceVideoType: string | null;
  referenceVideoId: string | null;
  referenceVideoSnapshot: unknown;
}): Promise<EditorialReference | null> {
  const { referenceVideoType: type, referenceVideoId: id } = post;
  if (!type || !id) return null;

  const snap = (post.referenceVideoSnapshot ?? {}) as Record<string, unknown>;
  const str = (k: string): string | null =>
    typeof snap[k] === "string" ? (snap[k] as string) : null;

  let creatorHandle: string | null = null;
  let views: number | null = null;
  let likes: number | null = null;
  let comments: number | null = null;

  if (type === "TREND_VIDEO") {
    const row = await prisma.trendVideo.findUnique({
      where: { id },
      select: {
        creatorHandle: true,
        viewCount: true,
        likeCount: true,
        commentCount: true,
      },
    });
    if (row) {
      creatorHandle = row.creatorHandle;
      views = row.viewCount;
      likes = row.likeCount;
      comments = row.commentCount;
    }
  } else if (type === "PUBLIC_CREATOR_VIDEO") {
    const row = await prisma.publicCreatorVideo.findUnique({
      where: { id },
      select: {
        viewCount: true,
        likeCount: true,
        commentCount: true,
        creator: { select: { username: true } },
      },
    });
    if (row) {
      creatorHandle = row.creator?.username ?? null;
      views = row.viewCount;
      likes = row.likeCount;
      comments = row.commentCount;
    }
  }

  return {
    title: str("title"),
    thumbnailUrl: viaCdn(str("thumbnailUrl")),
    postUrl: str("postUrl"),
    platform: str("platform"),
    creatorHandle,
    views,
    likes,
    comments,
  };
}

const POST_SELECT = {
  id: true,
  status: true,
  description: true,
  hashtags: true,
  scheduledAt: true,
  reviewLinkExpiresAt: true,
  reviewFeedback: true,
  referenceVideoType: true,
  referenceVideoId: true,
  referenceVideoSnapshot: true,
  user: { select: { name: true } },
  campaign: { select: { name: true, logo: true, defaultHashtags: true } },
  video: { select: { storagePath: true, thumbnailPath: true } },
  targets: { select: { connectedAccount: { select: { platform: true } } } },
} as const;

export default async function EditorialHarnessPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const params = await searchParams;
  const one = (k: string): string | undefined => {
    const v = params[k];
    return Array.isArray(v) ? v[0] : v;
  };

  const post = await prisma.scheduledPost.findFirst({
    where: { reviewPublicId: one("token") ?? DEFAULT_TOKEN },
    select: POST_SELECT,
  });
  if (!post) notFound();

  // Reference: the post's own, or another real post's when asked to borrow one.
  let reference: EditorialReference | null = null;
  if (one("noref") !== "1") {
    const borrowFrom = one("ref");
    const source = borrowFrom
      ? await prisma.scheduledPost.findUnique({
          where: { id: borrowFrom },
          select: {
            referenceVideoType: true,
            referenceVideoId: true,
            referenceVideoSnapshot: true,
          },
        })
      : post;
    if (source) reference = await loadReference(source);
  }

  // What actually publishes is the post's own tags, falling back to the
  // campaign default — the same resolution `resolvePublishHashtags` performs
  // at publish time. Showing the post's tags alone would under-report.
  const rawTags = post.hashtags?.trim()
    ? post.hashtags
    : (post.campaign?.defaultHashtags ?? "");

  const platforms = [
    ...new Set(
      post.targets
        .map((t) => t.connectedAccount?.platform)
        .filter((p): p is NonNullable<typeof p> => Boolean(p))
        .map((p) => String(p).toUpperCase()),
    ),
  ];

  const status = one("status") ?? coarseStatus(post.status);

  const data: EditorialReviewData = {
    status,
    availableActions:
      status === "PENDING" ? ["APPROVE", "DENY", "FEEDBACK"] : [],
    campaignName: post.campaign?.name ?? null,
    campaignLogoUrl: publicUrlOrNull(post.campaign?.logo),
    caption: post.description ?? "",
    hashtags: rawTags.split(/\s+/).filter(Boolean),
    creatorName: post.user?.name ?? null,
    videoUrl: publicUrlOrNull(post.video?.storagePath),
    thumbnailUrl: publicUrlOrNull(post.video?.thumbnailPath),
    platforms,
    scheduledAt: post.scheduledAt?.toISOString() ?? null,
    submittedFeedback: post.reviewFeedback ?? null,
    expiresAt:
      post.reviewLinkExpiresAt?.toISOString() ?? new Date().toISOString(),
    reference,
  };

  return <EditorialReview data={data} />;
}
