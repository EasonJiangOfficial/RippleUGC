/**
 * Money and notice readers for __tests__/qa/swello/boosted-refusal-money.db.test.ts.
 * The simulator itself is the shared one (helpers/boosted-lifecycle.ts, read-only).
 */
import { prisma as db } from "@/lib/prisma";
import type { SimCall, SwelloSim } from "./boosted-lifecycle";

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

/** Swello's success answer to POST /v1/schedule, exactly as the sim's default writes it. */
export function accept(call: SimCall, sim: SwelloSim): Response {
  const post = sim.commit(call.body!);
  return json({ data: { object: "schedule", content_id: post.content_id, video: { url: String(call.body!.video_url), bytes: 1000, source_url: null }, warnings: [],
    posts: [{ id: post.id, platform: post.platform, account: post.account, account_id: post.account_id, status: "queued", scheduled_for: post.scheduled_for, requested_for: post.requested_for, jitter_minutes: sim.jitter[post.platform] ?? 0, post_date: post.scheduled_for.slice(0, 10) }] } });
}

/** Swello's answer to DELETE /v1/schedule/{content_id}, as the sim's default writes it. */
export function cancelAnswer(call: SimCall, sim: SwelloSim): Response {
  const contentId = Number(call.path.split("/").pop());
  const rows = sim.posts.filter(post => post.content_id === contentId);
  for (const post of rows) post.status = "cancelled";
  return json({ data: { object: "cancellation", content_id: contentId, changed: rows.map(post => ({ id: post.id, platform: post.platform, status: "cancelled" })), unchanged: [], warnings: [] } });
}

/** Every credit row of this post, in order: type, credits, key, memo. */
export async function ledger(userId: string, pid: string) {
  const rows = await db.creditLedgerEntry.findMany({ where: { userId, refType: "SCHEDULED_POST", refId: pid }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { type: true, amountCredits: true, idempotencyKey: true, memo: true } });
  return rows.map(row => ({ type: row.type, credits: Math.abs(row.amountCredits.toNumber()), key: row.idempotencyKey, memo: row.memo }));
}

const LABEL: Record<string, string> = { INSTAGRAM: "Instagram", TIKTOK: "TikTok", YOUTUBE: "YouTube" };
/** The creator-facing name of a seeded account ("@fixture_tiktok on TikTok"). */
export const accountLabel = (platform: string) => `@fixture_${platform.toLowerCase()} on ${LABEL[platform.toUpperCase()]}`;
