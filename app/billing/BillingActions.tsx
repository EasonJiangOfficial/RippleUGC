"use client";

/**
 * The button row on `/billing`. A client island ONLY because both actions are
 * POSTs that return a URL to follow — every fact on the page around it is
 * resolved on the server.
 *
 * ═══ TWO DESTINATIONS, ONE RULE ════════════════════════════════════════════
 * Money UP goes to `POST /api/stripe/checkout`, which swaps the price in place
 * and returns a `/dashboard` URL. Money DOWN (and cancelling) goes to
 * `POST /api/stripe/portal`, which opens Stripe's own screen so the customer
 * sees the new price and its effective date before agreeing. The server
 * enforces the same split independently — checkout refuses a step down with
 * `nextHref: "/billing"` — so a bug here can misroute a click but can never
 * change what is billed.
 *
 * ⚠️ NO `animate-spin` (banned repo-wide). A pending action is shown by
 * disabling every button and relabelling the pressed one, which is also the
 * honest signal: the whole row is unavailable while one request is in flight,
 * because the second click would race the first.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";

export interface BillingActionsProps {
  /** Tier to buy/switch to, when the row offers an in-place change. */
  readonly upgrades: readonly { tier: "PRO" | "MAX"; label: string }[];
  /** Offer the same-tier monthly→yearly switch, and what to call it. Never
   *  Lite: it is off sale (2026-10-21). */
  readonly yearlySwitch: { tier: "PRO" | "MAX"; label: string } | null;
  /**
   * Interval to send with an in-app UPGRADE. A yearly subscriber moving to a
   * higher tier must stay yearly — hard-coding `monthly` here would silently
   * shorten their commitment on the way up.
   */
  readonly upgradeInterval: "monthly" | "yearly";
  /** False when there is no live subscription for the portal to act on. */
  readonly hasSubscription: boolean;
}

type Pending = string | null;

export function BillingActions({
  upgrades,
  yearlySwitch,
  upgradeInterval,
  hasSubscription,
}: BillingActionsProps) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState<Pending>(null);

  async function go(
    key: string,
    url: string,
    body: Record<string, unknown>,
  ): Promise<void> {
    setPending(key);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => null)) as {
        url?: string;
        error?: string;
        nextHref?: string;
      } | null;

      if (!res.ok || !data?.url) {
        // A refusal that names a route is followed rather than announced — the
        // whole point of `nextHref` is that the customer moves, not that they
        // read.
        if (data?.nextHref) {
          router.push(data.nextHref);
          return;
        }
        toast.error(data?.error ?? "Couldn't open billing. Please try again.");
        return;
      }
      window.location.href = data.url;
    } catch {
      toast.error("Couldn't reach billing. Please try again.");
    } finally {
      setPending(null);
    }
  }

  const busy = pending !== null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {yearlySwitch && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy}
          data-testid="billing-switch-yearly"
          onClick={() =>
            go("yearly", "/api/stripe/checkout", {
              tier: yearlySwitch.tier,
              interval: "yearly",
            })
          }
        >
          {pending === "yearly" ? "Opening…" : yearlySwitch.label}
        </Button>
      )}

      {upgrades.map((u) => (
        <Button
          key={u.tier}
          type="button"
          size="sm"
          variant="primary"
          disabled={busy}
          data-testid={`billing-upgrade-${u.tier}`}
          onClick={() =>
            go(`up-${u.tier}`, "/api/stripe/checkout", {
              tier: u.tier,
              interval: upgradeInterval,
            })
          }
        >
          {pending === `up-${u.tier}` ? "Opening…" : u.label}
        </Button>
      ))}

      {hasSubscription && (
        <>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            data-testid="billing-change-plan"
            onClick={() => go("update", "/api/stripe/portal", { flow: "update" })}
          >
            {pending === "update" ? "Opening…" : "Change or downgrade plan"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            data-testid="billing-cancel"
            onClick={() => go("cancel", "/api/stripe/portal", { flow: "cancel" })}
          >
            {pending === "cancel" ? "Opening…" : "Cancel subscription"}
          </Button>
        </>
      )}
    </div>
  );
}
