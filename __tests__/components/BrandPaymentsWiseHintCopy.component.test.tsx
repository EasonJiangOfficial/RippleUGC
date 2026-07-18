// @vitest-environment jsdom
/**
 * Brand Payments page — Wise-rail prerequisite hint copy + disabled-toggle marker.
 *
 * TRUTHFULNESS CONTRACT (this is the invariant these tests defend):
 * Wise automated payouts are hard-disabled app-wide (PAYOUT_INTEGRATIONS_ENABLED
 * = false in components/brand/PaymentIntegrationsCard.tsx). There is NO UI path
 * that connects Wise. Therefore the payments page must NOT instruct the brand to
 * "select", "connect", or "set up" Wise — every such affordance would be a lie.
 *
 * The hint under the payout-rail toggle now states the coming-soon reality
 * (tone-matched to the card's own "Automated PayPal and Wise payouts are not
 * live yet" copy), and the greyed Wise toggle carries a "· Coming soon" marker
 * so its disabled state is self-explanatory.
 *
 * Gating is unchanged: the hint shows when !hasConnectedWise && payoutMethod
 * !== "WISE", both sourced from GET /api/brand/payout-method.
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

// The truthful coming-soon copy now shown under the toggle.
const COMING_SOON_HINT =
  "Wise payouts aren't live yet — coming soon you'll pay creators from your own Wise balance.";
// The "· Coming soon" marker appended to the greyed, unconnected Wise toggle.
const TOGGLE_MARKER = "· Coming soon";
// Prior copies that must NEVER appear again — both round-1's action-instructing
// copy and the original "card above" copy. Both are lies now (no connect path).
const ROUND1_HINT =
  "Select Wise below — the card above becomes the Wise connect card, and creators are paid from your Wise balance.";
const ORIGINAL_HINT =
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

describe("BrandPaymentsPage — Wise hint copy (truthful coming-soon)", () => {
  it("renders the coming-soon copy — and NONE of the retired action copies — when STRIPE_CONNECT is selected and Wise isn't connected", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: false,
      hasActiveConnectFunding: false,
    };
    renderPage();

    expect(await screen.findByText(COMING_SOON_HINT)).toBeInTheDocument();
    expect(screen.queryByText(ROUND1_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(ORIGINAL_HINT)).not.toBeInTheDocument();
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
    expect(screen.queryByText(COMING_SOON_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(ROUND1_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(ORIGINAL_HINT)).not.toBeInTheDocument();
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
    expect(screen.queryByText(COMING_SOON_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(ROUND1_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(ORIGINAL_HINT)).not.toBeInTheDocument();
  });
});

describe("BrandPaymentsPage — truthfulness invariant (no Wise action affordance)", () => {
  it("renders NO element instructing a Wise action in the !hasConnectedWise state", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: false,
      hasActiveConnectFunding: false,
    };
    renderPage();

    // Wait for the page to settle (coming-soon hint present).
    expect(await screen.findByText(COMING_SOON_HINT)).toBeInTheDocument();

    // No action-instructing Wise copy anywhere on the rendered page. Wise cannot
    // be connected via any UI path, so any "select/connect/set up Wise" is a lie.
    expect(screen.queryByText(/set\s*up\s+wise/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/select\s+wise/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/connect\s+wise/i)).not.toBeInTheDocument();
  });

  it("renders NO Wise-action instruction in the WISE-selected + !hasConnectedWise amber banner state, but keeps the manual-payout warning", async () => {
    // Reachable only via legacy/seed/API data: payoutMethod is WISE while Wise is
    // not connected (no UI can produce this, integration is hard-disabled). The
    // amber banner that warns a close will fall to manual payout must NOT instruct
    // the brand to connect/select/set up Wise — that would be an unfulfillable lie.
    payoutMethodBody = {
      method: "WISE",
      hasConnectedWise: false,
      hasActiveConnectFunding: false,
    };
    renderPage();

    // Let the WISE-selected page settle (the payout toggle is present).
    await waitFor(() =>
      expect(screen.getByText("Wise (batch payout)")).toBeInTheDocument(),
    );

    // The operational warning must survive: a close leaves payments for manual payout.
    expect(
      screen.getByText(/leave payments for manual payout/i),
    ).toBeInTheDocument();

    // No action-instructing Wise copy anywhere on the rendered page.
    expect(screen.queryByText(/set\s*up\s+wise/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/select\s+wise/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/connect\s+wise/i)).not.toBeInTheDocument();
  });
});

describe("BrandPaymentsPage — Wise toggle coming-soon marker", () => {
  it("shows the '· Coming soon' marker on the greyed Wise toggle when Wise isn't connected", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: false,
      hasActiveConnectFunding: false,
    };
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("Wise (batch payout)")).toBeInTheDocument(),
    );
    // Exact "· Coming soon" (with middot) is our toggle marker; distinct from the
    // PaymentIntegrationsCard "Coming soon" badge (which isn't rendered here).
    expect(screen.getByText(TOGGLE_MARKER)).toBeInTheDocument();
  });

  it("does NOT show the toggle marker once Wise is connected", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: true,
      hasActiveConnectFunding: false,
    };
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("Wise (batch payout)")).toBeInTheDocument(),
    );
    expect(screen.queryByText(TOGGLE_MARKER)).not.toBeInTheDocument();
  });
});
