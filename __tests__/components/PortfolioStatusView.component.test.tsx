// @vitest-environment jsdom
/**
 * StatusView — the in-app portfolio status page.
 *
 * UI proof for "the portfolio is free on every plan": the rendered page must
 * show NO price and NO payment language, and the call to action must read as a
 * grant ("Keep my portfolio") rather than a purchase.
 *
 * The component takes no plan input — it renders from the magic-link status
 * payload alone — so one render covers a FREE creator, a PRO creator, and a
 * logged-out visitor identically. That is the point: there is no tier left that
 * could branch it back to a charge.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StatusView } from "@/components/portfolio/StatusView";
import type { PublicPortfolioView } from "@/lib/portfolio/serialize";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: null, status: "unauthenticated" }),
}));
vi.mock("@/components/portfolio/LiveLogStream", () => ({
  LiveLogStream: () => null,
}));

/** Anything that would read to a creator as "this costs money". */
const PRICE_OR_PAYMENT =
  /\$\d|\bpay\b|\bpays\b|\bpaid\b|\bpayment\b|\bcheckout\b|\bsubscription\b/i;

function view(overrides: Partial<PublicPortfolioView> = {}): PublicPortfolioView {
  return {
    id: "pf_abc",
    slug: "ava",
    status: "LIVE_TRIAL",
    liveUrl: "https://ava.rippleugc.com",
    customDomain: null,
    customDomainVerified: false,
    isPaid: false,
    trialEndsAt: new Date(Date.now() + 86_400_000).toISOString(),
    trialMsRemaining: 86_400_000,
    regenerationCount: 0,
    regenLimit: 3,
    generationFailed: false,
    claimed: false,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function stubStatusFetch(portfolio: PublicPortfolioView, keepResponse?: unknown) {
  const fetchSpy = vi.fn(async (url: string) => {
    if (url.includes("/api/portfolio/status")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ portfolio, canManage: true }),
      } as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => keepResponse ?? { granted: true, restored: false },
    } as Response;
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("<StatusView /> — no price on any plan", () => {
  it("offers a free keep on a LIVE_TRIAL portfolio, with no price anywhere", async () => {
    stubStatusFetch(view());
    const { container } = render(<StatusView token="tok" />);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /keep my portfolio/i }),
      ).toBeInTheDocument();
    });

    expect(container.textContent ?? "").not.toMatch(PRICE_OR_PAYMENT);
    expect(container.textContent ?? "").not.toContain("$50");
    // The old purchase CTA is gone for good.
    expect(
      screen.queryByRole("button", { name: /keep my portfolio \(\$50\)/i }),
    ).toBeNull();
  });

  it("shows no price on a TAKEN_DOWN portfolio either — restoring is free", async () => {
    stubStatusFetch(view({ status: "TAKEN_DOWN", liveUrl: null }));
    const { container } = render(<StatusView token="tok" />);

    await waitFor(() => {
      expect(screen.getByText(/restore your portfolio/i)).toBeInTheDocument();
    });
    expect(container.textContent ?? "").not.toMatch(PRICE_OR_PAYMENT);
  });

  it("shows no price on an already-permanent portfolio", async () => {
    stubStatusFetch(view({ status: "PAID", isPaid: true }));
    const { container } = render(<StatusView token="tok" />);

    await waitFor(() => {
      expect(screen.getByText(/permanently online/i)).toBeInTheDocument();
    });
    expect(container.textContent ?? "").not.toMatch(PRICE_OR_PAYMENT);
  });
});

describe("<StatusView /> — the keep button grants, it does not charge", () => {
  it("POSTs to the free keep-forever endpoint and never to a checkout route", async () => {
    const fetchSpy = stubStatusFetch(view());
    render(<StatusView token="tok" />);

    const button = await screen.findByRole("button", {
      name: /keep my portfolio/i,
    });
    await userEvent.setup().click(button);

    await waitFor(() => {
      const urls = fetchSpy.mock.calls.map((c) => String(c[0]));
      expect(urls.some((u) => u.includes("/keep-forever?token=tok"))).toBe(true);
      expect(urls.some((u) => u.includes("/checkout"))).toBe(false);
    });

    await waitFor(() => {
      expect(screen.getByText(/yours to keep/i)).toBeInTheDocument();
    });
  });
});
