import type { SwelloOperation } from "@prisma/client";
import { SwelloClient } from "./client";
import { swelloScheduleDispatchConfig } from "./config";
import { parseSwelloScheduleAuthorization, SWELLO_MEDIA_MIN_REMAINING_MS } from "./authorization";
import type { SwelloScheduleInput } from "./types";

export type ConfirmationSendResult = { status: "UNKNOWN" } | { status: "RECEIPT_PENDING"; remoteContentId: number; remotePostId: string; remoteScheduledFor: Date };
/** Called only by the winner of the durable confirmation claim. Never retries. */
export async function sendSwelloConfirmation(operation: SwelloOperation, platform: string, attemptKey: string, dependencies: { fetch?: typeof fetch; now?: () => Date } = {}): Promise<ConfirmationSendResult> {
  const config = swelloScheduleDispatchConfig();
  const now = (dependencies.now ?? (() => new Date()))().getTime();
  const stamp = parseSwelloScheduleAuthorization(operation.authorizationSnapshot);
  const body = operation.requestBody as Record<string, unknown>;
  const scheduled = Date.parse(String(body.scheduled_for));
  if (!config || !stamp || !Number.isFinite(now) || scheduled - now < 2 * 3_600_000 || scheduled - now > 120 * 86_400_000 || Date.parse(stamp.media.expiresAt) - now <= SWELLO_MEDIA_MIN_REMAINING_MS) return { status: "UNKNOWN" };
  try {
    const client = new SwelloClient({ ...config, timeoutMs: 10_000 }, { fetch: dependencies.fetch });
    const response = await client.schedule({ ...body, client_reference: operation.clientReference, force: true } as unknown as SwelloScheduleInput, attemptKey);
    const post = response.data.posts[0];
    if (response.data.posts.length === 1 && post.account_id === operation.remoteAccountId && post.platform.toUpperCase() === platform && Date.parse(post.requested_for) === scheduled && ["scheduled", "queued", "assigned", "in progress"].includes(post.status) && response.data.content_id <= 2_147_483_647 && (response.data.client_reference === undefined || response.data.client_reference === operation.clientReference) && (post.client_reference === undefined || post.client_reference === operation.clientReference)) return { status: "RECEIPT_PENDING", remoteContentId: response.data.content_id, remotePostId: post.id, remoteScheduledFor: new Date(post.scheduled_for) };
  } catch { /* Every uncertainty, including a second 409, consumes this attempt. */ }
  return { status: "UNKNOWN" };
}
