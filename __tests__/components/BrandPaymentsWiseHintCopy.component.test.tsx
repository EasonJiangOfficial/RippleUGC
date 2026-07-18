// @vitest-environment jsdom
/**
 * Brand Payments page — Wise-rail prerequisite hint copy.
 *
 * The hint under the payout-rail toggle used to say "Connect Wise in the card
 * above to pay creators from your Wise balance" while STRIPE_CONNECT is
 * selected — but when STRIPE_CONNECT is selected, the card ABOVE is the
 * Stripe ACH ConnectBankCard, not the Wise connect card. The copy pointed the
 * brand at the wrong card. Fixed copy makes the causality explicit: selecting
 * Wise is what swaps the card above into the Wise connect card.
 *
 * Gating is unchanged: shown when !hasConnectedWise && payoutMethod !== "WISE",
 * both sourced from GET /api/brand/payout-method.
 *
 * Deterministic: all network stubbed via a controllable payout-method mock.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import BrandPaymentsPage from "@/app/brand/payments/page";

// framer-motion passthrough (same pattern as sibling payments-page suites):
// cached per tag so re-renders never remount the subtree.
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        function Motion({ children, ...props }: Record<string, unknown>) {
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
        },
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy(
      {},
      { get: (_target, key: string) => passthrough(String(key)) },
    ),
  };
});

const NEW_HINT =
  "Select Wise below — the card above becomes the Wise connect card, and creators are paid from your Wise balance.";
const OLD_HINT =
  "Connect Wise in the card above to pay creators from your Wise balance.";

interface PayoutMethodBody {
  method: "STRIPE_CONNECT" | "WISE";
  hasConnectedWise: boolean;
  hasActiveConnectFunding: boolean;
}

let payoutMethodBody: PayoutMethodBody;

function stubFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const json = (body: unknown) =>
      ({ ok: true, json: async () => body }) as unknown as Response;
    void init;

    if (url.startsWith("/api/brand/payout-method")) return json(payoutMethodBody);
    if (url.startsWith("/api/brand/campaigns")) return json([]);
    if (url.startsWith("/api/brand/campaign")) return json({});
    if (url.startsWith("/api/brand/payments")) {
      return json({
        payments: [],
        summary: { totalPaid: 0, totalPending: 0, totalFailed: 0 },
      });
    }
    if (url.startsWith("/api/brand/pay-cycles")) return json([]);
    if (url.startsWith("/api/brand/creators")) return json({ creators: [] });
    if (url.startsWith("/api/stripe/connect/funding-source")) {
      return json({ error: "Not found" });
    }
    return json({});
  });
}

function renderPage() {
  return render(
    <ToastProvider>
      <ToastWrapper />
      <BrandPaymentsPage />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", stubFetch());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("BrandPaymentsPage — Wise hint copy", () => {
  it("renders the corrected copy (not the stale 'card above' copy) when STRIPE_CONNECT is selected and Wise isn't connected", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: false,
      hasActiveConnectFunding: false,
    };
    renderPage();

    expect(await screen.findByText(NEW_HINT)).toBeInTheDocument();
    expect(screen.queryByText(OLD_HINT)).not.toBeInTheDocument();
  });

  it("hides the hint once Wise is connected, even while STRIPE_CONNECT stays selected", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: true,
      hasActiveConnectFunding: false,
    };
    renderPage();

    // Let the payout-method fetch resolve and settle before asserting absence.
    await waitFor(() =>
      expect(screen.getByText("Stripe (bank auto-debit)")).toBeInTheDocument(),
    );
    expect(screen.queryByText(NEW_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(OLD_HINT)).not.toBeInTheDocument();
  });

  it("hides the hint once WISE is the selected payout method", async () => {
    payoutMethodBody = {
      method: "WISE",
      hasConnectedWise: false,
      hasActiveConnectFunding: false,
    };
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("Wise (batch payout)")).toBeInTheDocument(),
    );
    expect(screen.queryByText(NEW_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(OLD_HINT)).not.toBeInTheDocument();
  });
});
