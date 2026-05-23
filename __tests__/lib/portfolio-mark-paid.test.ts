/**
 * Tests for `markPaid` — the LIVE_TRIAL → PAID (or TAKEN_DOWN → PAID) lifecycle
 * transition called from the Stripe webhook. The function must be:
 *
 *   - Idempotent: a second call for an already-PAID portfolio is a no-op
 *     (the `paidAt: null` guard in updateMany prevents the second write).
 *   - Restore-signalling: returns `wasTakenDown: true` so the webhook knows
 *     to enqueue a redeploy job.
 *   - Storage-safe: records stripeCheckoutSessionId + stripePaymentIntentId
 *     and clears purge/take-down columns.
 *
 * Prisma is mocked at the model level so the helper can be exercised purely.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const portfolioFindUniqueMock = vi.fn();
const portfolioUpdateManyMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: {
      findUnique: (a: unknown) => portfolioFindUniqueMock(a),
      updateMany: (a: unknown) => portfolioUpdateManyMock(a),
    },
  },
}));

import { markPaid } from "@/lib/portfolio/lifecycle";

describe("markPaid", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns { updated:false, wasTakenDown:false } when the portfolio is missing", async () => {
    portfolioFindUniqueMock.mockResolvedValue(null);
    const result = await markPaid({
      portfolioId: "pf_404",
      stripeCheckoutSessionId: "cs_1",
      stripePaymentIntentId: "pi_1",
    });
    expect(result).toEqual({ updated: false, wasTakenDown: false });
    expect(portfolioUpdateManyMock).not.toHaveBeenCalled();
  });

  it("flips a LIVE_TRIAL portfolio to PAID and records billing identifiers", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_1",
      status: "LIVE_TRIAL",
      paidAt: null,
    });
    portfolioUpdateManyMock.mockResolvedValue({ count: 1 });

    const result = await markPaid({
      portfolioId: "pf_1",
      stripeCheckoutSessionId: "cs_1",
      stripePaymentIntentId: "pi_1",
    });

    expect(result.updated).toBe(true);
    expect(result.wasTakenDown).toBe(false);

    // Guard: only flips a row that's still unpaid (paidAt: null).
    const args = portfolioUpdateManyMock.mock.calls[0][0] as {
      where: { id: string; paidAt: null };
      data: Record<string, unknown>;
    };
    expect(args.where).toEqual({ id: "pf_1", paidAt: null });
    expect(args.data.status).toBe("PAID");
    expect(args.data.purgeAfter).toBeNull();
    expect(args.data.takenDownAt).toBeNull();
    expect(args.data.stripeCheckoutSessionId).toBe("cs_1");
    expect(args.data.stripePaymentIntentId).toBe("pi_1");
    expect(args.data.paidAt).toBeInstanceOf(Date);
  });

  it("returns wasTakenDown=true when restoring a TAKEN_DOWN portfolio", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_2",
      status: "TAKEN_DOWN",
      paidAt: null,
    });
    portfolioUpdateManyMock.mockResolvedValue({ count: 1 });

    const result = await markPaid({
      portfolioId: "pf_2",
      stripeCheckoutSessionId: "cs_2",
      stripePaymentIntentId: "pi_2",
    });

    expect(result).toEqual({ updated: true, wasTakenDown: true });
  });

  it("is idempotent: a duplicate webhook for an already-PAID portfolio reports updated=false", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_3",
      status: "PAID",
      paidAt: new Date("2026-01-01"),
    });
    // The conditional updateMany (paidAt: null guard) updates 0 rows.
    portfolioUpdateManyMock.mockResolvedValue({ count: 0 });

    const result = await markPaid({
      portfolioId: "pf_3",
      stripeCheckoutSessionId: "cs_3",
      stripePaymentIntentId: "pi_3",
    });

    expect(result).toEqual({ updated: false, wasTakenDown: false });
  });

  it("tolerates a missing payment intent id", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_4",
      status: "LIVE_TRIAL",
      paidAt: null,
    });
    portfolioUpdateManyMock.mockResolvedValue({ count: 1 });

    const result = await markPaid({
      portfolioId: "pf_4",
      stripeCheckoutSessionId: "cs_4",
      stripePaymentIntentId: null,
    });

    expect(result.updated).toBe(true);
    const args = portfolioUpdateManyMock.mock.calls[0][0] as {
      data: { stripePaymentIntentId?: string };
    };
    // Undefined (not null) so Prisma leaves the column untouched.
    expect(args.data.stripePaymentIntentId).toBeUndefined();
  });
});
