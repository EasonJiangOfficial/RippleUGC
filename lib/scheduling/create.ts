/**
 * Shared scheduling layer — the `ScheduledPost` ROW-CREATION chokepoint.
 *
 * All SIX production creators route through here. See `./types.ts` for the
 * worker-boundary and no-barrel rules.
 *
 * ── WHY A THUNK AND NOT A `data` PAYLOAD ─────────────────────────────────
 * The six creators are structurally irreconcilable, and normalising them
 * would be a behaviour change, not a refactor:
 *
 *   • `CREATOR_API` / `DRIVE_BATCH_IMPORT` — `create` with NESTED
 *     `targets: { create: [...] }` and a per-site `include`, sometimes run
 *     inside `createManagedUltraPost`'s advisory-locked snap transaction.
 *   • `DRIVE_WATCH_WORKER` — `create` inside an explicit
 *     `$transaction({ maxWait: 5s, timeout: 10s })`, with targets added by a
 *     SEPARATE `tx.postTarget.createMany` in the same transaction, and a
 *     commit-witness `.catch` wrapped around the whole thing.
 *   • `ULTRA_SCRIPT_DROP` — a PRE-MINTED `id` (the Drive READY importer
 *     resolves files by `id startsWith <code>`), plus a compensating delete.
 *   • `PLANNER_DAILY_ROWS` — `createMany` of N rows inside a transaction.
 *   • `CREATOR_DRAFT` — a bare `create` with its own `include`.
 *
 * So the layer wraps the insert rather than owning the payload: each caller
 * keeps its exact `data`, its exact client (`prisma` or a `tx`), its exact
 * `include`, and therefore its exact result shape and row contents. What the
 * layer owns is the SEAM — the pre-check and the post-record — which is the
 * part V2 needs and the part that had no home.
 *
 * A thunk also preserves Prisma's generated payload type exactly (the generic
 * `R` is inferred from the callback), so migrating a call site does not widen
 * or erase a single field type. That is checked by `tsc`, not by hope.
 */
import { assertSchedulingAllowed, recordScheduledPostsCreated } from "./hooks";
import type { ScheduleIntent } from "./types";
import { selectSwelloTransportInTx } from "@/lib/swello/transport-selection";
import { inheritBoostedFacebookCrosspostForNewTargets } from "@/lib/connected-account/boosted-facebook-crosspost";

/**
 * Create ONE `ScheduledPost` row through the shared seam.
 *
 * The thunk is invoked exactly once, and its rejection propagates unchanged —
 * every existing caller's `catch` (the ULTRA compensating delete, the Drive
 * commit-witness, the route-level 500 handlers) keeps seeing the same error.
 *
 * ⚠️ `recordScheduledPostsCreated` NOW HAS BEHAVIOUR AND CAN THROW. It posts
 * the PREMIUM_POST charge (0.5 credits per platform, premium rail only) for a chargeable row belonging to
 * a credit-metered creator, and a refusal — insufficient balance, the kill
 * switch, a frozen account — surfaces as `ScheduleCreditsRefusedError` AFTER
 * the insert has run.
 *
 * That ordering is deliberate and is the whole atomicity argument: the charge
 * is posted through `debitCreditsInTx` on `intent.tx`, i.e. inside the SAME
 * transaction as the insert, so the throw unwinds both. A caller that supplies
 * a `tx` gets "charged and scheduled, or neither" for free. A caller that does
 * not is refused outright rather than allowed to create an unbilled post — see
 * `../hooks.ts`.
 *
 * Routes should catch `ScheduleCreditsRefusedError` and answer 402 with the
 * typed numbers it carries (Q6's buy-top-ups upsell); anything else stays a
 * 500 exactly as before.
 *
 * @param intent describes the row for the extension points; see `ScheduleIntent`.
 *   Pass `tx` and `plan` on any intent that can be charged.
 * @param create performs the actual insert. Must return the created row.
 */
export async function createScheduledPostRow<R extends { id: string }>(
  intent: ScheduleIntent,
  create: () => Promise<R>,
): Promise<R> {
  await assertSchedulingAllowed(intent);
  const row = await create();
  const inherit = () => intent.tx && intent.hasTargets
    ? inheritBoostedFacebookCrosspostForNewTargets(intent.tx, { scheduledPostId: row.id, userId: intent.userId, createdPost: true })
    : undefined;
  // New Boosted posts select Swello before charging. Immutable authorization
  // owns the debit; disabled sending or missing mappings cannot charge here.
  // Held rows select on release. Native rows keep their existing behavior.
  // Selection never reads the cross-post value and inherit accepts a
  // SWELLO_PENDING owner, so inherit may run after a successful selection.
  if (intent.tx && intent.willPublish && intent.hasVideo && intent.hasTargets) {
    if (await selectSwelloTransportInTx(intent.tx, { scheduledPostId: row.id, userId: intent.userId })) {
      await inherit();
      return row;
    }
    // Selection failed. "Explicit" means what the CALLER wrote, so read it
    // BEFORE inherit stamps the deal default into mapped Boosted Instagram
    // targets: an inherited default is not consent and must not throw here.
    const callerExplicit = await intent.tx.postTarget.findFirst({ where: { scheduledPostId: row.id, ...explicitSwelloIntentWhere }, select: { id: true } });
    if (callerExplicit) throw new Error("Explicit Swello consent could not retain its publishing transport.");
  }
  await inherit();
  await recordScheduledPostsCreated(intent, [row.id]);
  return row;
}

/**
 * Batch variant for the planner's `createMany` (`PLANNER_DAILY_ROWS`).
 *
 * ⚠️ `createMany` returns only a count, never ids, and the caller deliberately
 * does not read them back. `recordScheduledPostsCreated` is therefore called
 * with an EMPTY id list — it is NOT the case that zero rows were created, and
 * an implementer who needs per-row ids here must change the caller to
 * `create`-per-row or add a read-back. That is a real decision with a real
 * cost (N inserts instead of one, inside a transaction), not something this
 * wrapper should hide. `result.count` is the only quantity available.
 */
export async function createScheduledPostRows(
  intent: ScheduleIntent,
  create: () => Promise<{ count: number }>,
): Promise<{ count: number }> {
  await assertSchedulingAllowed(intent);
  const result = await create();
  await recordScheduledPostsCreated(intent, []);
  return result;
}
import { explicitSwelloIntentWhere } from "@/lib/swello/instagram-settings";
