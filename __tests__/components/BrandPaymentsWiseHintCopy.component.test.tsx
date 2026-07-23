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

describe("BrandPaymentsPage — the Payout-method CARD is REMOVED (owner, 2026-07-22)", () => {
  it("renders NO 'Payout method' card, no card caption — and still zero retired 'coming soon' / 'not live' copy", async () => {
    payoutMethodBody = {
      method: "STRIPE_CONNECT",
      hasConnectedWise: false,
      hasActiveConnectFunding: true,
    };
    renderPage();

    // The page settles (the payments tab strip renders).
    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.some((c) =>
          String(c[0]).startsWith("/api/brand/payout-method"),
        ),
      ).toBe(true),
    );

    // Owner removal: the brand-level card is gone — per-creator selection (the
    // roster table's defaults row) is the only rail control now.
    expect(screen.queryByText("Payout method")).not.toBeInTheDocument();
    expect(screen.queryByText(INVITATION_CAPTION)).not.toBeInTheDocument();
    expect(screen.queryByText(CONNECT_FIRST_MARKER)).not.toBeInTheDocument();
    // Truthfulness stays: the retired pre-launch copy never returns anywhere.
    expect(screen.queryByText(RETIRED_COMING_SOON)).not.toBeInTheDocument();
    expect(screen.queryByText(RETIRED_NOT_LIVE)).not.toBeInTheDocument();
    expect(screen.queryByText(AMBER_CONNECT_ABOVE)).not.toBeInTheDocument();
  });
});

// ── The connect-first affordance moved INTO the roster defaults row ──────────
// (PaymentsCreatorRoster payoutDefaults — the replacement control surface).

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));
vi.mock("@/components/campaigns/ManualMatchPanel", () => ({
  ManualMatchPanel: () => null,
}));
vi.mock("@/components/brand/BrandVideoMatchingSection", () => ({
  brandMatchPanelEndpoints: () => ({}),
}));

import { PaymentsCreatorRoster } from "@/components/brand/PaymentsCreatorRoster";

const ROSTER_CYCLE = {
  id: "cycle-1",
  status: "OPEN",
  periodStart: "2026-07-01T00:00:00.000Z",
  periodEnd: "2026-08-01T00:00:00.000Z",
  campaign: { name: "Summer" },
};

function rosterFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/roster")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          cycle: { id: "cycle-1" },
          mode: "live",
          // The defaults row renders with the table — one minimal creator.
          creators: [
            {
              id: "c1",
              name: "Ada",
              image: null,
              accounts: [],
              videoCount: 0,
              totalViews: 0,
              basePay: 0,
              bonusPay: 0,
              cpmPay: 0,
              totalPay: 0,
              payoutStatus: "UNPAID",
              hasEntry: false,
              payoutRail: {
                override: null,
                autoPayoutOverride: null,
                effectiveRail: "STRIPE_CONNECT",
                effectiveAutoPayout: true,
                warning: null,
              },
            },
          ],
        }),
      } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
  });
}

function defaultsProps(over: Partial<Record<string, unknown>> = {}) {
  return {
    method: "STRIPE_CONNECT" as const,
    autoPayout: true,
    hasConnectedWise: false,
    hasActiveConnectFunding: true,
    wisePayoutsEnabled: true,
    stripeConnectEnabled: true,
    saving: false,
    error: "",
    onSelectMethod: vi.fn(),
    onToggleAutoPayout: vi.fn(),
    onConnectWise: vi.fn(),
    ...over,
  };
}

describe("Roster defaults row — Wise connect-first affordance (post-card home)", () => {
  it("unconnected Wise chip shows '· connect first' and deep-links to connect — it does NOT select the rail", async () => {
    vi.stubGlobal("fetch", rosterFetch());
    const props = defaultsProps();
    render(
      <PaymentsCreatorRoster cycle={ROSTER_CYCLE} payoutDefaults={props} />,
    );

    const wiseChip = await screen.findByRole("button", { name: /Wise/ });
    expect(wiseChip.textContent).toMatch(/connect first/i);
    fireEvent.click(wiseChip);
    expect(props.onConnectWise).toHaveBeenCalledTimes(1);
    expect(props.onSelectMethod).not.toHaveBeenCalled();
    // Retired pre-launch copy stays retired in the new control too.
    expect(screen.queryByText(RETIRED_COMING_SOON)).not.toBeInTheDocument();
    expect(screen.queryByText(RETIRED_NOT_LIVE)).not.toBeInTheDocument();
  });

  it("once Wise is connected the marker is gone and clicking SELECTS the rail", async () => {
    vi.stubGlobal("fetch", rosterFetch());
    const props = defaultsProps({ hasConnectedWise: true });
    render(
      <PaymentsCreatorRoster cycle={ROSTER_CYCLE} payoutDefaults={props} />,
    );

    const wiseChip = await screen.findByRole("button", { name: "Wise" });
    expect(wiseChip.textContent).not.toMatch(/connect first/i);
    fireEvent.click(wiseChip);
    expect(props.onSelectMethod).toHaveBeenCalledWith("WISE");
    expect(props.onConnectWise).not.toHaveBeenCalled();
  });

  it("WISE default + not connected → the truthful manual-payout amber (no 'not live' language)", async () => {
    vi.stubGlobal("fetch", rosterFetch());
    render(
      <PaymentsCreatorRoster
        cycle={ROSTER_CYCLE}
        payoutDefaults={defaultsProps({
          method: "WISE",
          hasConnectedWise: false,
        })}
      />,
    );

    expect(
      await screen.findByText(
        /Wise isn['\u2019]t connected — creators on the default will be left for manual payout/i,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(RETIRED_COMING_SOON)).not.toBeInTheDocument();
    expect(screen.queryByText(RETIRED_NOT_LIVE)).not.toBeInTheDocument();
  });
});
