// @vitest-environment jsdom
/**
 * Component tests for PayoutInfoCard — the creator-facing "How you get
 * paid" surface (owner directive, 2026-07-23: set on the creator side).
 *
 * Covers:
 *  - loading + priority derivation (STRIPE_CONNECT rail > WISE rail > saved
 *    PayPal/Wise identity) drives the displayed "on file" badge;
 *  - creator can SET/SWITCH each of the three methods, and the right
 *    request(s) fire for each (brand-payout-info POST + payout-rail PATCH,
 *    or payout-rail PATCH alone for Stripe);
 *  - per-method status (Stripe verified?/PayPal email set?/Wise details
 *    complete?);
 *  - Remove clears the right thing per method;
 *  - the "brand hasn't configured a payout method" empty state now also
 *    accounts for Stripe being globally unavailable.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => toast,
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(String(tag)) }),
  };
});

import { PayoutInfoCard } from "@/components/creator/PayoutInfoCard";

const BRAND_ID = "brand-A";
const BRAND_NAME = "Acme";

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function installFetch(
  handlers: Partial<{
    info: () => unknown;
    rail: () => unknown;
    stripe: { status: number; body: unknown } | null; // null = 404 (flag off)
  }>,
  calls: Call[],
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const u = new URL(url, "http://localhost");
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url: u.pathname, method, body });

      if (u.pathname === `/api/creator/brand-payout-info/${BRAND_ID}` && method === "GET") {
        return new Response(JSON.stringify(handlers.info?.() ?? {
          brandId: BRAND_ID,
          brandName: BRAND_NAME,
          method: null,
          details: null,
          acceptedMethods: [],
          defaultMethod: null,
        }), { status: 200 });
      }
      if (u.pathname === "/api/creator/brand-payout-info" && method === "POST") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (u.pathname === `/api/creator/brand-payout-info/${BRAND_ID}` && method === "DELETE") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (u.pathname === `/api/creator/payout-rail/${BRAND_ID}` && method === "GET") {
        return new Response(
          JSON.stringify(handlers.rail?.() ?? { brandId: BRAND_ID, rail: null }),
          { status: 200 },
        );
      }
      if (u.pathname === `/api/creator/payout-rail/${BRAND_ID}` && method === "PATCH") {
        return new Response(JSON.stringify({ ok: true, rail: body?.rail ?? null }), {
          status: 200,
        });
      }
      if (u.pathname === "/api/creator/payout-account" && method === "GET") {
        if (handlers.stripe === null || handlers.stripe === undefined) {
          return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
        }
        return new Response(JSON.stringify(handlers.stripe.body), {
          status: handlers.stripe.status,
        });
      }
      return new Response(JSON.stringify({ error: `unexpected ${method} ${u.pathname}` }), {
        status: 500,
      });
    }),
  );
}

async function openCard() {
  render(<PayoutInfoCard brandId={BRAND_ID} brandName={BRAND_NAME} />);
  await waitFor(() => expect(screen.getByText(/How you get paid/)).toBeInTheDocument());
  fireEvent.click(screen.getByText(/How you get paid/));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PayoutInfoCard — loading + priority derivation", () => {
  it("STRIPE_CONNECT rail wins the 'on file' badge even when a PayPal identity also exists", async () => {
    const calls: Call[] = [];
    installFetch(
      {
        info: () => ({
          brandId: BRAND_ID,
          brandName: BRAND_NAME,
          method: "PAYPAL",
          details: { paypalEmail: "a@x.com" },
          acceptedMethods: ["PAYPAL"],
          defaultMethod: "PAYPAL",
        }),
        rail: () => ({ brandId: BRAND_ID, rail: "STRIPE_CONNECT" }),
        stripe: { status: 200, body: { status: "READY", payoutsEnabled: true } },
      },
      calls,
    );
    render(<PayoutInfoCard brandId={BRAND_ID} brandName={BRAND_NAME} />);
    await waitFor(() =>
      expect(screen.getByText("Bank (Stripe) on file")).toBeInTheDocument(),
    );
  });

  it("no rail, saved WISE identity → 'Wise on file'", async () => {
    const calls: Call[] = [];
    installFetch(
      {
        info: () => ({
          brandId: BRAND_ID,
          brandName: BRAND_NAME,
          method: "WISE",
          details: { wiseEmail: "a@wise.com" },
          acceptedMethods: ["WISE"],
          defaultMethod: "WISE",
        }),
        rail: () => ({ brandId: BRAND_ID, rail: null }),
        stripe: null,
      },
      calls,
    );
    render(<PayoutInfoCard brandId={BRAND_ID} brandName={BRAND_NAME} />);
    await waitFor(() => expect(screen.getByText("Wise on file")).toBeInTheDocument());
  });

  it("nothing saved, nothing available → no badge, empty-state copy once expanded", async () => {
    const calls: Call[] = [];
    installFetch({ rail: () => ({ brandId: BRAND_ID, rail: null }), stripe: null }, calls);
    await openCard();
    expect(screen.queryByText(/on file/)).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByText(/Acme hasn.t configured a payout method yet/),
      ).toBeInTheDocument(),
    );
  });
});

describe("PayoutInfoCard — set/switch each method", () => {
  it("switching to Bank (Stripe) PATCHes the rail — no brand-payout-info write at all", async () => {
    const calls: Call[] = [];
    installFetch(
      {
        info: () => ({
          brandId: BRAND_ID,
          brandName: BRAND_NAME,
          method: "PAYPAL",
          details: { paypalEmail: "a@x.com" },
          acceptedMethods: ["PAYPAL"],
          defaultMethod: "PAYPAL",
        }),
        rail: () => ({ brandId: BRAND_ID, rail: null }),
        stripe: { status: 200, body: { status: "READY", payoutsEnabled: true } },
      },
      calls,
    );
    await openCard();

    await waitFor(() => expect(screen.getByText("Bank (Stripe)")).toBeInTheDocument());
    fireEvent.click(screen.getByText("Bank (Stripe)"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url === `/api/creator/payout-rail/${BRAND_ID}` &&
            c.body?.rail === "STRIPE_CONNECT",
        ),
      ).toBe(true),
    );
    expect(
      calls.some((c) => c.url === "/api/creator/brand-payout-info" && c.method === "POST"),
    ).toBe(false);
    expect(toast.success).toHaveBeenCalledWith("Payout method saved");
  });

  it("switching to PayPal: enters email, POSTs brand-payout-info, and clears the rail to null", async () => {
    const calls: Call[] = [];
    installFetch(
      {
        rail: () => ({ brandId: BRAND_ID, rail: "WISE" }),
        stripe: { status: 200, body: { status: "READY", payoutsEnabled: true } },
        info: () => ({
          brandId: BRAND_ID,
          brandName: BRAND_NAME,
          method: null,
          details: null,
          acceptedMethods: ["PAYPAL", "WISE"],
          defaultMethod: "PAYPAL",
        }),
      },
      calls,
    );
    await openCard();

    await waitFor(() => expect(screen.getByText("PayPal")).toBeInTheDocument());
    fireEvent.click(screen.getByText("PayPal"));

    const emailInput = await screen.findByPlaceholderText("you@example.com");
    fireEvent.change(emailInput, { target: { value: "creator@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(
        calls.some((c) => c.url === "/api/creator/brand-payout-info" && c.method === "POST"),
      ).toBe(true),
    );
    const post = calls.find(
      (c) => c.url === "/api/creator/brand-payout-info" && c.method === "POST",
    )!;
    expect(post.body).toEqual({
      brandId: BRAND_ID,
      method: "PAYPAL",
      details: { paypalEmail: "creator@example.com" },
    });
    const railPatch = calls.find(
      (c) => c.url === `/api/creator/payout-rail/${BRAND_ID}` && c.method === "PATCH",
    )!;
    expect(railPatch.body).toEqual({ rail: null });
  });

  it("switching to Wise: enters email, POSTs brand-payout-info, and PATCHes rail:WISE", async () => {
    const calls: Call[] = [];
    installFetch(
      {
        rail: () => ({ brandId: BRAND_ID, rail: null }),
        stripe: null,
        info: () => ({
          brandId: BRAND_ID,
          brandName: BRAND_NAME,
          method: "PAYPAL",
          details: { paypalEmail: "old@x.com" },
          acceptedMethods: ["PAYPAL", "WISE"],
          defaultMethod: "PAYPAL",
        }),
      },
      calls,
    );
    await openCard();

    await waitFor(() => expect(screen.getByText("Wise")).toBeInTheDocument());
    fireEvent.click(screen.getByText("Wise"));

    const wiseEmailInput = await screen.findByPlaceholderText("you@example.com");
    fireEvent.change(wiseEmailInput, { target: { value: "creator@wise.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url === `/api/creator/payout-rail/${BRAND_ID}` &&
            c.body?.rail === "WISE",
        ),
      ).toBe(true),
    );
    const post = calls.find(
      (c) => c.url === "/api/creator/brand-payout-info" && c.method === "POST",
    )!;
    expect(post.body).toEqual({
      brandId: BRAND_ID,
      method: "WISE",
      details: { wiseEmail: "creator@wise.com" },
    });
  });

  it("PayPal validation: empty email blocks Save with no request fired", async () => {
    const calls: Call[] = [];
    installFetch(
      {
        rail: () => ({ brandId: BRAND_ID, rail: null }),
        stripe: null,
        info: () => ({
          brandId: BRAND_ID,
          brandName: BRAND_NAME,
          method: null,
          details: null,
          acceptedMethods: ["PAYPAL"],
          defaultMethod: "PAYPAL",
        }),
      },
      calls,
    );
    await openCard();
    await waitFor(() => expect(screen.getByPlaceholderText("you@example.com")).toBeInTheDocument());

    const saveButton = screen.getByRole("button", { name: "Save" });
    expect(saveButton).toBeDisabled();
    expect(
      calls.some((c) => c.url === "/api/creator/brand-payout-info" && c.method === "POST"),
    ).toBe(false);
  });
});

describe("PayoutInfoCard — Stripe status display", () => {
  it("shows 'Verified' with no setup link when payoutsEnabled is true", async () => {
    const calls: Call[] = [];
    installFetch(
      {
        rail: () => ({ brandId: BRAND_ID, rail: "STRIPE_CONNECT" }),
        stripe: { status: 200, body: { status: "READY", payoutsEnabled: true } },
        info: () => ({
          brandId: BRAND_ID,
          brandName: BRAND_NAME,
          method: null,
          details: null,
          acceptedMethods: [],
          defaultMethod: null,
        }),
      },
      calls,
    );
    await openCard();
    await waitFor(() => expect(screen.getByText("Verified")).toBeInTheDocument());
    expect(screen.queryByText(/Set up Stripe in Settings/)).not.toBeInTheDocument();
  });

  it("shows a Settings link when Stripe is chosen but not yet ready", async () => {
    const calls: Call[] = [];
    installFetch(
      {
        rail: () => ({ brandId: BRAND_ID, rail: "STRIPE_CONNECT" }),
        stripe: { status: 200, body: { status: "PENDING", payoutsEnabled: false } },
        info: () => ({
          brandId: BRAND_ID,
          brandName: BRAND_NAME,
          method: null,
          details: null,
          acceptedMethods: [],
          defaultMethod: null,
        }),
      },
      calls,
    );
    await openCard();
    await waitFor(() =>
      expect(screen.getByText("Pending verification")).toBeInTheDocument(),
    );
    expect(
      screen.getByRole("link", { name: /Continue Stripe setup in Settings/ }),
    ).toHaveAttribute("href", "/settings");
  });
});

describe("PayoutInfoCard — Remove", () => {
  it("removing a Stripe-chosen method PATCHes rail:null, no brand-payout-info DELETE", async () => {
    const calls: Call[] = [];
    installFetch(
      {
        rail: () => ({ brandId: BRAND_ID, rail: "STRIPE_CONNECT" }),
        stripe: { status: 200, body: { status: "READY", payoutsEnabled: true } },
        info: () => ({
          brandId: BRAND_ID,
          brandName: BRAND_NAME,
          method: null,
          details: null,
          acceptedMethods: [],
          defaultMethod: null,
        }),
      },
      calls,
    );
    await openCard();
    await waitFor(() => expect(screen.getByRole("button", { name: /Remove/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Remove/ }));

    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url === `/api/creator/payout-rail/${BRAND_ID}` &&
            c.body?.rail === null,
        ),
      ).toBe(true),
    );
    expect(
      calls.some((c) => c.url === `/api/creator/brand-payout-info/${BRAND_ID}` && c.method === "DELETE"),
    ).toBe(false);
  });

  it("removing a saved PayPal identity DELETEs brand-payout-info AND clears the rail (safety)", async () => {
    const calls: Call[] = [];
    installFetch(
      {
        rail: () => ({ brandId: BRAND_ID, rail: null }),
        stripe: null,
        info: () => ({
          brandId: BRAND_ID,
          brandName: BRAND_NAME,
          method: "PAYPAL",
          details: { paypalEmail: "a@x.com" },
          acceptedMethods: ["PAYPAL"],
          defaultMethod: "PAYPAL",
        }),
      },
      calls,
    );
    await openCard();
    await waitFor(() => expect(screen.getByRole("button", { name: /Remove/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Remove/ }));

    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.method === "DELETE" && c.url === `/api/creator/brand-payout-info/${BRAND_ID}`,
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url === `/api/creator/payout-rail/${BRAND_ID}` &&
            c.body?.rail === null,
        ),
      ).toBe(true),
    );
  });
});
