/**
 * The client half of "Buy top-up credits" — the ONE thing every refusal state
 * calls when a creator hits the credit wall.
 *
 * Callers today: `PostEditRequestPanel`'s INSUFFICIENT_CREDITS branch (via
 * `components/posts/PostEditRequestSection`, inside the planner row slideout).
 * Both upsell buttons used to be dead ends — one did nothing, the other pushed
 * to /pricing, which sells SUBSCRIPTIONS and cannot add credits to a creator
 * who is already subscribed.
 *
 * ═══ IT NO LONGER FIRES A CHECKOUT. IT GOES TO /credits. ══════════════════
 * ⬅️ CHANGED 2026-08-08. This used to `POST /api/credits/topup` and send the
 * creator straight to Stripe for the single default pack — 100 credits, $100 at
 * `CREDIT_CENTS`. The sidebar's "Get more credits" button learned this lesson
 * already and was changed to a `/credits` LINK; the refusal states never were,
 * so the two entry points into the same purchase behaved differently.
 *
 * The refusal case is the one where the difference bites hardest. The creator
 * standing in front of this button is typically a SINGLE-DIGIT number of
 * credits short of the edit they are looking at (`EDIT` is 4). Charging $100 to
 * unblock a $4 action, with no pack choice and no sight of the balance, is a
 * price wall people abandon rather than pay — and the whole model depends on
 * top-ups being easy, because the monthly allotment is deliberately a SAMPLE
 * (PRO 90 / MAX 190) and not full coverage.
 *
 * /credits shows the balance, what the next actions cost, and every pack this
 * runtime can actually sell — including the 25-credit Refill, which exists
 * precisely for this moment. The Stripe redirect still happens there, from
 * `POST /api/credits/topup` with an explicit `pack` token.
 *
 * ═══ WHY IT STILL PREFLIGHTS, AND STILL RETURNS AN ERROR STRING ═══════════
 * A navigation cannot fail, so a "navigate and return ok" function would have a
 * permanently-dead error branch and a caller's toast that can never fire. It
 * asks `GET /api/credits/packs` FIRST and refuses to move when the answer is
 * "nothing is sellable here" (no Stripe price configured) or "your plan is not
 * credit-metered" — sending someone to a page that can only tell them no is the
 * dead-end this module was written to delete. The error is RETURNED, never
 * thrown, so each caller surfaces it in whatever it already has.
 */
/**
 * Which surface the creator is buying from. A TOKEN, not a path — nothing here
 * or on the server accepts a caller-supplied URL, so no caller can steer a
 * redirect.
 *
 * ⚠️ `editing` IS LEGACY. It named the standalone /editing board, which the
 * owner retired on 2026-08-08 ("editing shouldnt be it's own page… built into
 * the plan post flow and also the auto poster slideout when I click on a
 * row"). The edit-request credit block now lives in the planner row slideout
 * and sends `create`, which is where a blocked creator must land. The token
 * stays in the union — and still resolves to the planner — because a browser
 * tab still running the previous bundle can still send it.
 */
export type CreditTopupOrigin = "create" | "editing";

/** Where /credits sends the creator back to. A CLOSED map, same as the route's. */
const BACK_TO: Record<CreditTopupOrigin, string> = {
  create: "create",
  editing: "create",
};

export async function startCreditTopup(
  from: CreditTopupOrigin,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch("/api/credits/packs");
    if (!res.ok) {
      return { ok: false, error: "Couldn't open the credit packs. Please try again." };
    }
    const body = (await res.json().catch(() => null)) as
      | { purchasable?: boolean; packs?: { id: string }[] }
      | null;

    if (!body?.purchasable) {
      return { ok: false, error: "Your plan doesn't use credits." };
    }
    if (!body.packs?.length) {
      return {
        ok: false,
        error: "Credit top-ups aren't available yet. Please contact support.",
      };
    }

    // A same-origin page, so a full assignment is not required the way it is
    // for Stripe — but this module has no router and the two callers live in
    // different trees, so one navigation idiom is used for both.
    window.location.href = `/credits?from=${BACK_TO[from] ?? BACK_TO.create}`;
    return { ok: true };
  } catch {
    return { ok: false, error: "Couldn't reach the credit packs. Please try again." };
  }
}
