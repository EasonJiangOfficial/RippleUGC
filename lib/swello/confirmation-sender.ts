import type { SwelloOperation } from "@prisma/client";
import { createSignedDownloadUrl } from "@/lib/storage";
import { SwelloClient } from "./client";
import { swelloScheduleDispatchConfig } from "./config";
import { parseSwelloScheduleAuthorization } from "./authorization";
import type { SwelloScheduleInput } from "./types";

/** A fresh signature for the confirmed send: Swello fetches the video once, so
 * a confirm made an hour after the warning must not carry a dead link (B11). */
const MEDIA_LIFETIME_SECONDS = 3_600;

/** `facebookCrosspost`: the receipt's own word on the Facebook cross-post, when it gives one (K14). */
export type ConfirmationSendResult = { status: "UNKNOWN" } | { status: "RECEIPT_PENDING"; remoteContentId: number; remotePostId: string; remoteScheduledFor: Date; facebookCrosspost?: boolean };
/** Called only by the winner of the durable confirmation claim. Never retries.
 * The stored body is resent with force=true and a re-signed video_url of the
 * same stamped (lock-verified) video object; nothing else changes. */
export async function sendSwelloConfirmation(operation: SwelloOperation, platform: string, attemptKey: string, dependencies: { fetch?: typeof fetch; now?: () => Date; signMedia?: (storagePath: string, seconds: number) => Promise<string> } = {}): Promise<ConfirmationSendResult> {
  const config = swelloScheduleDispatchConfig();
  const now = (dependencies.now ?? (() => new Date()))().getTime();
  const stamp = parseSwelloScheduleAuthorization(operation.authorizationSnapshot);
  const body = operation.requestBody as Record<string, unknown>;
  const scheduled = Date.parse(String(body.scheduled_for));
  const storagePath: unknown = stamp?.source.video?.storagePath;
  if (!config || !stamp || !Number.isFinite(now) || scheduled - now < 2 * 3_600_000 || scheduled - now > 120 * 86_400_000 || typeof storagePath !== "string" || !storagePath) return { status: "UNKNOWN" };
  try {
    const videoUrl = await (dependencies.signMedia ?? createSignedDownloadUrl)(storagePath, MEDIA_LIFETIME_SECONDS);
    const client = new SwelloClient({ ...config, timeoutMs: 10_000 }, { fetch: dependencies.fetch });
    const response = await client.schedule({ ...body, video_url: videoUrl, client_reference: operation.clientReference, force: true } as unknown as SwelloScheduleInput, attemptKey);
    const post = response.data.posts[0];
    if (response.data.posts.length === 1 && post.account_id === operation.remoteAccountId && post.platform.toUpperCase() === platform && Date.parse(post.requested_for) === scheduled && ["scheduled", "queued", "assigned", "in progress"].includes(post.status) && response.data.content_id <= 2_147_483_647 && (response.data.client_reference === undefined || response.data.client_reference === operation.clientReference) && (post.client_reference === undefined || post.client_reference === operation.clientReference)) {
      const facebook = (post as { facebook_crosspost?: unknown }).facebook_crosspost;
      return { status: "RECEIPT_PENDING", remoteContentId: response.data.content_id, remotePostId: post.id, remoteScheduledFor: new Date(post.scheduled_for), ...(typeof facebook === "boolean" ? { facebookCrosspost: facebook } : {}) };
    }
  } catch { /* Every uncertainty, including a second 409, consumes this attempt. */ }
  return { status: "UNKNOWN" };
}
