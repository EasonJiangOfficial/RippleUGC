// @vitest-environment jsdom
/**
 * Brand Payments page — Wise-rail selector copy + connect-first affordance.
 *
 * TRUTHFULNESS CONTRACT (post-launch — this INVERTS the pre-launch invariant that
 * this suite used to defend):
 * Wise automated payouts are LAUNCHED (the two Wise SiteSettings switches are the
 * gate; an empty allowlist means every brand). There is now a real UI path to
 * connect Wise, so the payments page MUST NOT say "coming soon" / "aren't live
 * yet".
 *
 * Owner ruling (2026-07-23): rail + auto payout are set ONLY per creator — the
 * "Default payout method" row (chips + toggle + "Applies to creators without
 * their own setting") is REMOVED. The per-creator table's selectors/toggles are
 * the only controls; a creator with no rail set shows an explicit "Not set"
 * state, and the Wise-unavailable warning class the old row carried lives
 * entirely per-creator now (it already existed there from #959).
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

// The "· Connect Wise first" marker the OLD defaults-row Wise chip carried.
const CONNECT_FIRST_MARKER = "· Connect Wise first";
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

describe("BrandPaymentsPage — no brand-level payout card or row anywhere (owner, 2026-07-22 card + 2026-07-23 defaults row)", () => {
  it("renders NO 'Payout method' card, NO 'Default payout method' row, no card/row caption — and zero retired 'coming soon' / 'not live' copy", async () => {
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

    // Owner removal: neither the old brand-level card NOR the roster's
    // "Default payout method" row exist — per-creator selection (the roster
    // table's own selectors/toggles) is the ONLY rail control now.
    expect(screen.queryByText("Payout method")).not.toBeInTheDocument();
    expect(screen.queryByText("Default payout method")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Applies to creators without their own setting/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(CONNECT_FIRST_MARKER)).not.toBeInTheDocument();
    // Truthfulness stays: the retired pre-launch copy never returns anywhere.
    expect(screen.queryByText(RETIRED_COMING_SOON)).not.toBeInTheDocument();
    expect(screen.queryByText(RETIRED_NOT_LIVE)).not.toBeInTheDocument();
  });
});

// ── The removed row's warning class lives entirely per-creator now ───────────
// (already existed from #959 — PaymentsCreatorRoster.test.tsx and
// roster/__tests__/connect-status.test.ts pin the per-creator rendering and
// server derivation in full; this file only pins that nothing brand-level
// survives the removal).
