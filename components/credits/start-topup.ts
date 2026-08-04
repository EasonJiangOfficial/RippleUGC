/**
 * The client half of "Buy top-up credits".
 *
 * Both upsell buttons — CreditBalanceCard's and the edit-request board's
 * insufficient-balance block — used to be dead ends (one did nothing, the other
 * pushed to /pricing, which sells SUBSCRIPTIONS and cannot add credits to a
 * creator who is already subscribed). Both now land here.
 *
 * Returns an error STRING instead of throwing so each caller can surface it in
 * whatever it already has (a toast, inline copy) — a Buy button that silently
 * does nothing is the bug this replaces.
 */
/**
 * Which surface the creator is buying from. A TOKEN, not a path — the route
 * maps it to a URL from a closed table, so no caller can steer the Stripe
 * redirect. Someone blocked on /editing must land back on /editing to send the
 * request they just paid to be able to send.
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
