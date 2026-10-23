"use client";

/**
 * Visual-verification harness for the EDITOR earnings page
 * (`components/editor/EditorEarningsView.tsx`), redesigned 2026-08-27.
 *
 * `?case=populated|empty|blocked`
 *
 * It renders the REAL view over a stubbed `window.fetch`, so a capture proves
 * the shipped component and its shipped layout, not a fixture that resembles
 * them. The stub means no request from here can reach the (production)
 * database. Gated out of production builds — see the page.
 */
import { EditorEarningsView } from "@/components/editor/EditorEarningsView";

const MASKED = "ed****@example.com";

const TAX = {
  usPerson: false,
  requiredFormType: "W8BEN",
  allowedFormTypes: ["W8BEN", "W8BENE"],
  forms: [
    {
      formType: "W8BEN",
      label: "W-8BEN",
      blankFormUrl: "https://www.irs.gov/pub/irs-pdf/fw8ben.pdf",
      instructionsUrl: "https://www.irs.gov/pub/irs-pdf/iw8ben.pdf",
      aboutUrl: "https://www.irs.gov/forms-pubs/about-form-w-8-ben",
      who: "An individual who is not a US person.",
    },
  ],
  onFile: true,
  filedFormType: "W8BEN",
  filedLabel: "W-8BEN",
  filedAt: "2026-08-10T00:00:00.000Z",
  satisfied: true,
  filedFormMismatch: false,
  maxBytes: 25 * 1024 * 1024,
};

const OPEN_DISCORD = {
  allowed: true,
  reason: "member",
  message: "You're in the Ripple Discord, so withdrawals are open to you.",
  joinUrl: "https://discord.gg/example",
  actionLabel: "Open Discord",
  userActionable: false,
};

/**
 * ⚠️ THE REAL REASON, NOT AN INVENTED ONE (2026-08-29). This was `check_failed`,
 * which `MembershipReason` has never had — so the harness could not show the
 * state that actually shipped. `not_configured` is the one the owner ruled on:
 * an unconfigured Discord no longer waives the payout rule, so the notice
 * renders and the Request button beneath it is off.
 */
const SHUT_DISCORD = {
  allowed: false,
  reason: "not_configured",
  message:
    "Withdrawals are temporarily unavailable: the Discord check isn't set up on our side yet, so we cannot confirm you are a member.",
  joinUrl: "https://discord.gg/example",
  actionLabel: "Join the Discord",
  userActionable: false,
};

function summary(kase: string) {
  if (kase === "empty") {
    return {
      availableCents: 0,
      availableCredits: "0.00",
      recordedCents: 0,
      committedCents: 0,
      minimumCents: 1000,
      shortfallCents: 1000,
      canRequest: false,
      hasDestination: true,
      paypalEmailMasked: MASKED,
      usPerson: false,
      hasTaxForm: true,
      taxFormLabel: "W-8BEN",
      taxFormFiledAt: "2026-08-10T00:00:00.000Z",
      discord: OPEN_DISCORD,
      openRequest: null,
      history: [],
    };
  }
  return {
    availableCents: 2450,
    availableCredits: "24.50",
    recordedCents: 3150,
    committedCents: 700,
    minimumCents: 1000,
    shortfallCents: 0,
    canRequest: kase !== "blocked",
    hasDestination: true,
    paypalEmailMasked: MASKED,
    usPerson: false,
    hasTaxForm: true,
    taxFormLabel: "W-8BEN",
    taxFormFiledAt: "2026-08-10T00:00:00.000Z",
    discord: kase === "blocked" ? SHUT_DISCORD : OPEN_DISCORD,
    openRequest: null,
    history: [
      {
        id: "w1",
        amountCents: 700,
        amountCredits: "7.00",
        status: "SETTLED",
        statusLabel: "Paid",
        requestedAt: "2026-07-14T00:00:00.000Z",
        settledAt: "2026-07-18T00:00:00.000Z",
        cancelledAt: null,
        cancelReason: null,
      },
      {
        id: "w2",
        amountCents: 1050,
        amountCredits: "10.50",
        status: "CANCELLED",
        statusLabel: "Cancelled",
        requestedAt: "2026-06-02T00:00:00.000Z",
        settledAt: null,
        cancelledAt: "2026-06-03T00:00:00.000Z",
        cancelReason: "editor changed their mind",
      },
    ],
  };
}

/** A month of flat per-job accruals. Nothing here is derived; it is fixture cents. */
function jobs(kase: string) {
  if (kase === "empty") return [];
  const month = new Date();
  const key = (day: number) =>
    new Date(month.getFullYear(), month.getMonth(), day, 12).toISOString();
  const deal = (n: number) =>
    n % 3 === 0
      ? { dealId: "deal-2", dealName: "Night Cream" }
      : { dealId: "deal-1", dealName: "Glow Serum" };
  return [2, 3, 3, 6, 9, 9, 9, 12, 15, 16, 20, 21, 21, 24].map((d) => ({
    recordedAt: key(d),
    amountCents: 350,
    ...deal(d),
  }));
}

function install(kase: string) {
  const real = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const href = String(input);
    const json = (body: unknown) =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    if (href.includes("/api/editor/earnings/calendar")) {
      return json({ jobs: jobs(kase) });
    }
    if (href.includes("/api/editor/tax-form")) return json(TAX);
    if (href.includes("/api/editor/withdrawals")) return json(summary(kase));
    return real(input as RequestInfo, init);
  }) as typeof window.fetch;
}

export function EditorEarningsHarness({ kase }: { kase: string }) {
  if (typeof window !== "undefined") install(kase);
  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <div className="mx-auto max-w-[1120px] space-y-4">
        <h1 className="text-2xl font-bold text-themed">Earnings</h1>
        <EditorEarningsView />
      </div>
    </div>
  );
}
