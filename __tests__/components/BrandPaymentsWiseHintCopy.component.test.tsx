// @vitest-environment jsdom
/**
 * Brand Payments page — Wise-rail selector copy + connect-first affordance.
 *
 * TRUTHFULNESS CONTRACT (post-launch — this INVERTS the pre-launch invariant that
 * this suite used to defend):
 * Wise automated payouts are LAUNCHED (the two Wise SiteSettings switches are the
 * gate; an empty allowlist means every brand). There is now a real UI path to
 * connect Wise, so the payments page MUST NOT say "coming soon" / "aren't live
 * yet". An unconnected brand is one connect step away — the Wise chip is
 * ACTIONABLE ("· Connect Wise first") and the caption is an accurate invitation.
 *
 * States (all sourced from GET /api/brand/payout-method):
 *   • STRIPE_CONNECT + !hasConnectedWise → invitation caption + "· Connect Wise
 *     first" chip marker; clicking the chip deep-links to the connect card
 *     (reveal + scroll) instead of PATCHing an un-selectable rail.
 *   • hasConnectedWise → invitation + marker gone (chip selectable).
 *   • WISE selected + !hasConnectedWise → amber points at the connect card above
 *     and keeps the manual-payout warning (no "not live" language).
 *
 * Deterministic: all network stubbed via a controllable payout-method mock.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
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

// The accurate post-launch invitation now shown under the toggle (the caption is
// split by a "connect Wise" button, so match a stable substring).
const INVITATION_CAPTION = /Pay creators from your own Wise balance/i;
// The "· Connect Wise first" marker appended to the unconnected, actionable Wise chip.
const CONNECT_FIRST_MARKER = "· Connect Wise first";
// The launch-truthful amber shown when WISE is selected but not yet connected.
const AMBER_CONNECT_ABOVE =
  /Connect your Wise account above to enable batch payouts/i;
// Copies that must NEVER appear again — every pre-launch "coming soon" affordance
// is a lie now that Wise is live and connectable.
const RETIRED_COMING_SOON = /coming soon/i;
const RETIRED_NOT_LIVE = /aren['’]t live yet/i;

interface PayoutMethodBody {
  method: "STRIPE_CONNECT" | "WISE";
  hasConnectedWise: boolean;
  hasActiveConnectFunding: boolean;
  wisePayoutsEnabled?: boolean;
  stripeConnectEnabled?: boolean;
}

let payoutMethodBody: PayoutMethodBody;
let fetchSpy: ReturnType<typeof stubFetch>;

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
    if (url.startsWith("/api/brand/integrations")) return json({});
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
  // jsdom has no scrollIntoView — the "Connect Wise first" deep-link calls it.
  Element.prototype.scrollIntoView = vi.fn();
  fetchSpy = stubFetch();
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("BrandPaymentsPage — Wise selector copy (post-launch, truthful)", () => {
  it("renders the invitation caption + '· Connect Wise first' marker — and NO 'coming soon' / 'not live' — when STRIPE_CONNECT is selected and Wise isn't connected", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: false,
      hasActiveConnectFunding: false,
    };
    renderPage();

    expect(await screen.findByText(INVITATION_CAPTION)).toBeInTheDocument();
    expect(screen.getByText(CONNECT_FIRST_MARKER)).toBeInTheDocument();
    expect(screen.queryByText(RETIRED_COMING_SOON)).not.toBeInTheDocument();
    expect(screen.queryByText(RETIRED_NOT_LIVE)).not.toBeInTheDocument();
  });

  it("hides the invitation + marker once Wise is connected, even while STRIPE_CONNECT stays selected", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: true,
      hasActiveConnectFunding: false,
    };
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("Stripe (bank auto-debit)")).toBeInTheDocument(),
    );
    expect(screen.queryByText(INVITATION_CAPTION)).not.toBeInTheDocument();
    expect(screen.queryByText(CONNECT_FIRST_MARKER)).not.toBeInTheDocument();
  });

  it("hides the invitation caption once WISE is the selected payout method", async () => {
    payoutMethodBody = {
      method: "WISE",
      hasConnectedWise: false,
      hasActiveConnectFunding: false,
    };
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("Wise (batch payout)")).toBeInTheDocument(),
    );
    expect(screen.queryByText(INVITATION_CAPTION)).not.toBeInTheDocument();
  });
});

describe("BrandPaymentsPage — connect-first affordance (launch inverts the old 'no Wise action' invariant)", () => {
  it("clicking the unconnected 'Connect Wise first' chip deep-links to connect — it does NOT PATCH the rail to WISE", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: false,
      hasActiveConnectFunding: false,
    };
    renderPage();

    const chip = await screen.findByRole("button", {
      name: /Wise \(batch payout\)/,
    });
    fireEvent.click(chip);

    // The chip scrolls the brand to the connect card; it must NOT attempt to save
    // a rail the server would reject (WISE requires a connected integration).
    const patchedWise = fetchSpy.mock.calls.some(([url, init]) => {
      const u = typeof url === "string" ? url : String(url);
      return (
        u.startsWith("/api/brand/payout-method") &&
        (init as RequestInit | undefined)?.method === "PATCH"
      );
    });
    expect(patchedWise).toBe(false);
  });

  it("keeps the manual-payout warning (and points at the connect card) in the WISE-selected + !hasConnectedWise state, with no 'not live' copy", async () => {
    payoutMethodBody = {
      method: "WISE",
      hasConnectedWise: false,
      hasActiveConnectFunding: false,
    };
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("Wise (batch payout)")).toBeInTheDocument(),
    );

    expect(screen.getByText(AMBER_CONNECT_ABOVE)).toBeInTheDocument();
    // The operational warning must survive: a close leaves payments for manual payout.
    expect(
      screen.getByText(/leave payments for manual payout/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(RETIRED_NOT_LIVE)).not.toBeInTheDocument();
  });
});

describe("BrandPaymentsPage — Wise chip connect-first marker", () => {
  it("shows the '· Connect Wise first' marker on the actionable Wise chip when Wise isn't connected", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: false,
      hasActiveConnectFunding: false,
    };
    renderPage();

    const chip = await screen.findByRole("button", {
      name: /Wise \(batch payout\)/,
    });
    expect(chip).toBeEnabled();
    expect(screen.getByText(CONNECT_FIRST_MARKER)).toBeInTheDocument();
  });

  it("does NOT show the marker once Wise is connected", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: true,
      hasActiveConnectFunding: false,
    };
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("Wise (batch payout)")).toBeInTheDocument(),
    );
    expect(screen.queryByText(CONNECT_FIRST_MARKER)).not.toBeInTheDocument();
  });
});
