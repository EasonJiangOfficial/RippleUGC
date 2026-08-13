/**
 * POST /api/posts/rebalance-sort-order — batch rebalance the planner's
 * row order within a single (phase, campaign) section.
 *
 * Used when the fractional-indexing midpoint between two adjacent rows
 * collapses below `REBALANCE_THRESHOLD` (see lib/planner/sort-order.ts).
 * Rather than rewrite the section every drop, the client only calls this
 * when the math demands it — typically after dozens of moves between the
 * same pair of rows.
 *
 * Contract:
 *   - Authenticated user only.
 *   - Every passed-in id must belong to the user. Mismatched ids are
 *     rejected with 403 — never silently skipped (otherwise an attacker
 *     could mix one owned id with foreign ids to learn which exist).
 *   - All ids must already share the same `(creativePhase, campaignId)`
 *     so the rebalance is scoped to the section the user actually saw.
 *     Cross-section rebalancing is a bug at the call site.
 *   - The write is wrapped in a single transaction so partial failure
 *     can't leave the section half-rebalanced.
 *
 * ── Why the batch floor is 1, not 2 ──────────────────────────────────────
 * The floor used to be 2, on the reasoning that "you can't compress a
 * one-row section". That is true of the GROUPED planner, where sections
 * render independently and only within-section order is ever compared — a
 * lone row has no sibling to be ordered against, so its rank is unobservable.
 *
 * It is false of the FLAT (default) planner view, which sorts one list
 * GLOBALLY by `sortOrder DESC` (lib/planner/post-sort.ts). There a row that
 * happens to be alone in its (phase, campaign) is still compared against
 * every other row on screen, so it needs a persisted rank exactly like any
 * other. Rejecting its batch left the new rank in client state only, and the
 * next /api/posts poll (15s) snapped the row back to its stale server
 * `sortOrder` — it visibly jumped to an arbitrary slot.
 *
 * Nothing else relaxes: ownership, the same-section invariant, the
 * cover-the-whole-section check, duplicate rejection and the rate limit all
 * apply to a 1-row batch identically.
 *
 * Response: `{ success: true, count }` on 200.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";

const bodySchema = z.object({
  phase: z.enum(["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "ERROR", "POSTED"]),
  // null is allowed so the "uncategorised" bucket (campaign-less posts)
  // can also be rebalanced.
  campaignId: z.string().min(1).nullable(),
  sortOrders: z
    .array(
      z.object({
        id: z.string().min(1),
        sortOrder: z.number().int().min(1).max(2_000_000_000),
      }),
    )
    // A single-row batch IS meaningful — see the "why 1, not 2" note in the
    // module docblock. Empty batches are still rejected: there is nothing to
    // write, and an empty `VALUES ()` list would not be valid SQL.
    .min(1)
    .max(500),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Per-user rate limit — a malicious client could try to hammer the
  // batch endpoint to amplify writes. 30 batches/minute is generous for
  // real DnD use (where rebalances are rare) and tight enough to stop
  // pathological loops.
  const rl = await checkRateLimit(`posts:rebalance:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many rebalance requests. Slow down." },
      { status: 429 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const { phase, campaignId, sortOrders } = parsed.data;
  const ids = sortOrders.map((s) => s.id);

  // Reject duplicate ids — a duplicate would mean the client's section
  // model is wrong (one row can't be in two positions). The unique
  // sortOrder requirement below would also catch it, but better error
  // messaging here.
  const uniqueIds = new Set(ids);
  if (uniqueIds.size !== ids.length) {
    return NextResponse.json(
      { error: "Duplicate post ids in batch" },
      { status: 400 },
    );
  }

  // Reject duplicate sortOrders — the rebalance is supposed to produce a
  // clean ascending sequence. Duplicates would re-introduce the exact
  // collision we're trying to escape.
  const sortValues = new Set(sortOrders.map((s) => s.sortOrder));
  if (sortValues.size !== sortOrders.length) {
    return NextResponse.json(
      { error: "Duplicate sortOrder values in batch" },
      { status: 400 },
    );
  }

  // Codex pass-1 P1.6 + P1.7: combine the ownership check AND the
  // batch UPDATE in a single transaction so a concurrent phase/campaign
  // move between the check and the writes can't sneak rows OUT of the
  // claimed section (or INTO it) mid-batch. Also enforce that the
  // submitted ids cover the ENTIRE current section — partial batches
  // would leave omitted rows with colliding sortOrder values.
  try {
    await prisma.$transaction(async (tx) => {
      // Codex pass-2 P1.B: lock the ENTIRE section (not just submitted
      // ids) so a concurrent INSERT / UPDATE that lands a new row in
      // the same (phase, campaign) between our count check and the
      // per-row UPDATEs can't sneak through with a colliding
      // sortOrder. Locking everything in the section under FOR UPDATE
      // serializes any move-into / create-into the section for the
      // duration of the rebalance.
      // Prisma's `$queryRawUnsafe` parameter casts (`$N::"CreativePhase"`)
      // are NOT supported and fail at runtime. Use a tagged-template
      // `$queryRaw` so the enum cast becomes a static SQL fragment while
      // the values themselves stay parameterised.
      const sectionRows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "ScheduledPost"
        WHERE "userId" = ${userId!}
          AND "creativePhase" = ${phase}::"CreativePhase"
          AND ("campaignId" IS NOT DISTINCT FROM ${campaignId})
        FOR UPDATE
      `;
      const sectionIdSet = new Set(sectionRows.map((r) => r.id));
      // Every submitted id must live in the locked section.
      for (const id of ids) {
        if (!sectionIdSet.has(id)) {
          throw Object.assign(
            new Error(
              "One or more posts not found, not yours, or not in the claimed section",
            ),
            { _httpStatus: 403 },
          );
        }
      }
      // Codex P1.7 — the batch must cover EVERY row in the (now-locked)
      // section. Omitted rows would keep stale sortOrders and re-collide
      // with the rebalanced ones on the very next drop.
      if (sectionRows.length !== ids.length) {
        throw Object.assign(
          new Error(
            "Rebalance batch must include EVERY row in the section",
          ),
          { _httpStatus: 409 },
        );
      }
      // Codex pass-3 P1.C: a plain per-row `update` loop of up to 500 rows
      // (one round-trip each) while holding the section under `FOR UPDATE`
      // was the actual timeout risk, not the lock itself. Collapse it into
      // ONE statement — an `UPDATE … FROM (VALUES …)` matching each row to
      // its own new sortOrder — so the batch is a single round-trip
      // regardless of size. `tx.$executeRaw` runs inside the same
      // transaction, so it reuses the row locks already taken by the
      // `SELECT … FOR UPDATE` above; nothing about the lock ordering changes.
      const updateValues = Prisma.join(
        sortOrders.map(
          (s) => Prisma.sql`(${s.id}::text, ${s.sortOrder}::int)`,
        ),
      );
      await tx.$executeRaw(Prisma.sql`
        UPDATE "ScheduledPost" AS sp
        SET "sortOrder" = v.sort_order
        FROM (VALUES ${updateValues}) AS v(id, sort_order)
        WHERE sp.id = v.id
      `);
    },
      // Codex pass-3 P1.11: an explicit tx budget sized for the max 500-row
      // batch, instead of inheriting Prisma's 5s interactive-transaction
      // default. The section lock (FOR UPDATE) is held for the duration, so
      // this also bounds how long a rebalance can hold up a concurrent
      // rebalance/insert into the same section.
      { timeout: 15_000, maxWait: 5_000 },
    );
  } catch (err) {
    if (err && typeof err === "object" && "_httpStatus" in err) {
      const e = err as { _httpStatus: number; message: string };
      return NextResponse.json({ error: e.message }, { status: e._httpStatus });
    }
    // Prisma surfaces an interactive-transaction timeout as P2028 (the tx
    // budget above was exhausted — most likely waiting on the section's
    // FOR UPDATE lock behind a concurrent rebalance). Map it to a retryable
    // 409, matching the reassign/approve routes' P2028→409 idiom, rather
    // than falling through to a bare 500.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2028"
    ) {
      return NextResponse.json(
        { error: "Rebalance timed out, please try again" },
        { status: 409 },
      );
    }
    // eslint-disable-next-line no-console
    console.error("[rebalance] tx failed:", err);
    return NextResponse.json(
      { error: "Rebalance failed" },
      { status: 500 },
    );
  }

  return NextResponse.json({ success: true, count: sortOrders.length });
}
