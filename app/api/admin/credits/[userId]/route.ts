/**
 * ADMIN: a user's credits — SEE THE BALANCE, READ THE LEDGER, POST AN AUDITED
 * ADJUSTMENT.
 *
 *   GET  — the cached balance BESIDE the derived one, plus the ledger.
 *   POST — one audited `ADJUSTMENT`, with a required reason, attributed to the
 *          acting admin.
 *
 * Credits are the V2 economy and 1 credit = $1, yet an operator had no balance
 * view, no ledger view, no way to grant and no way to refund. The ledger has
 * defined an audited `ADJUSTMENT` type since the epic landed and nothing has
 * ever posted one, so every make-good was a hand-written SQL statement against
 * production. This route is the surface that was missing.
 *
 * ═══ ⛔ NEVER A RAW BALANCE WRITE ══════════════════════════════════════════
 * There is no `prisma.creditAccount.update` in this file and no second write
 * path. POST calls `postManualCreditAdjustment` (lib/credits/adjust.ts), which
 * calls `postCreditEntryInTx` — the ledger authority — so the balance change,
 * the immutable entry and the audit trail are ONE transactional write and the
 * balance stays DERIVED (`Σ amountCredits`) rather than patched.
 *
 * GET proves that continuously: it returns `balanceCredits` (the cache) beside
 * `derivedBalanceCredits` (replayed from every entry by `deriveCreditBalance`)
 * and an `inSync` flag. Anything that ever wrote the column directly would flip
 * `inSync` to false on this screen.
 *
 * ═══ IDEMPOTENT AGAINST A DOUBLE-CLICK ═════════════════════════════════════
 * The body carries a `clientRef` the form mints ONCE when it opens. Two
 * submits of the same form send the same ref, and the second is a replay ack
 * against the UNIQUE index on `CreditLedgerEntry.idempotencyKey` — one entry,
 * one balance move. See lib/credits/adjust.ts.
 *
 * ═══ BOUNDED ══════════════════════════════════════════════════════════════
 * At or above 100 credits ($100) the body must carry `confirmed: true`, and
 * the confirmation the UI shows states the figure in credits AND dollars.
 * Above 5,000 credits it is refused outright. Both live in
 * lib/credits/adjust.ts and are enforced there, on the server — not by a
 * dialog a stale bundle can skip.
 *
 * ═══ REFUSED FOR PLANS THAT CANNOT HOLD CREDITS ════════════════════════════
 * LITE and FREE are outside the credit system entirely (lib/credits/plans.ts),
 * so a grant to one is refused WITH THAT REASON rather than accepted into a
 * void. The plan is the EFFECTIVE plan, never the stored column: a lapsed
 * trial still stores `MAX`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { createNotification } from "@/lib/notification-service";
import { prisma } from "@/lib/prisma";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import {
  CREDIT_ADJUSTMENT_CONFIRM_THRESHOLD_CREDITS,
  CREDIT_ADJUSTMENT_MAX_CREDITS,
  postManualCreditAdjustment,
  readAdminCreditView,
  resolveCreditHoldability,
} from "@/lib/credits/adjust";
import {
  CREDIT_STATEMENT_DEFAULT_TAKE,
  listCreditStatement,
} from "@/lib/credits/statement";
import {
  IdempotencyPayloadMismatchError,
  InvalidCreditEntryError,
  StaleCreditVersionError,
} from "@/lib/credits/errors";

type Params = { params: Promise<{ userId: string }> };

async function getHandler(_req: NextRequest, { params }: Params) {
  const { error } = await requireAdmin("manage.credits");
  if (error) return error;

  const { userId } = await params;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found." }, { status: 404 });
  }

  // ⚠️ THE SAME PREDICATE THE POST REFUSES ON, not a re-derivation. This
  // previously answered `isCreditMeteredPlan(effectivePlan)`, which is TRUE for
  // a trial-funded account (a trial resolves to MAX) — so the screen offered an
  // adjustment form for an account that can never spend a credit, and the write
  // path happily filled it. One function, both answers.
  const holdability = await resolveCreditHoldability(userId);

  const [view, statement] = await Promise.all([
    readAdminCreditView(userId),
    listCreditStatement({ userId, take: CREDIT_STATEMENT_DEFAULT_TAKE }),
  ]);

  return NextResponse.json({
    user: { id: user.id, email: user.email, name: user.name },
    plan: holdability.plan,
    /**
     * Whether this account can hold and spend credits AT ALL. False means every
     * adjustment will be refused, and the UI says so INSTEAD OF showing a form.
     * ⚠️ Renamed from `creditMeteredPlan` deliberately: the old name described a
     * tier, and the tier was never the question.
     */
    canHoldCredits: holdability.canHold,
    /** Why not, when it cannot. Shown verbatim. */
    cannotHoldReason: holdability.canHold ? null : holdability.reason,
    ...view,
    entries: statement.entries,
    hasMore: statement.hasMore,
    /** Echoed so the confirmation copy and the server bound can never drift. */
    confirmThresholdCredits: CREDIT_ADJUSTMENT_CONFIRM_THRESHOLD_CREDITS,
    maxAdjustmentCredits: CREDIT_ADJUSTMENT_MAX_CREDITS,
  });
}

