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
import { render, screen, waitFor, cleanup } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const React = require("react");
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy(
      {},
      {
        get:
          (_t, tag: string) =>
          ({ children, ...props }: Record<string, unknown>) => {
            const { initial: _i, animate: _a, exit: _e, transition: _tr, whileTap: _wt, ...rest } =
              props as Record<string, unknown>;
            return React.createElement(tag, rest, children as never);
          },
      },
    ),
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
});
