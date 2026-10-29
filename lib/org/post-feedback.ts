/**
 * The coach feedback write path:
 * POST /api/org/members/[creatorId]/posts/[postId]/feedback (contract B).
 *
 * Owner, 2026-10-23: "if I enter feedback for a post it shuold notify the
 * creator in their channel the feedback along wiht the video preview and a link
 * to the video".
 *
 * ORDER, and why:
 *  1. Insert the PostFeedback row (discordStatus null = in flight). A replayed
 *     `clientKey` hits the (authorUserId, clientKey) unique key: the stored row
 *     comes back and NOTHING else runs, so a double-click or a retry makes one
 *     row, one notification and one send.
 *  2. In-app notification to the creator with `createInAppNotification`, never
 *     `createNotification` (that one also emails). Deduped on the feedback id.
 *  3. Discord, only to the creator's OWN mapped channel
 *     (`resolveDigestChannelId`). There is NO fallback to the org's shared
 *     channelId / feedbackChannelId / Wins channel: the feedback is personal.
 *     No connection -> NOT_CONNECTED, no mapping -> NO_CHANNEL, both saved.
 *  4. Store the outcome on the row.
 * A Discord failure never fails the request: the feedback is already saved.
 *
 * Local dev holds the LIVE bot token (resolveDiscordBotToken prefers env), so
 * every test of this file mocks Discord.
 */
import { prisma } from "@/lib/prisma";
import { createInAppNotification } from "@/lib/notification-service";
import {
  resolveDigestChannelId,
  resolveOrgDiscordConnection,
} from "@/lib/community/discord-digest";
import {
  quoteReason,
  sendDigestMessage,
  type DiscordEmbed,
  type DiscordFileAttachment,
} from "@/lib/messaging/discord";
import { MessagingApiError } from "@/lib/messaging/http";
import { describeDiscordSendError } from "@/lib/alerts/discord-error";
import { resolveAlertPostMedia } from "@/lib/alerts/post-media";
import { platformDisplayName } from "@/lib/platform-display";
import { formatCompact } from "@/lib/community/digest-compact";
import {
  FEEDBACK_SELECT,
  postVideoUrl,
  toFeedbackPayload,
  type OrgMemberGate,
  type PostFeedbackPayload,
  type PostInLens,
  type StoredDiscordStatus,
} from "@/lib/org/post-detail";

export const FEEDBACK_BODY_MAX = 2000;
export const CLIENT_KEY_MIN = 8;
export const CLIENT_KEY_MAX = 64;

export function parseFeedbackInput(
  raw: unknown,
):
  | { body: string; clientKey: string; error: null }
  | { body: null; clientKey: null; error: string } {
  const bad = (error: string) => ({ body: null, clientKey: null, error });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return bad("Invalid request body");
  }
  const { body, clientKey } = raw as { body?: unknown; clientKey?: unknown };
  if (typeof body !== "string") return bad("Feedback is required");
  const trimmed = body.trim();
  if (trimmed.length === 0) return bad("Feedback is required");
  if (trimmed.length > FEEDBACK_BODY_MAX) {
    return bad(`Feedback must be ${FEEDBACK_BODY_MAX} characters or fewer`);
  }
  if (
    typeof clientKey !== "string" ||
    clientKey.length < CLIENT_KEY_MIN ||
    clientKey.length > CLIENT_KEY_MAX
  ) {
    return bad("Invalid clientKey");
  }
  return { body: trimmed, clientKey, error: null };
}

/** Discord's embed description cap. */
const DESCRIPTION_MAX = 4096;
const CAPTION_MAX = 300;
const FEEDBACK_COLOR = 0x5865f2;

