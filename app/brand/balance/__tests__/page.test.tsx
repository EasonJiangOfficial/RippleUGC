// @vitest-environment jsdom
/**
 * Brand Balance page (Escrow U5) — the gate check + basic render wiring.
 *
 *  1. A 404 from GET /api/brand/escrow (brand not escrow-enabled) bounces to
 *     /brand/payments and renders no tri-bucket UI (spec: "escrow-disabled
 *     brands see nothing new").
 *  2. A 200 summary renders the tri-bucket header with the server's numbers.
 *  3. A genuine fetch failure (network/5xx) shows the error state, not a
 *     silent blank page and not the gate-redirect.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";

// Root-cause fix (2026-07-23): the Proxy's `get` trap must return a STABLE
// per-tag component reference. Without the cache below, `motion.div` (etc.)
// evaluates to a BRAND NEW function identity on every single render — and
// GlassCard (which every escrow card here renders through) is not memoized,
// so it re-renders on every parent state change (gate resolves -> ledger
// effect starts -> ledger resolves). React treats each new `motion.div`
// identity as a DIFFERENT component type across those renders and unmounts +
// remounts the whole subtree each time — so a `findByText` that resolves
// against one mount can find its element detached by the time the assertion
// runs, one render later. This is exactly the shape of the "renders the
// tri-bucket header from a 200 summary" flake: the debug DOM dump showed the
// right numbers rendered, yet `toBeInTheDocument()` still failed — the node
// it had already existed and been swapped out. Caching by tag (the same
// pattern used in PaymentIntegrationsCard.test.tsx / EscrowBalanceHeader.test.tsx)
// gives every `motion.X` access the same identity across renders, matching
// real framer-motion's behavior and eliminating the spurious remounts.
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
            transition: _tr,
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
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const replace = vi.fn();
// A module-level stable object — the real next/navigation useRouter() returns
// a stable ref across renders; a fresh object per call here would make the
// gate-check effect (deps include `router`) re-fire on every render.
const mockRouter = { replace };
vi.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
}));

const toastError = vi.fn();
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: toastError,
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

import BrandBalancePage from "@/app/brand/balance/page";

const SUMMARY = {
  availableCents: 512340,
  pendingCents: 0,
  reservedCents: 180000,
  currency: "USD",
  status: "ACTIVE" as const,
  lifetimeDepositedCents: 2500000,
  lifetimePaidOutCents: 1820000,
  heldCycles: [],
};

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

beforeEach(() => {
  replace.mockClear();
  toastError.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BrandBalancePage", () => {
  it("bounces to /brand/payments on a 404 gate check and renders no tri-bucket UI", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(404, { error: "not enabled" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<BrandBalancePage />);

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/brand/payments"));
    expect(screen.queryByText("Available")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/brand/escrow");
    // Gate 404 must never fall through to a ledger fetch — the page has
    // nothing to show, so it shouldn't call anything else either.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("renders the tri-bucket header from a 200 summary", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/brand/escrow") return Promise.resolve(jsonResponse(200, SUMMARY));
      if (url.startsWith("/api/brand/escrow/ledger")) {
        return Promise.resolve(jsonResponse(200, { entries: [], nextCursor: null }));
      }
      return Promise.resolve(jsonResponse(404, {}));
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<BrandBalancePage />);

    expect(await screen.findByText("$5,123.40")).toBeInTheDocument();
    expect(screen.getByText("$1,800.00")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("shows the error state (not a redirect, not a blank page) on a genuine fetch failure", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("network down"));
    vi.stubGlobal("fetch", fetchMock);

    render(<BrandBalancePage />);

    expect(await screen.findByText(/couldn't load your balance/i)).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  // Contract-drift fix (coordinator, 2026-07-23): POST /api/brand/escrow/deposit
  // REQUIRES idempotencyKey (>=8 chars) per U2's real route schema
  // (app/api/brand/escrow/deposit/route.ts on feat/escrow-deposits) — a
  // request missing it would 400 in production. These prove this page's
  // handleConfirmDeposit actually puts a usable key on the wire, and that the
  // SAME key survives a client-side retry (so the server dedups a double
  // submit / network retry to one deposit instead of two).
  describe("Add Funds — idempotencyKey", () => {
    function depositBodies(fetchMock: ReturnType<typeof vi.fn>) {
      return fetchMock.mock.calls
        .filter(([url, init]) => url === "/api/brand/escrow/deposit" && init?.method === "POST")
        .map(([, init]) => JSON.parse((init as RequestInit).body as string));
    }

    // The page header's "Add funds" button AND the ledger empty-state's own
    // "Add funds" CTA (EscrowLedgerTable) share the exact same accessible
    // name and both wire to the same `setAddFundsOpen(true)` handler — once
    // the ledger fetch resolves to its empty state, `findByRole` for this
    // name is ambiguous (2 matches). Always click the FIRST one (the header
    // button, which renders earlier in the DOM) so this works regardless of
    // whether the ledger has resolved yet.
    async function clickAddFunds() {
      const buttons = await waitFor(() => {
        const found = screen.getAllByRole("button", { name: /add funds/i });
        expect(found.length).toBeGreaterThanOrEqual(1);
        return found;
      });
      fireEvent.click(buttons[0]);
    }

    async function openModalAndFillAmount() {
      render(<BrandBalancePage />);
      await clickAddFunds();
      fireEvent.change(await screen.findByLabelText("Amount in dollars"), {
        target: { value: "2500" },
      });
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: /confirm bank transfer/i }),
        ).toBeEnabled(),
      );
    }

    it("sends a well-formed idempotencyKey, and REUSES it across a retry after a failed submit", async () => {
      let depositCallCount = 0;
      const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url === "/api/brand/escrow") return Promise.resolve(jsonResponse(200, SUMMARY));
        if (url.startsWith("/api/brand/escrow/ledger")) {
          return Promise.resolve(jsonResponse(200, { entries: [], nextCursor: null }));
        }
        if (url === "/api/brand/escrow/deposit/preview") {
          return Promise.resolve(
            jsonResponse(200, { grossCents: 250000, feeCents: 2000, netCreditedCents: 248000 }),
          );
        }
        if (url === "/api/brand/escrow/deposit" && init?.method === "POST") {
          depositCallCount += 1;
          // First attempt fails (simulates a transient error) — the SAME key
          // must be resent on retry. Second attempt succeeds.
          return Promise.resolve(
            depositCallCount === 1
              ? jsonResponse(400, { error: "try again" })
              : jsonResponse(201, { deposit: { id: "dep_1" }, clientSecret: null }),
          );
        }
        return Promise.resolve(jsonResponse(404, {}));
      });
      vi.stubGlobal("fetch", fetchMock);

      await openModalAndFillAmount();

      // First submit — fails, modal stays open (see EscrowAddFundsModal).
      fireEvent.click(screen.getByRole("button", { name: /confirm bank transfer/i }));
      await waitFor(() => expect(depositBodies(fetchMock)).toHaveLength(1));

      const [first] = depositBodies(fetchMock);
      expect(typeof first.idempotencyKey).toBe("string");
      expect(first.idempotencyKey.length).toBeGreaterThanOrEqual(8);
      expect(first.method).toBe("ACH_DEBIT");
      expect(first.amountCents).toBe(250000);

      // Retry — the modal is still open (failure never closes it).
      expect(
        screen.getByRole("button", { name: /confirm bank transfer/i }),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /confirm bank transfer/i }));
      await waitFor(() => expect(depositBodies(fetchMock)).toHaveLength(2));

      const [, second] = depositBodies(fetchMock);
      expect(second.idempotencyKey).toBe(first.idempotencyKey);
    });

    it("mints a NEW idempotencyKey for the next deposit after a confirmed success", async () => {
      const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url === "/api/brand/escrow") return Promise.resolve(jsonResponse(200, SUMMARY));
        if (url.startsWith("/api/brand/escrow/ledger")) {
          return Promise.resolve(jsonResponse(200, { entries: [], nextCursor: null }));
        }
        if (url === "/api/brand/escrow/deposit/preview") {
          return Promise.resolve(
            jsonResponse(200, { grossCents: 250000, feeCents: 2000, netCreditedCents: 248000 }),
          );
        }
        if (url === "/api/brand/escrow/deposit" && init?.method === "POST") {
          return Promise.resolve(
            jsonResponse(201, { deposit: { id: "dep_1" }, clientSecret: null }),
          );
        }
        return Promise.resolve(jsonResponse(404, {}));
      });
      vi.stubGlobal("fetch", fetchMock);

      await openModalAndFillAmount();
      fireEvent.click(screen.getByRole("button", { name: /confirm bank transfer/i }));
      await waitFor(() => expect(depositBodies(fetchMock)).toHaveLength(1));
      // Success closes the modal.
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );

      // Open it again for a second, independent deposit.
      await clickAddFunds();
      fireEvent.change(await screen.findByLabelText("Amount in dollars"), {
        target: { value: "2500" },
      });
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: /confirm bank transfer/i }),
        ).toBeEnabled(),
      );
      fireEvent.click(screen.getByRole("button", { name: /confirm bank transfer/i }));
      await waitFor(() => expect(depositBodies(fetchMock)).toHaveLength(2));

      const [firstDeposit, secondDeposit] = depositBodies(fetchMock);
      expect(secondDeposit.idempotencyKey).not.toBe(firstDeposit.idempotencyKey);
    });
  });
});
