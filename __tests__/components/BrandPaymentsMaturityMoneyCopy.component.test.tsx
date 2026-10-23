// @vitest-environment jsdom
/**
 * Brand Payments page — the maturity-settlement money copy must not lie.
 *
 * TRUTHFULNESS CONTRACT (round 6, findings #3 and #4). Two defects this pins:
 *
 *  #3 — the terminal summary read a single "every non-FAILED row" total under
 *       the label "Maturity top-up settled: $X". Every PayCycleMaturityPayment
 *       is BORN PENDING (`settleCycleMaturity` mints them all PENDING; sending
 *       them is a separate, brand-initiated action), so a settlement that had
 *       minted $80 and disbursed nothing announced "$80.00 settled". Money that
 *       has moved and money that is merely committed are now separate figures
 *       with separate labels, and only SENT/CONFIRMED may be called paid.
 *
 *  #4 — "Maturity window closed — nothing additional owed." rendered whenever
 *       that figure was zero, INCLUDING when it was zero because every payout
 *       FAILED. A definitive failure reverses the cents back into the
 *       reservation, so every "paid" number correctly reads $0 while creators
 *       are still owed and unpaid — i.e. the copy lied precisely in the state
 *       that matters, and that state is what an absent payout credential or an
 *       unconfigured treasury produces. The failure must read as a problem the
 *       brand has to act on, never as "nothing owed".
 *
 * These assertions are deliberately about RENDERED TEXT rather than props: the
 * defect was a sentence, and only the sentence can prove it is gone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import BrandPaymentsPage from "@/app/brand/payments/page";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(tag, function Motion({ children, ...props }: Record<string, unknown>) {
        const {
          initial: _i,
          animate: _a,
          exit: _e,
          transition: _t,
          whileHover: _wh,
          whileTap: _wt,
          layout: _l,
          ...rest
        } = props as Record<string, unknown>;
        return React.createElement(tag, rest, children as never);
      });
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, key: string) => passthrough(String(key)) }),
  };
});

const NOW = new Date("2026-07-10T15:00:00.000Z");
const RANGE = "Jun 1 to Jun 14, 2026";

/** The zero-state sentence. It is only ever true when NOTHING was owed — never
 * when the money was owed and the payouts failed. */
const NOTHING_OWED = /nothing additional owed/i;

/* 2026-08-26: the em-dash sweep (d4c5faf7) re-punctuated this page's copy, so
 * the pins below now match a comma where they used to match " — ". Only the
 * punctuation moved: every asserted CLAIM (which figure, which state, and which
 * sentence must NOT appear) is unchanged, and no assertion was relaxed. Do not
 * put the em dashes back: __tests__/copy/no-emdash-ui.test.ts forbids them in
 * user-visible copy and its allowlist is frozen and empty. */

interface Settlement {
  id: string;
  status: string;
  windowEndsAt: string;
  totalDeltaCents: number | null;
  paidOutCents: number;
  reconcilingCents: number;
  awaitingPayoutCents: number;
  failedCents: number;
}

function makeClosedCycle(maturitySettlement: Settlement) {
  return {
    id: "cycle-mat",
    campaignId: "camp-1",
    frequency: "MONTHLY",
    periodStart: "2026-06-01T00:00:00.000Z",
    periodEnd: "2026-06-14T00:00:00.000Z",
    status: "CLOSED",
    totalAmount: 300,
    totalOwed: 0,
    closedAt: "2026-06-14T00:00:00.000Z",
    campaign: { name: "Program", color: "#3b82f6" },
    entries: [],
    latestViewSnapshot: null,
    maturitySettlement,
  };
}

function settlement(over: Partial<Settlement> = {}): Settlement {
  return {
    id: "settle-1",
    status: "SETTLED",
    windowEndsAt: "2026-06-28T00:00:00.000Z",
    totalDeltaCents: 0,
    paidOutCents: 0,
    reconcilingCents: 0,
    awaitingPayoutCents: 0,
    failedCents: 0,
    ...over,
  };
}

let payCyclesList: unknown[];

function stubFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    const json = (b: unknown) => ({ ok: true, json: async () => b }) as unknown as Response;
    if (url.startsWith("/api/brand/campaigns")) {
      return json([
        { id: "camp-1", name: "Program", payCycleFrequency: null, isProgramCampaign: true },
      ]);
    }
    if (url.startsWith("/api/brand/campaign")) return json({});
    if (url.startsWith("/api/brand/maturity-payments")) return json({ maturityPayments: [] });
    if (url.startsWith("/api/brand/payments")) {
      return json({ payments: [], summary: { totalPaid: 0, totalPending: 0, totalFailed: 0 } });
    }
    if (/\/api\/brand\/pay-cycles\/[^/]+\/roster$/.test(url)) {
      return json({ cycle: { id: "cycle-mat" }, mode: "live", creators: [] });
    }
    if (url.startsWith("/api/brand/pay-cycles")) return json(payCyclesList);
    if (url.startsWith("/api/stripe/connect/funding-source/balance")) {
      return json({ available: false });
    }
    return json({});
  });
}

