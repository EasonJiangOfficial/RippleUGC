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
  // ⛳ THE TRANSPORT DECIDES THE CHARGE — SO IT IS RESOLVED FIRST, ONCE.
  //
  // Explicit provider-default consent defers its debit to immutable Swello
  // authorization. Other rows keep the existing creation charge. Selection and
  // either choice remain in the caller transaction; held rows select on release.
  //
  // ⚠️ IT IS THE SELECTED TRANSPORT THAT DEFERS THE DEBIT, NOT THE CONSENT.
  // This used to read the consent, skip the charge on the strength of it, and
  // THROW if selection then refused. Both halves were wrong once selection
  // learned to refuse a transport that cannot deliver (dispatch off): the throw
  // would have failed every consenting creator's scheduling outright, and the
  // charge-skip would have unbilled a post that is in fact going out on the
  // legacy rail. A row that did not get the Swello transport is a legacy row
  // and is charged like one — the consent stays persisted on its targets.
  //
  // ⛳ AND CHARGING IT HERE CANNOT DOUBLE-BILL IT LATER. A row created while
  // dispatch was off is charged now; if the flag is then turned ON and the row
  // is re-selected, `authorizeSwelloSchedule` debits through
  // `premiumPostChargeState(userId, postId)` (lib/swello/authorization.ts:156-157)
  // — the SAME `scheduledPostChargeKey(postId)` / refType / refId this hook
  // uses, so the second debit is the idempotent no-op, exactly as it already is
  // between this charge and `recordScheduledPostPublishable`.
  const swelloTx = intent.willPublish && intent.hasVideo && intent.hasTargets ? intent.tx : null;
  if (swelloTx) {
    const explicitDefaults = await swelloTx.postTarget.findFirst({ where: { scheduledPostId: row.id, swelloUseAccountDefaults: true }, select: { id: true } });
    // One selection call, before the charge. Both live in the caller
    // transaction (the row was inserted by it, so the selector's `FOR UPDATE`
    // contends with nobody), so a credit refusal below still unwinds the
    // marker together with the row.
    const selectedSwello = await selectSwelloTransportInTx(swelloTx, { scheduledPostId: row.id, userId: intent.userId });
    if (explicitDefaults && selectedSwello) return row;
  }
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
