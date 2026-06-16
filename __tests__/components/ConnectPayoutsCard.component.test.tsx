// @vitest-environment jsdom
/**
 * Creator "Connect payouts" card (components/creator/ConnectPayoutsCard).
 *
 *  1. Flag OFF: the status endpoint 404s → the card renders NOTHING.
 *  2. Each status renders its badge + copy (NOT_STARTED / PENDING / READY /
 *     RESTRICTED with requirement chips).
 *  3. Clicking the CTA POSTs the onboarding endpoint and redirects the window
 *     to the returned Stripe Express Account Link URL.
 *
 * All network is stubbed; window.location.href is captured.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(tag, function M({ children, ...props }: Record<string, unknown>) {
        const { initial: _i, animate: _a, exit: _e, transition: _t, layout: _l, ...rest } =
          props as Record<string, unknown>;
        return React.createElement(tag, rest, children as React.ReactNode);
      });
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, k: string) => passthrough(String(k)) }),
  };
});

import { ConnectPayoutsCard } from "@/components/creator/ConnectPayoutsCard";

type StatusBody = Record<string, unknown>;

function okJson(body: StatusBody, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response);
}

function notFound() {
  return okJson({ error: "Not found" }, 404);
}

function statusBody(over: StatusBody = {}): StatusBody {
  return {
    status: "NOT_STARTED",
    payoutsEnabled: false,
    transfersActive: false,
    detailsSubmitted: false,
    disabledReason: null,
    requirementsCurrentlyDue: [],
    requirementsPastDue: [],
    externalAccountLast4: null,
    ...over,
  };
}

const originalLocation = window.location;

beforeEach(() => {
  vi.restoreAllMocks();
  // Replace window.location so we can assert the redirect href.
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { ...originalLocation, href: "" },
  });
});

afterEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: originalLocation,
  });
});

describe("ConnectPayoutsCard — flag gating", () => {
  it("renders nothing when the status endpoint 404s (flag off)", async () => {
    const fetchMock = vi.fn().mockImplementation(() => notFound());
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<ConnectPayoutsCard />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(container.firstChild).toBeNull());
    expect(screen.queryByText("Payouts")).not.toBeInTheDocument();
  });

  it("renders nothing when the user is not a creator (403)", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => okJson({ error: "Forbidden" }, 403));
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<ConnectPayoutsCard />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(container.firstChild).toBeNull());
  });
});

describe("ConnectPayoutsCard — status rendering", () => {
  it("NOT_STARTED shows the Connect payouts CTA", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => okJson(statusBody())),
    );
    render(<ConnectPayoutsCard />);
    expect(await screen.findByText("Not started")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /connect payouts/i }),
    ).toBeInTheDocument();
  });

  it("READY shows the ready badge, bank last4, and NO CTA button", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        okJson(
          statusBody({
            status: "READY",
            payoutsEnabled: true,
            transfersActive: true,
            detailsSubmitted: true,
            externalAccountLast4: "4242",
          }),
        ),
      ),
    );
    render(<ConnectPayoutsCard />);
    expect(await screen.findByText("Ready")).toBeInTheDocument();
    expect(screen.getByText(/4242/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /onboarding|connect payouts/i }),
    ).not.toBeInTheDocument();
  });

  it("RESTRICTED lists the currently-due requirements as chips", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        okJson(
          statusBody({
            status: "RESTRICTED",
            detailsSubmitted: true,
            requirementsCurrentlyDue: ["external_account", "individual.id_number"],
          }),
        ),
      ),
    );
    render(<ConnectPayoutsCard />);
    expect(await screen.findByText("Action needed")).toBeInTheDocument();
    expect(screen.getByText("External Account")).toBeInTheDocument();
    expect(screen.getByText("Id Number")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /continue onboarding/i }),
    ).toBeInTheDocument();
  });
});

describe("ConnectPayoutsCard — onboarding redirect", () => {
  it("POSTs the onboarding endpoint and redirects to the returned URL", async () => {
    const accountLink = "https://connect.stripe.com/setup/e/acct_123/abc";
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/creator/payout-account/onboarding" && init?.method === "POST") {
        return okJson({ url: accountLink });
      }
      return okJson(statusBody());
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<ConnectPayoutsCard />);
    const btn = await screen.findByRole("button", { name: /connect payouts/i });
    fireEvent.click(btn);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/creator/payout-account/onboarding",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    await waitFor(() => expect(window.location.href).toBe(accountLink));
  });
});
