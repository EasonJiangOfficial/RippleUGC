/**
 * Swello answers for __tests__/qa/swello/edge-feed.db.test.ts (the feed group
 * of the boosted edge-case hunt: K4, K5, K6, K19). The simulator and seeds
 * are the shared ones (helpers/boosted-lifecycle.ts, read-only).
 *
 * Each answer stores the post first, exactly as the sim's default POST does,
 * then changes what Swello keeps in its feed (`row`) and what it answers.
 */
import { swelloError, type SimCall, type SwelloSim } from "./boosted-lifecycle";

type Fields = Record<string, unknown>;
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

/** 200 to POST /v1/schedule. `data` / `post` are merged into the envelope and
 * into posts[0]; `row` into the stored feed row. */
export function scheduleAnswer(edit: { row?: Fields; post?: Fields; data?: Fields } = {}) {
  return (call: SimCall, sim: SwelloSim): Response => {
    const post = Object.assign(sim.commit(call.body!), edit.row);
    return json({ data: { object: "schedule", content_id: post.content_id, video: { url: String(call.body!.video_url), bytes: 1000, source_url: null }, warnings: [], ...edit.data,
      posts: [{ id: post.id, platform: post.platform, account: post.account, account_id: (call.body!.accounts as number[])[0], status: "queued", scheduled_for: post.scheduled_for, requested_for: post.requested_for, jitter_minutes: sim.jitter[post.platform] ?? 0, post_date: post.scheduled_for.slice(0, 10), ...edit.post }] } });
  };
}

/** Swello stores the post, then the answer is lost in transit. */
export const lostAnswer = (row?: Fields) => (call: SimCall, sim: SwelloSim): Response => {
  Object.assign(sim.commit(call.body!), row);
  throw new TypeError("synthetic lost response");
};

/** Swello stores the post, then answers 503 (a parked retry). */
export const unavailableAfterWrite = (row?: Fields) => (call: SimCall, sim: SwelloSim): Response => {
  Object.assign(sim.commit(call.body!), row);
  return swelloError(503, "temporarily_unavailable", { "retry-after": "1" });
};

/** Swello's stored row for one platform of this test's single post. */
export const feedRow = (sim: SwelloSim, platform: string) => sim.posts.find(post => post.platform === platform)!;
