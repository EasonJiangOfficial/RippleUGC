import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { resolveReviewLink } from "@/lib/review-link/resolve";
import { toPublicReviewView } from "@/lib/review-link/public-view";
import { resolvePublishHashtags } from "@/lib/posts/final-caption";
import { decodeSnapshot } from "@/lib/planner/reference-video";
import {
  CinemaReview,
  CinemaDeadLink,
} from "@/components/public-review/CinemaReview";
import type {
  CinemaReference,
  CinemaReviewData,
  ReviewPlatform,
} from "@/components/public-review/cinema-types";

/**
 * Visual-verification harness — the CINEMA candidate for /review/[token].
 * See `e2e/visual/README.md` for the harness convention.
 *
 * Gated out of production builds exactly like its siblings: this route only
 * renders under `next dev`.
 *
 * UNLIKE `/review/harness/public-review`, this one is fed by the LOCAL
 * DATABASE COPY rather than fixtures. The owner's complaint is that the real
 * page is bland with real content in it, so a candidate proved against
 * invented content proves nothing. It resolves a real token through the real
 * `resolveReviewLink` + `toPublicReviewView` path, then adds the four fields
 * the live wire shape withholds.
 *
 *   ?token=<32 hex>   which review link to render (defaults to a real pending
 *                     one in the local copy)
 *   ?ref=<id>         graft a real TrendVideo / PublicCreatorVideo onto the
 *                     post, to exercise the reference block. Only ONE post in
 *                     the whole snapshot has both a review token and a
 *                     reference, and it is FAILED, so without this the
 *                     reference module cannot be seen in an actionable state.
 *                     The row it renders is real; only the join is synthetic.
 *
 * NOTE the approve / deny buttons POST to the REAL public endpoint. That is
 * deliberate (the candidate has to be a working page, not a picture of one)
 * and safe here only because `.env.local` in this worktree points at the
 * disposable local copy. Do not point this harness at production.
 */

/** A real PENDING link in the local copy. */
const DEFAULT_TOKEN = "7c92144126dde3751b36dcbeebba4267";

/**
 * The local copy hands out private S3 object URLs, which 403 without a
 * signature. Production serves the same objects from the public CDN, which is
 * what `getPublicUrl` returns when `NEXT_PUBLIC_MEDIA_URL` is configured. Map
 * the host so the harness plays the real video instead of a black rectangle.
 * Dev-only, and it never changes the object key.
 */
function toCdn(url: string | null): string | null {
  if (!url) return null;
  return url.replace(
    /^https:\/\/[a-z0-9.-]*\.s3\.[a-z0-9-]+\.amazonaws\.com/i,
    "https://media.rippleugc.com",
  );
}

/**
 * A reference thumbnail is only usable on an ANONYMOUS page if it is an
 * absolute public URL. Many rows store `/api/thumbnail?id=...`, and that route
 * calls `requireSession`: rendering it here would 401 into a broken frame and
 * would link an authenticated internal endpoint from a public surface.
 */
function publicThumb(url: string | null | undefined): string | null {
  return url && /^https?:\/\//i.test(url) ? url : null;
}

/** Live stats for a reference, from whichever of the two source tables holds it. */
async function liveReference(
  type: string | null,
  id: string | null,
): Promise<Partial<CinemaReference> | null> {
  if (!id) return null;
  if (type === "TREND_VIDEO") {
    const row = await prisma.trendVideo.findUnique({
      where: { id },
      select: {
        caption: true,
        thumbnailUrl: true,
        postUrl: true,
        platform: true,
        creatorHandle: true,
        viewCount: true,
        likeCount: true,
        commentCount: true,
      },
    });
    if (!row) return null;
    return {
      title: row.caption,
      thumbnailUrl: publicThumb(row.thumbnailUrl),
      postUrl: row.postUrl,
      platform: row.platform,
      creatorHandle: row.creatorHandle,
      viewCount: row.viewCount,
      likeCount: row.likeCount,
      commentCount: row.commentCount,
    };
  }
  const row = await prisma.publicCreatorVideo.findUnique({
    where: { id },
    select: {
      caption: true,
      thumbnailUrl: true,
      postUrl: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      // Platform lives on the CREATOR row for this model, unlike TrendVideo.
      // Username + platform enum only. No profile picture, no follower count.
      creator: { select: { username: true, platform: true } },
    },
  });
  if (!row) return null;
  return {
    title: row.caption,
    thumbnailUrl: publicThumb(row.thumbnailUrl),
    postUrl: row.postUrl,
    platform: row.creator?.platform ?? null,
    creatorHandle: row.creator?.username ?? null,
    viewCount: row.viewCount,
    likeCount: row.likeCount,
    commentCount: row.commentCount,
  };
}

