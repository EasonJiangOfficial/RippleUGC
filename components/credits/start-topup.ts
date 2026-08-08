/**
 * The client half of "Buy top-up credits".
 *
 * Both upsell buttons — CreditBalanceCard's and the edit-request block's
 * insufficient-balance branch (now components/editing/PostEditRequestPanel.tsx,
 * inside the planner row slideout) — used to be dead ends (one did nothing, the
 * other pushed to /pricing, which sells SUBSCRIPTIONS and cannot add credits to
 * a creator who is already subscribed). Both now land here.
 *
 * Returns an error STRING instead of throwing so each caller can surface it in
 * whatever it already has (a toast, inline copy) — a Buy button that silently
 * does nothing is the bug this replaces.
 */
/**
 * Which surface the creator is buying from. A TOKEN, not a path — the route
 * maps it to a URL from a closed table, so no caller can steer the Stripe
 * redirect.
 *
 * ⚠️ `editing` IS LEGACY. It named the standalone /editing board, which the
 * owner retired on 2026-08-08 ("editing shouldnt be it's own page… built into
 * the plan post flow and also the auto poster slideout when I click on a
 * row"). The edit-request credit block now lives in the planner row slideout
 * and sends `create`, which is where a blocked creator must land. The token
 * stays in the union — and maps to /posts/create server-side — because a
 * browser tab still running the previous bundle can still send it.
 */
export type CreditTopupOrigin = "create" | "editing";

export async function startCreditTopup(
  from: CreditTopupOrigin,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch("/api/credits/topup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from }),
    });
    const body = (await res.json().catch(() => null)) as
      | { url?: string | null; error?: string }
      | null;

    if (!res.ok || !body?.url) {
      return {
        ok: false,
        error: body?.error ?? "Couldn't start the top-up. Please try again.",
      };
    }

    // Full navigation, not router.push — Stripe Checkout is a different origin.
    window.location.href = body.url;
    return { ok: true };
  } catch {
    return { ok: false, error: "Couldn't reach the top-up checkout. Please try again." };
  }
}