const adjustSchema = z.object({
  /**
   * SIGNED credits. Positive grants, negative deducts. A half-credit multiple
   * because rate table v3 prices a premium post at 0.5 credits per platform, so
   * a correction to one is genuinely fractional.
   */
  amountCredits: z
    .number()
    .refine((n) => Number.isFinite(n) && n !== 0, "amountCredits must be non-zero")
    .refine(
      (n) => Number.isInteger(n * 2),
      "amountCredits must be a multiple of 0.5",
    ),
  reason: z.string().trim().min(1, "A reason is required.").max(2000),
  /**
   * The form's durable reference — minted ONCE when the form opens and resent
   * verbatim on every submit. This is the double-click guard; without it the
   * request is rejected rather than given a fresh key server-side, because a
   * server-minted key would make every retry a new adjustment.
   */
  clientRef: z.string().trim().min(8, "clientRef is required.").max(200),
  confirmed: z.boolean().optional(),
});

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId: adminUserId, error } = await requireAdmin("manage.credits");
  if (error) return error;

  const { userId } = await params;

  const parsed = adjustSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // The FIELD is named, not just the complaint. zod's default message for a
    // missing key is a bare "Required", which tells an operator (and a log)
    // nothing about which key.
    const field = issue?.path.join(".");
    return NextResponse.json(
      {
        error: issue
          ? `${field ? `${field}: ` : ""}${issue.message}`
          : "Invalid request body.",
      },
      { status: 400 },
    );
  }

  try {
    const result = await postManualCreditAdjustment({
      userId,
      amountCredits: parsed.data.amountCredits,
      reason: parsed.data.reason,
      adminUserId: adminUserId!,
      clientRef: parsed.data.clientRef,
      confirmed: parsed.data.confirmed,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.message, refusal: result.refusal },
        {
          // 404 for a user that is not there (fails CLOSED — a missing row is a
          // bug or a race, never a free pass to post money into an account
          // nobody owns), 400 for "you have not told me enough yet" (a
          // confirmation the client can supply and retry with the SAME
          // clientRef), 409 for every state conflict.
          status:
            result.refusal === "USER_NOT_FOUND"
              ? 404
              : result.refusal === "CONFIRMATION_REQUIRED"
                ? 400
                : 409,
        },
      );
    }

    if (!result.duplicate) {
      const amt = result.entry.amountCredits.toNumber();
      const abs = Math.abs(amt);
      createNotification({
        userId,
        type: amt < 0 ? "CREDITS_REFUNDED" : "CREDITS_ADJUSTED",
        title:
          amt < 0
            ? "Credits removed from your balance"
            : "Credits added to your balance",
        body:
          amt < 0
            ? `${abs} credit${abs === 1 ? "" : "s"} were removed from your balance.`
            : `${abs} credit${abs === 1 ? "" : "s"} were added to your balance.`,
        linkUrl: "/credits",
        dedupeKey: `credit-adjustment:${result.entry.id}`,
      }).catch(() => undefined);
    }

    return NextResponse.json(
      {
        entry: {
          id: result.entry.id,
          type: result.entry.type,
          amountCredits: result.entry.amountCredits.toNumber(),
          balanceAfterCredits: result.entry.balanceAfterCredits.toNumber(),
          memo: result.entry.memo,
          createdById: result.entry.createdById,
          createdAt: result.entry.createdAt.toISOString(),
        },
        balanceCredits: result.account.balanceCredits.toNumber(),
        /** true means this exact clientRef had already posted. The response is
         *  a 200 ack, not a second adjustment — a double-click lands here. */
        duplicate: result.duplicate,
      },
      // 201 for the write, 200 for a replay ack — so a double-click is
      // distinguishable in a log without reading the body.
      { status: result.duplicate ? 200 : 201 },
    );
  } catch (err) {
    if (err instanceof IdempotencyPayloadMismatchError) {
      return NextResponse.json(
        {
          error:
            "This form was already submitted with a different amount. Reload the " +
            "panel and post the correction as a new adjustment.",
        },
        { status: 409 },
      );
    }
    if (err instanceof StaleCreditVersionError) {
      return NextResponse.json(
        { error: "The account changed concurrently. Please retry." },
        { status: 409 },
      );
    }
    if (err instanceof InvalidCreditEntryError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}

export const GET = routeHandler("admin/credits/[userId] GET", getHandler);
export const POST = routeHandler("admin/credits/[userId] POST", postHandler);