export default async function CinemaHarnessPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const sp = await searchParams;
  const one = (v: string | string[] | undefined) =>
    Array.isArray(v) ? v[0] : v;
  const token = one(sp.token) ?? DEFAULT_TOKEN;
  const refOverride = one(sp.ref) ?? null;

  const resolved = await resolveReviewLink(token);
  if (resolved.kind === "NOT_FOUND") return <CinemaDeadLink state="INVALID" />;
  if (resolved.kind === "UNAVAILABLE")
    return <CinemaDeadLink state={resolved.state} />;

  const base = toPublicReviewView(resolved.row);

  /**
   * The extra columns, in ONE narrow select. Nothing here is on the privacy
   * denylist: no pay, no notes, no ids, no account handles, no OAuth material.
   * `PostTarget` is joined for the platform ENUM only.
   */
  const extra = await prisma.scheduledPost.findFirst({
    where: { reviewPublicId: token },
    select: {
      hashtags: true,
      scheduledAt: true,
      referenceVideoType: true,
      referenceVideoId: true,
      referenceVideoSnapshot: true,
      campaign: { select: { defaultHashtags: true } },
      targets: {
        select: { connectedAccount: { select: { platform: true } } },
      },
    },
  });

  const tagLine = resolvePublishHashtags(
    extra?.hashtags,
    extra?.campaign?.defaultHashtags,
  );
  const hashtags = (tagLine ?? "").split(/\s+/).filter(Boolean);

  const platforms = Array.from(
    new Set(
      (extra?.targets ?? [])
        .map((t) => t.connectedAccount?.platform)
        .filter((p): p is ReviewPlatform => p != null),
    ),
  );

  // Reference: snapshot first, live stats layered on top. Either half may be
  // missing, and the component renders cleanly with only one of them.
  const refType = refOverride
    ? ((await prisma.trendVideo.count({ where: { id: refOverride } })) > 0
        ? "TREND_VIDEO"
        : "PUBLIC_CREATOR_VIDEO")
    : (extra?.referenceVideoType ?? null);
  const refId = refOverride ?? extra?.referenceVideoId ?? null;
  const snap = refOverride
    ? null
    : decodeSnapshot(extra?.referenceVideoSnapshot ?? null);
  const live = await liveReference(refType, refId);

  const reference: CinemaReference | null =
    snap || live
      ? {
          title: snap?.title ?? live?.title ?? null,
          thumbnailUrl: publicThumb(snap?.thumbnailUrl) ?? live?.thumbnailUrl ?? null,
          postUrl: snap?.postUrl ?? live?.postUrl ?? null,
          platform: snap?.platform ?? live?.platform ?? null,
          creatorHandle: live?.creatorHandle ?? null,
          viewCount: live?.viewCount ?? null,
          likeCount: live?.likeCount ?? null,
          commentCount: live?.commentCount ?? null,
        }
      : null;

  // Formatted on the SERVER: locale + timezone formatting in the client would
  // produce a hydration text mismatch.
  const fmt = (d: Date, withTime: boolean) =>
    d.toLocaleString("en-US", {
      weekday: withTime ? "short" : undefined,
      month: "short",
      day: "numeric",
      ...(withTime ? { hour: "numeric", minute: "2-digit" } : { year: "numeric" }),
    });

  const data: CinemaReviewData = {
    ...base,
    videoUrl: toCdn(base.videoUrl),
    thumbnailUrl: toCdn(base.thumbnailUrl),
    hashtags,
    platforms,
    publishesAt: extra?.scheduledAt ? fmt(extra.scheduledAt, true) : null,
    expiresOn: fmt(new Date(base.expiresAt), false),
    reference,
  };

  return <CinemaReview token={token} review={data} />;
}