function clamp(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The card the creator sees in their channel. Pure. */
export function buildFeedbackEmbed({
  post,
  body,
  orgName,
  imageUrl,
}: {
  post: PostInLens;
  body: string;
  orgName: string;
  /** A public https thumbnail, when no video file rides along. */
  imageUrl: string | null;
}): DiscordEmbed {
  const videoUrl = postVideoUrl(post);
  const link = videoUrl ? `\n\n[Watch the video](${videoUrl})` : "";
  const caption = post.caption?.trim() ?? "";
  return {
    title: `Feedback on your ${platformDisplayName(post.platform)} post`,
    ...(videoUrl ? { url: videoUrl } : {}),
    // A 2000-char body of short lines grows past the cap once each line is quoted.
    description: clamp(quoteReason(body), DESCRIPTION_MAX - link.length) + link,
    color: FEEDBACK_COLOR,
    fields: [
      { name: "Views", value: formatCompact(post.viewCount), inline: true },
      { name: "Likes", value: formatCompact(post.likeCount), inline: true },
      { name: "Comments", value: formatCompact(post.commentCount), inline: true },
      ...(caption ? [{ name: "Caption", value: clamp(caption, CAPTION_MAX) }] : []),
    ],
    footer: { text: `From ${orgName}` },
    ...(imageUrl ? { image: { url: imageUrl } } : {}),
  };
}

export interface FeedbackDiscordOutcome {
  status: StoredDiscordStatus | "PENDING";
  /** The mapped, user-facing reason on FAILED. */
  error?: string;
}

async function deliverToDiscord(
  gate: OrgMemberGate,
  creatorId: string,
  post: PostInLens,
  body: string,
): Promise<{ status: StoredDiscordStatus; error?: string; messageId?: string }> {
  try {
    const conn = await resolveOrgDiscordConnection(gate.orgId);
    if (!conn) return { status: "NOT_CONNECTED" };
    const channelId = await resolveDigestChannelId(conn, creatorId);
    if (!channelId) return { status: "NO_CHANNEL" };

    const media = await resolveAlertPostMedia(post.id, gate.orgId, creatorId);
    const embed = buildFeedbackEmbed({
      post,
      body,
      orgName: gate.orgName,
      imageUrl: media.kind === "thumbnail" ? media.imageUrl : null,
    });
    const file: DiscordFileAttachment | undefined =
      media.kind === "video"
        ? { filename: media.filename, bytes: media.bytes, contentType: media.contentType }
        : undefined;
    const target = { botAccessToken: conn.botToken, channelId };

    try {
      return { status: "SENT", messageId: await sendDigestMessage(target, embed, file) };
    } catch (err) {
      // The bot's install permissions (app/api/oauth/discord/route.ts) carry no
      // ATTACH_FILES, so a server that does not grant it 403s the upload. The
      // embed alone may still post: retry once without the file.
      if (file && err instanceof MessagingApiError && err.status === 403) {
        return { status: "SENT", messageId: await sendDigestMessage(target, embed) };
      }
      throw err;
    }
  } catch (err) {
    console.error(
      `[post-feedback] Discord send failed for post ${post.id}:`,
      err instanceof Error ? err.message : err,
    );
    return { status: "FAILED", error: describeDiscordSendError(err).error };
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export type CreatePostFeedbackResult =
  | { kind: "created" | "replayed"; feedback: PostFeedbackPayload; discord: FeedbackDiscordOutcome }
  /** The author reused a clientKey from a different post or org. */
  | { kind: "conflict" };

/** See the module doc. The caller has run the gate and resolved `post` in the lens. */
export async function createPostFeedback({
  gate,
  creatorId,
  post,
  body,
  clientKey,
}: {
  gate: OrgMemberGate;
  creatorId: string;
  post: PostInLens;
  body: string;
  clientKey: string;
}): Promise<CreatePostFeedbackResult> {
  let row;
  try {
    row = await prisma.postFeedback.create({
      data: {
        orgId: gate.orgId,
        creatorId,
        platformPostId: post.id,
        authorUserId: gate.userId,
        body,
        clientKey,
      },
      select: FEEDBACK_SELECT,
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const existing = await prisma.postFeedback.findUnique({
      where: { authorUserId_clientKey: { authorUserId: gate.userId, clientKey } },
      select: { ...FEEDBACK_SELECT, orgId: true, creatorId: true, platformPostId: true },
    });
    if (
      !existing ||
      existing.orgId !== gate.orgId ||
      existing.creatorId !== creatorId ||
      existing.platformPostId !== post.id
    ) {
      return { kind: "conflict" };
    }
    const feedback = toFeedbackPayload(existing);
    return {
      kind: "replayed",
      feedback,
      discord: { status: feedback.discordStatus ?? "PENDING" },
    };
  }

  const scheduledPostId = post.scheduledPostTarget?.scheduledPostId ?? null;
  await createInAppNotification({
    userId: creatorId,
    type: "POST_FEEDBACK",
    title: `${gate.orgName} sent feedback on your post`,
    body,
    // An imported post has no creator page to open (/posts/[id] serves
    // ScheduledPost ids only), so its notification carries no link.
    linkUrl: scheduledPostId ? `/posts/${scheduledPostId}` : undefined,
    dedupeKey: `post-feedback:${row.id}`,
  });

  const sent = await deliverToDiscord(gate, creatorId, post, body);

  try {
    await prisma.postFeedback.update({
      where: { id: row.id },
      data: { discordStatus: sent.status, discordMessageId: sent.messageId ?? null },
    });
  } catch (err) {
    // ponytail: the row then reads "Pending" forever; add a claim + retry
    // only if that ever shows up.
    console.error(
      `[post-feedback] could not store Discord status for ${row.id}:`,
      err instanceof Error ? err.message : err,
    );
  }

  return {
    kind: "created",
    feedback: { ...toFeedbackPayload(row), discordStatus: sent.status },
    discord: sent.error ? { status: sent.status, error: sent.error } : { status: sent.status },
  };
}