async function renderExpanded(s: Settlement) {
  payCyclesList = [makeClosedCycle(s)];
  render(
    <ToastProvider>
      <ToastWrapper />
      <BrandPaymentsPage />
    </ToastProvider>,
  );
  const matches = await screen.findAllByText(RANGE);
  const toggle = matches.map((el) => el.closest("button")).find(Boolean);
  if (!toggle) throw new Error(`No row toggle for "${RANGE}"`);
  fireEvent.click(toggle);
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", stubFetch());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Brand Payments — maturity settlement money copy (round 6, #3/#4)", () => {
  it("#3: money that was MINTED but never dispatched is 'awaiting payout', never 'paid'", async () => {
    // $30 actually SENT, $50 still sitting PENDING. The old single figure called
    // the whole $80 settled.
    await renderExpanded(
      settlement({ paidOutCents: 3_000, awaitingPayoutCents: 5_000 }),
    );

    expect(await screen.findByText(/paid out/i)).toBeInTheDocument();
    expect(screen.getByText("$30.00")).toBeInTheDocument();
    expect(screen.getByText("$50.00")).toBeInTheDocument();
    expect(screen.getByText(/awaiting payout/i)).toBeInTheDocument();
    // The conflated total must not appear as a paid figure anywhere.
    expect(screen.queryByText("$80.00")).not.toBeInTheDocument();
    expect(screen.queryByText(NOTHING_OWED)).not.toBeInTheDocument();
  });

  it("#3: a settlement that minted money but dispatched NONE of it claims no payment at all", async () => {
    await renderExpanded(settlement({ awaitingPayoutCents: 8_000 }));

    expect(await screen.findByText(/awaiting payout/i)).toBeInTheDocument();
    expect(screen.getByText("$80.00")).toBeInTheDocument();
    // Nothing has moved, so nothing may be called paid — and it is certainly
    // not "nothing owed" either.
    expect(screen.queryByText(/paid out/i)).not.toBeInTheDocument();
    expect(screen.queryByText(NOTHING_OWED)).not.toBeInTheDocument();
  });

  it("#4: a settlement whose payouts ALL FAILED says so — it does NOT say 'nothing additional owed'", async () => {
    // Every money figure is $0 except the failures. This is the exact shape the
    // current production configuration (no payout credentials, unconfigured
    // treasury) produces, and the shape the old copy lied about.
    await renderExpanded(settlement({ failedCents: 8_000 }));

    expect(
      await screen.findByText(/failed to pay out, creators are still owed it/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/\$80\.00/)).toBeInTheDocument();
    // The lie, gone.
    expect(screen.queryByText(NOTHING_OWED)).not.toBeInTheDocument();
    // And it must be ACTIONABLE, not just descriptive.
    expect(screen.getByText(/retry/i)).toBeInTheDocument();
    // The terminal status line still says something. Caught in visual review:
    // with all three "nothing owed" conditions false, the line rendered an
    // alert icon next to an EMPTY span — a floating glyph with no sentence.
    expect(
      screen.getByText(/Maturity window closed, no top-up was paid out\./i),
    ).toBeInTheDocument();
  });

  it("#4: the failure state is surfaced on a still-OPEN (PARTIAL) window too, not only at terminality", async () => {
    await renderExpanded(
      settlement({
        status: "PARTIAL",
        windowEndsAt: "2026-08-01T00:00:00.000Z",
        totalDeltaCents: 0,
        failedCents: 4_000,
      }),
    );

    expect(
      await screen.findByText(/failed to pay out, creators are still owed it/i),
    ).toBeInTheDocument();
  });

  // ── C10: dispatched-but-unconfirmed money is never "paid out" ─────────────
  //
  // An AMBIGUOUS Wise/PayPal funding outcome leaves the top-up SENT with the
  // provider never confirming the transfer was funded. Read on `status` alone,
  // that row was counted as paid out — the page told the brand money had moved
  // when nobody can prove it did, and no reconciler exists to correct it.

  it("C10: an unfunded SENT top-up reads as RECONCILING, not as paid out", async () => {
    await renderExpanded(settlement({ reconcilingCents: 3_000 }));

    expect(
      await screen.findByText(
        /sent but not confirmed by the payment provider, reconciling/i,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("$30.00")).toBeInTheDocument();
    // The two claims this state must NOT make.
    expect(screen.queryByText(/paid out/i)).not.toBeInTheDocument();
    expect(screen.queryByText(NOTHING_OWED)).not.toBeInTheDocument();
  });

  it("C10: a funded send and an unfunded one are reported as two separate figures", async () => {
    await renderExpanded(
      settlement({ paidOutCents: 1_000, reconcilingCents: 3_000 }),
    );

    expect(await screen.findByText(/paid out/i)).toBeInTheDocument();
    expect(screen.getByText("$10.00")).toBeInTheDocument();
    expect(screen.getByText("$30.00")).toBeInTheDocument();
    // Never the conflated $40 — that is exactly the over-claim.
    expect(screen.queryByText("$40.00")).not.toBeInTheDocument();
  });

  it("the genuine zero-state STILL says 'nothing additional owed' — the fix must not have deleted it", async () => {
    // Guards the opposite over-correction: with all three totals at zero, the
    // window really did close owing nothing, and saying so is correct.
    await renderExpanded(settlement());

    expect(await screen.findByText(NOTHING_OWED)).toBeInTheDocument();
    expect(
      screen.queryByText(/failed to pay out, creators are still owed it/i),
    ).not.toBeInTheDocument();
  });
});
