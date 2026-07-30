/**
 * Shared scheduling layer — PUBLISH DESTINATION seam (inert).
 *
 * Ripple V2 routes PRO/MAX posts to an external Google Sheet instead of
 * auto-publishing, while LITE keeps publishing through Post-for-Me. That is a
 * decision about WHERE a scheduled post goes, and it needs exactly one home.
 *
 * Nothing here may import `next/*`, `next-auth` or `@/lib/plan` — see the
 * boundary note in `./types.ts`. Resolving the destination from a plan tier
 * will therefore need a Prisma-only plan read (`lib/plan.ts` is NOT
 * importable from here; `EFFECTIVE_PLAN_SELECT`'s four columns can be read
 * directly, or the pure `effectivePlan` logic extracted to a Prisma-only
 * module first).
 */
import type { ScheduleIntent } from "./types";

/**
 * Where a scheduled post's publish intent is delivered.
 *
 * - `PUBLISH_QUEUE` — today's ONLY behaviour: a delayed BullMQ `publish-post`
 *   job that the Railway worker picks up and pushes to Post-for-Me / a direct
 *   provider.
 * - `EXTERNAL_SHEET` — Ripple V2: append a row to an external Google Sheet
 *   and do NOT enqueue a publish job. NOT IMPLEMENTED.
 */
export type PublishDestination = "PUBLISH_QUEUE" | "EXTERNAL_SHEET";

/**
 * ⛳ EXTENSION POINT 3 of 3 — DESTINATION CHOICE.
 *
 * INERT TODAY: unconditionally `PUBLISH_QUEUE`, for every plan, every origin.
 * That is exactly what all three pre-refactor enqueue sites did, so routing
 * them through this function changes nothing.
 *
 * When the Sheet lands, this is the one function that decides. Because
 * `enqueueScheduledPublish` switches exhaustively on the result, adding a
 * branch here makes `tsc` demand the corresponding delivery path — the
 * failure mode is a compile error, not a silently unpublished post.
 *
 * ⚠️ Whatever this returns must be DURABLE, not just decided in-flight. Every
 * recovery sweep in the system (`recoverOverdueScheduledPosts`,
 * `recoverDriveTargetlessShells`, the worker's early-fire re-enqueue) finds a
 * `SCHEDULED` row with a video and targets and re-enqueues it onto the publish
 * queue via `reEnqueueScheduledPublish`. Those sweeps do NOT consult this
 * function. A post routed to `EXTERNAL_SHEET` therefore needs a persisted
 * marker that those predicates exclude, or the sweeps will drag it back onto
 * the publish queue minutes later and it will auto-publish after all.
 */
export function resolvePublishDestination(
  _intent: ScheduleIntent,
): PublishDestination {
  return "PUBLISH_QUEUE";
}
