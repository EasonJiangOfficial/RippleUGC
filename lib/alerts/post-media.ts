/**
 * Preview media for a POST-REFERENCING creator-trend alert (Discord card).
 *
 * A trend alert that references a specific post — BREAKOUT_POST, which stores
 * `context.postId` (and keys its row on a `#<postId>` period suffix) — can carry
 * that post's OWN media into the Discord embed:
 *
 *   1. SOURCE VIDEO — a post published THROUGH RippleUGC has the chain
 *      `PlatformPost → PostTarget → ScheduledPost → Video` with an S3
 *      `storagePath`. When that video exists AND is within Discord's bot-upload
 *      cap ({@link MAX_DISCORD_UPLOAD_BYTES}), download the bytes so the card
 *      plays the video INLINE (uploaded as a multipart file).
 *   2. THUMBNAIL — otherwise (a scraped/feed-synced post with no source video,
 *      or an oversized/unreadable one) fall back to a publicly-fetchable
 *      thumbnail URL (the self-healing PlatformPost thumbnail), rendered as
 *      `embed.image.url`.
 *   3. NONE — neither available ⇒ the card sends text-only.
 *
 * MONEY-FREE: selects ONLY post identity + media columns (never a pay/earnings
 * snapshot). The alert copy itself already shows views/multiplier only — this
 * adds the post's own video/thumbnail and no numbers.
 *
 * ORG-SCOPED: the post must belong to a creator who is a member of `orgId`
 * (defense-in-depth — the postId originates from the org's own trend scan, but
 * a scoped lookup means a foreign/tampered id resolves to `none`, never leaks).
 *
 * BEST-EFFORT: every failure resolves to `{ kind: "none" }` and NEVER throws, so
 * a missing / oversized / unreadable video can never break the alert send.
 */
import { prisma } from "@/lib/prisma";
import { downloadFile } from "@/lib/storage";
import { resolvePublicThumbnailUrl } from "@/lib/platform-posts/thumbnail-heal";

/**
 * Discord bot upload cap. Unboosted servers accept ~8 MB attachments; we stay
 * at 8 MB rather than the 25 MB API max so the inline video plays on every
 * server regardless of boost tier. A larger source video falls back to the
 * thumbnail instead of a rejected upload.
 */
export const MAX_DISCORD_UPLOAD_BYTES = 8 * 1024 * 1024;

/** The resolved media decision for a post-referencing alert card. */
export type AlertPostMedia =
  | { kind: "video"; filename: string; bytes: Uint8Array; contentType: string }
  | { kind: "thumbnail"; imageUrl: string }
  | { kind: "none" };

/**
 * Pull a post id out of a stored alert `context` blob. Any post-referencing
 * alert type (today: BREAKOUT_POST) stores it under `postId`; a non-string /
 * missing value yields null (the card then sends without media). Never throws.
 */
export function extractAlertPostId(context: unknown): string | null {
  if (!context || typeof context !== "object" || Array.isArray(context)) {
    return null;
  }
  const pid = (context as Record<string, unknown>).postId;
  return typeof pid === "string" && pid.trim().length > 0 ? pid : null;
}

/** Attachment filename — extension drives Discord's inline playback. */
function videoAttachmentName(mimeType: string | null): string {
  const ext = mimeType === "video/quicktime" ? "mov" : "mp4";
  return `post-preview.${ext}`;
}

/**
 * Resolve a post-referencing alert's preview media, org-scoped and best-effort.
 * See the file header for the video → thumbnail → none decision + guarantees.
 */
export async function resolveAlertPostMedia(
  postId: string,
  orgId: string,
): Promise<AlertPostMedia> {
  try {
    if (typeof postId !== "string" || postId.trim().length === 0) {
      return { kind: "none" };
    }

    // MONEY-FREE, ORG-SCOPED select: post identity + media only, and only when
    // the post belongs to a creator who is a member of this org.
    const post = await prisma.platformPost.findFirst({
      where: {
        id: postId,
        connectedAccount: {
          user: { creatorMemberships: { some: { brandId: orgId } } },
        },
      },
      select: {
        id: true,
        platform: true,
        platformPostId: true,
        mediaUrl: true,
        permalinkUrl: true,
        // Source video (only for posts published THROUGH RippleUGC).
        scheduledPostTarget: {
          select: {
            scheduledPost: {
              select: {
                video: {
                  select: {
                    storagePath: true,
                    sizeBytes: true,
                    mimeType: true,
                  },
                },
              },
            },
          },
        },
        connectedAccount: {
          select: { username: true, provider: true, accessToken: true },
        },
      },
    });
    if (!post) return { kind: "none" };

    // 1. SOURCE VIDEO within the upload cap → download + attach (plays inline).
    const video = post.scheduledPostTarget?.scheduledPost?.video ?? null;
    if (video?.storagePath) {
      // Pre-check the STORED size before touching S3 (avoids downloading a
      // huge file only to discard it). Re-check the real byte length after.
      const declaredSize = Number(video.sizeBytes);
      const withinCapByDeclared =
        !Number.isFinite(declaredSize) || // unknown size → let the byte check decide
        (declaredSize > 0 && declaredSize <= MAX_DISCORD_UPLOAD_BYTES);
      if (withinCapByDeclared) {
        try {
          const blob = await downloadFile(video.storagePath);
          const bytes = new Uint8Array(await blob.arrayBuffer());
          if (
            bytes.byteLength > 0 &&
            bytes.byteLength <= MAX_DISCORD_UPLOAD_BYTES
          ) {
            return {
              kind: "video",
              filename: videoAttachmentName(video.mimeType),
              bytes,
              contentType: video.mimeType || "video/mp4",
            };
          }
          // oversized-once-downloaded → fall through to the thumbnail
        } catch {
          // download failure → fall through to the thumbnail
        }
      }
    }

    // 2. THUMBNAIL fallback — a live, publicly-fetchable https URL Discord loads.
    try {
      const imageUrl = await resolvePublicThumbnailUrl({
        id: post.id,
        platform: post.platform,
        platformPostId: post.platformPostId,
        mediaUrl: post.mediaUrl,
        permalinkUrl: post.permalinkUrl,
        account: {
          username: post.connectedAccount.username,
          provider: post.connectedAccount.provider,
          accessToken: post.connectedAccount.accessToken,
        },
      });
      if (imageUrl && /^https:\/\//i.test(imageUrl)) {
        return { kind: "thumbnail", imageUrl };
      }
    } catch {
      // thumbnail resolution failure → send the card with no media
    }

    return { kind: "none" };
  } catch {
    // Any unexpected failure never breaks the alert send.
    return { kind: "none" };
  }
}
