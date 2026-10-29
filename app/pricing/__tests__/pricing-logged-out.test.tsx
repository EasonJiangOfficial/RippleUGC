// @vitest-environment jsdom
/**
 * S4 — /pricing is in app/sitemap.ts and ungated in middleware, so search
 * traffic lands there logged OUT. Clicking Buy produced a native
 * `alert("Unauthorized")` and nothing else: no sign-in, no way back to the
 * plan they were buying.
 *
 * The replacement must send them to /login with a RELATIVE callback. An
 * absolute callback URL is what got this domain flagged by Safe Browsing once
 * already, so the value is built and then run through
 * `safeInternalPath` (lib/safe-redirect.ts).
 *
 * S3 (receiving half) rides along here: /pricing accepts the tier carried from
 * the landing card through signup and preselects that card.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockPush = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

import PricingPage from "@/app/pricing/page";

const fetchMock = vi.fn();
function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

let alertSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  window.history.replaceState({}, "", "/pricing");
  alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
});
afterEach(() => alertSpy.mockRestore());

async function clickBuy(name: RegExp) {
  const user = userEvent.setup();
  render(<PricingPage />);
  await user.click(await screen.findByRole("button", { name }));
  return user;
}

describe("S4 — a logged-out buyer is sent to sign in, not alert()ed", () => {
  it("never fires a browser alert on 401", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(401, { error: "Unauthorized" }),
    );
    await clickBuy(/get creator pro/i);
    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("redirects to /login and returns them to the plan they were buying", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(401, { error: "Unauthorized" }),
    );
    await clickBuy(/get creator pro/i);

    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    const target = mockPush.mock.calls[0][0] as string;
    expect(target.startsWith("/login?callbackUrl=")).toBe(true);

    const cb = decodeURIComponent(new URL(target, "http://x").searchParams.get("callbackUrl")!);
    // RELATIVE, same-origin, and it remembers both the tier and the interval.
    expect(cb.startsWith("/")).toBe(true);
    expect(cb.startsWith("//")).toBe(false);
    expect(cb).not.toMatch(/^https?:/);
    expect(cb).toContain("plan=pro");
    expect(cb).toContain("interval=yearly");
  });

  it("shows other checkout failures in the page, not in an alert", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { error: "Card declined" }));
    await clickBuy(/get ripple max/i);
    expect(await screen.findByTestId("pricing-checkout-error")).toHaveTextContent(
      "Card declined",
    );
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("a network failure is shown in the page too", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await clickBuy(/get creator pro/i);
    expect(await screen.findByTestId("pricing-checkout-error")).toBeInTheDocument();
    expect(alertSpy).not.toHaveBeenCalled();
  });
});

describe("a downgrade refusal carries nextHref — follow it, do not paint a dead error", () => {
  /**
   * POST /api/stripe/checkout 409s year→month / step-down with
   * `{ error, nextHref: "/billing" }`. Before this, /pricing never read
   * nextHref (lines 84–91): the customer got a red sentence and no way to
   * /billing. The money rule itself lives on another branch; this only pins
   * that the page MOVES when the route names a next href.
   */
  it("409 with nextHref=/billing sends them to /billing, not a red sentence", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, {
        error:
          "Changing to a smaller plan happens in billing, so you can see the new price and when it starts.",
        nextHref: "/billing",
      }),
    );
    await clickBuy(/get creator pro/i);

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/billing"));
    expect(screen.queryByTestId("pricing-checkout-error")).not.toBeInTheDocument();
  });

  it("drops an off-site nextHref and still shows the error — no open redirect", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, {
        error: "Changing to a smaller plan happens in billing.",
        nextHref: "https://evil.example/pay",
      }),
    );
    await clickBuy(/get creator pro/i);

    expect(await screen.findByTestId("pricing-checkout-error")).toHaveTextContent(
      "Changing to a smaller plan happens in billing.",
    );
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("an ordinary error with no nextHref still shows in the page", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, { error: "Checkout is paused." }),
    );
    await clickBuy(/get creator pro/i);
    expect(await screen.findByTestId("pricing-checkout-error")).toHaveTextContent(
      "Checkout is paused.",
    );
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("S3 (receiving half) — the carried tier preselects its card", () => {
  it("?plan=max selects Max, not the hardcoded Pro", async () => {
    window.history.replaceState({}, "", "/pricing?plan=max");
    render(<PricingPage />);
    const chosen = await screen.findByTestId("pricing-card-chosen");
    expect(chosen).toHaveTextContent("Ripple Max");
  });

  // SPEC CHANGE 2026-10-23 (owner: "make sure lite plan is still a thing"):
  // this said a `?plan=lite` link must neither select nor sell a Lite card
  // (off sale 2026-10-21). Lite is a sold card again, so the link selects it.
  it("?plan=lite selects the Lite card, and the page sells Lite, Pro and Max", async () => {
    window.history.replaceState({}, "", "/pricing?plan=lite");
    render(<PricingPage />);
    await screen.findByRole("button", { name: /get creator pro/i });
    expect(await screen.findByTestId("pricing-card-chosen")).toHaveTextContent("Ripple Lite");
    expect(screen.getByRole("button", { name: /get ripple lite/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /get ripple max/i })).toBeInTheDocument();
  });

  it("a bogus tier selects nothing rather than guessing", async () => {
    window.history.replaceState({}, "", "/pricing?plan=enterprise");
    render(<PricingPage />);
    await screen.findByRole("button", { name: /get creator pro/i });
    expect(screen.queryByTestId("pricing-card-chosen")).not.toBeInTheDocument();
  });
});

// billing-F4: a legacy Lite subscriber is asked before the new Lite replaces
// their old price, and nothing is resent unless they confirm.
describe("a legacy Lite subscriber choosing Lite on /pricing", () => {
  const REFUSAL = {
    code: "LEGACY_LITE_CONFIRM",
    error: "Your current Lite plan keeps 3 UGC deals and 40 posts a day. The new Lite is 1 UGC deal and 5 posts a day.",
  };

  it("declining the confirm sends nothing more", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    fetchMock.mockResolvedValueOnce(jsonResponse(409, REFUSAL));
    await clickBuy(/get ripple lite/i);
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining("3 UGC deals")));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    confirmSpy.mockRestore();
  });

  it("confirming resends with confirmLegacyLite", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(409, REFUSAL))
      .mockResolvedValueOnce(jsonResponse(200, { url: null, error: "Already subscribed" }));
    await clickBuy(/get ripple lite/i);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const second = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string);
    expect(second).toMatchObject({ tier: "LITE", confirmLegacyLite: true });
    confirmSpy.mockRestore();
  });
});

// ui-F3: owner, 2026-09-02 — the Lite card "should not mention not having the
// ripple agent". Pro still lists it as absent.
describe("the /pricing Lite card", () => {
  it("does not list the research agent under Not in this plan; Pro still does", async () => {
    render(<PricingPage />);
    const liteButton = await screen.findByRole("button", { name: /get ripple lite/i });
    const proButton = await screen.findByRole("button", { name: /get creator pro/i });
    // Walk up to the nearest ancestor holding both the button and a feature list.
    const card = (el: HTMLElement) => {
      let n: HTMLElement | null = el;
      while (n && !n.querySelector("ul")) n = n.parentElement;
      return n!;
    };
    expect(card(liteButton).textContent).not.toContain("Research agent");
    expect(card(proButton).textContent).toContain("Research agent");
  });
});
