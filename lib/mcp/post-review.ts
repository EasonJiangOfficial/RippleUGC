import { sharedRedis } from "@/lib/rate-limit";
import type { McpPostReview } from "./review-types";

const TTL_SECONDS = 30 * 60;
const key = (id: string) => `mcp:post-review:${id}`;

export type McpPostReviewDraft = Omit<McpPostReview, "id" | "video" | "accounts" | "campaignDefaultHashtags"> & { videoId: string };
type StoredReview = { userId: string; draft: McpPostReviewDraft };

/** Atomically keep the first preparation for this id, including its original expiry. */
export async function storeMcpPostReview(id: string, userId: string, draft: McpPostReviewDraft) {
  const stored: StoredReview = { userId, draft };
  await sharedRedis().set(key(id), JSON.stringify(stored), "EX", TTL_SECONDS, "NX");
}

export async function readMcpPostReview(id: string, userId: string): Promise<McpPostReviewDraft | null> {
  const raw = await sharedRedis().get(key(id));
  if (!raw) return null;
  const stored: StoredReview = JSON.parse(raw);
  return stored.userId === userId ? stored.draft : null;
}
