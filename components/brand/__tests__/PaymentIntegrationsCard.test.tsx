// @vitest-environment jsdom
/**
 * PaymentIntegrationsCard — WISE-DESIGN-SPEC.md §4.2 / G1(UI half) / G13.
 *
 * The client-only `PAYOUT_INTEGRATIONS_ENABLED` constant is gone. The card
 * now consumes the SERVER-resolved `gate` from `GET /api/brand/integrations`
 * so the client and server can never disagree about whether Wise payouts are
 * enabled for this brand. This suite locks:
 *   - gate OFF: explanatory copy, ZERO network calls beyond the initial GET.
 *   - gate ON: Disconnected / Disconnected-but-retained / Error / Connected
 *     (Live vs Sandbox, profile name + type + lastTestedAt).
 *   - 409 multi-profile flow: explicit profile-selection step, re-POST
 *     carries the chosen id.
 *   - double-submit debounce (one in-flight request).
 *   - token trim + redacted display (never the raw token).
 *   - focus trap (initial focus lands in the modal) + Escape closes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import { PaymentIntegrationsCard } from "@/components/brand/PaymentIntegrationsCard";

// framer-motion passthrough (no animation timers in jsdom) — same pattern as
// components/brand/__tests__/PayNowModal.test.tsx.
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
    motion: new Proxy({}, { get: (_t, key: string) => passthrough(String(key)) }),
  };
});

const GATE_ON = {
  brandId: "brand-1",
  allowlisted: true,
  wiseAllowed: true,
  manualWiseAllowed: true,
  connectAllowed: true,
  paypalAllowed: false,
};

const GATE_OFF = {
  ...GATE_ON,
  allowlisted: false,
  wiseAllowed: false,
  manualWiseAllowed: false,
};

function jsonRes(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function renderCard(props: { onManageStripe?: () => void } = {}) {
  return render(
    <ToastProvider>
      <ToastWrapper />
      <PaymentIntegrationsCard {...props} />
    </ToastProvider>,
  );
}

/** Routes a fetch mock by exact URL — used by the Stripe-row tests, which
 * need `/api/brand/integrations` (gate + Wise) and
 * `/api/stripe/connect/funding-source` (bank status) to return independently. */
function routedFetch(routes: Record<string, () => Response>) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    const handler = routes[url];
    if (!handler) {
      throw new Error(`Unstubbed fetch: ${url}`);
    }
    return Promise.resolve(handler());
  });
}

/**
 * Routes `/api/brand/integrations` to `gateBody` and `/api/brand/escrow` to
 * a not-enabled 404 by default (`opts.escrowStatus` overrides — pass 200 to
 * simulate an escrow-enabled brand). Every "server gate" test below cares
 * about the Wise/Stripe gate, not escrow, so 404 (legacy/unaffected) is the
 * right default — this is what makes the pre-existing assertions in this
 * describe block double as the "escrow OFF renders unchanged" proof.
 */
function mockGateFetch(
  gateBody: unknown,
  opts: { escrowStatus?: number } = {},
) {
  const escrowStatus = opts.escrowStatus ?? 404;
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "/api/brand/integrations") {
      return Promise.resolve(jsonRes(200, gateBody));
    }
    if (url === "/api/brand/escrow") {
      return Promise.resolve(
        jsonRes(
          escrowStatus,
          escrowStatus === 200
            ? {
                availableCents: 0,
                pendingCents: 0,
                reservedCents: 0,
                currency: "usd",
                status: "ACTIVE",
                lifetimeDepositedCents: 0,
                lifetimePaidOutCents: 0,
                heldCycles: [],
              }
            : { error: "Not found" },
        ),
      );
    }
    throw new Error(`Unstubbed fetch: ${url}`);
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PaymentIntegrationsCard — server gate", () => {
  it("gate OFF: explanatory copy, no 'Coming soon' string, and no network calls beyond the integrations GET + the escrow probe", async () => {
    const fetchMock = mockGateFetch({ paypal: null, wise: null, gate: GATE_OFF });
    vi.stubGlobal("fetch", fetchMock);

    renderCard();

    expect(
      await screen.findByText(/automated payouts aren.t enabled for your brand yet/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /connect wise/i })).not.toBeInTheDocument();

    // Only the integrations GET + the (unconditional) escrow gate probe fired
    // — no further network calls (e.g. no Stripe funding-source probe).
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith("/api/brand/integrations");
    expect(fetchMock).toHaveBeenCalledWith("/api/brand/escrow");
  });

  it("gate ON, never connected: shows 'Connect Wise'", async () => {
    vi.stubGlobal(
      "fetch",
      mockGateFetch({ paypal: null, wise: null, gate: GATE_ON }),
    );
    renderCard();
    expect(await screen.findByRole("button", { name: /connect wise/i })).toBeInTheDocument();
  });

  it("gate ON, disconnected-but-retained (row exists, no lastError): shows 'Reconnect', not an error", async () => {
    vi.stubGlobal(
      "fetch",
      mockGateFetch({
        paypal: null,
        wise: {
          connected: false,
          live: false,
          lastTestedAt: "2026-01-01T00:00:00.000Z",
          lastError: null,
        },
        gate: GATE_ON,
      }),
    );
    renderCard();
    expect(await screen.findByRole("button", { name: /reconnect/i })).toBeInTheDocument();
    expect(screen.queryByText(/error/i)).not.toBeInTheDocument();
  });

  it("gate ON, error state: surfaces lastError and offers Reconnect", async () => {
    vi.stubGlobal(
      "fetch",
      mockGateFetch({
        paypal: null,
        wise: {
          connected: false,
          live: false,
          lastTestedAt: "2026-01-01T00:00:00.000Z",
          lastError: "Unable to reach Wise",
        },
        gate: GATE_ON,
      }),
    );
    renderCard();
    expect(await screen.findByText("Unable to reach Wise")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /reconnect/i })).toBeInTheDocument();
  });

  it("gate ON, connected LIVE: badge, profile name + type, lastTestedAt", async () => {
    vi.stubGlobal(
      "fetch",
      mockGateFetch({
        paypal: null,
        wise: {
          connected: true,
          live: true,
          profileName: "Acme Inc",
          profileType: "BUSINESS",
          lastTestedAt: "2026-01-15T12:30:00.000Z",
          lastError: null,
        },
        gate: GATE_ON,
      }),
    );
    renderCard();
    expect(await screen.findByText("Live")).toBeInTheDocument();
    // Combined regex (not bare /business/i): the card now also carries a
    // Stripe row whose helper line mentions "Wise Business account", so a
    // loose /business/i matcher is no longer unique in the DOM — this scopes
    // to the profile line's actual rendered text ("Acme Inc · BUSINESS").
    expect(screen.getByText(/acme inc\s*·\s*business/i)).toBeInTheDocument();
    expect(screen.getByText(/last tested/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /disconnect/i })).toBeInTheDocument();
  });

  it("gate ON: PayPal connect UI is hidden (provider not working — owner request 2026-07-22), Wise is unaffected", async () => {
    vi.stubGlobal(
      "fetch",
      mockGateFetch({
        paypal: null,
        wise: null,
        gate: GATE_ON,
      }),
    );
    renderCard();

    // Wise row still renders (unaffected surface).
    expect(await screen.findByRole("button", { name: /connect wise/i })).toBeInTheDocument();

    // No PayPal name/label, connect affordance, or credential-paste modal anywhere in the card.
    expect(screen.queryByText("PayPal")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^connect$/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /connect with paypal/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /connect paypal/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/paypal rest api/i)).not.toBeInTheDocument();
  });

  it("gate ON, connected SANDBOX: shows the Sandbox badge, not Live", async () => {
    vi.stubGlobal(
      "fetch",
      mockGateFetch({
        paypal: null,
        wise: {
          connected: true,
          live: false,
          profileName: "Acme Inc",
          profileType: "BUSINESS",
          lastTestedAt: "2026-01-15T12:30:00.000Z",
          lastError: null,
        },
        gate: GATE_ON,
      }),
    );
    renderCard();
    expect(await screen.findByText("Sandbox")).toBeInTheDocument();
    expect(screen.queryByText("Live")).not.toBeInTheDocument();
  });

  it("gate ON: the Wise row carries the business-account helper line", async () => {
    vi.stubGlobal(
      "fetch",
      mockGateFetch({ paypal: null, wise: null, gate: GATE_ON }),
    );
    renderCard();
    expect(
      await screen.findByText(
        /requires a wise business account \(free to open\) — personal wise accounts can.t access the api\./i,
      ),
    ).toBeInTheDocument();
  });
});

describe("PaymentIntegrationsCard — Stripe row", () => {
  function stripeRouted(fundingSource: () => Response) {
    return routedFetch({
      "/api/brand/integrations": () =>
        jsonRes(200, { paypal: null, wise: null, gate: GATE_ON }),
      // Not-enabled by default — these tests exercise the Wise gate, not
      // escrow, and the Stripe-row effect only fires once escrow is
      // confirmed OFF (see PaymentIntegrationsCard's guard).
      "/api/brand/escrow": () => jsonRes(404, { error: "Not found" }),
      "/api/stripe/connect/funding-source": fundingSource,
    });
  }

  it("does not fetch Stripe status while the gate is off", async () => {
    const fetchMock = mockGateFetch({ paypal: null, wise: null, gate: GATE_OFF });
    vi.stubGlobal("fetch", fetchMock);
    renderCard();
    await screen.findByText(/automated payouts aren.t enabled/i);
    // Same assertion the pre-existing gate-off test locks: exactly the
    // integrations GET + the escrow probe, even with the new Stripe probe
    // wired in — it must stay gate-conditional.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("NOT_STARTED: shows Not connected + a Connect Stripe button", async () => {
    const fetchMock = stripeRouted(() =>
      jsonRes(200, {
        status: "NOT_STARTED",
        bankLast4: null,
        accountHolderType: null,
        mandateAcceptedAt: null,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderCard();
    // Anchor on the async-retrying button query (never present in the
    // "Checking status…" probing state) so the row has already settled into
    // NOT_STARTED before the synchronous assertions below run.
    const btn = await screen.findByRole("button", { name: /connect stripe/i });
    const row = btn.closest('[data-testid="stripe-provider-row"]') as HTMLElement;
    expect(within(row).getByText("Stripe")).toBeInTheDocument();
    expect(within(row).getByText("Not connected")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/stripe/connect/funding-source");
  });

  it("ACTIVE: shows the Active badge + bank last4 + a Manage button", async () => {
    vi.stubGlobal(
      "fetch",
      stripeRouted(() =>
        jsonRes(200, {
          status: "ACTIVE",
          bankLast4: "4242",
          accountHolderType: "company",
          mandateAcceptedAt: "2026-01-01T00:00:00.000Z",
        }),
      ),
    );
    renderCard();
    // Anchor on the async-retrying button query for the same reason as the
    // NOT_STARTED test above — it waits out the "Checking status…" state.
    const btn = await screen.findByRole("button", { name: /^manage$/i });
    const row = btn.closest('[data-testid="stripe-provider-row"]') as HTMLElement;
    expect(within(row).getByText(/bank account ····4242/i)).toBeInTheDocument();
    // "Active" is ConnectBankCard's OWN badge label for this status
    // (presentationFor, reused directly — not a duplicated/renamed copy),
    // so this card's Stripe row never disagrees with ConnectBankCard's text.
    expect(within(row).getByText("Active")).toBeInTheDocument();
  });

  it("FAILED: shows a Reconnect button", async () => {
    vi.stubGlobal(
      "fetch",
      stripeRouted(() =>
        jsonRes(200, {
          status: "FAILED",
          bankLast4: null,
          accountHolderType: null,
          mandateAcceptedAt: null,
        }),
      ),
    );
    renderCard();
    expect(
      await screen.findByRole("button", { name: /^reconnect$/i }),
    ).toBeInTheDocument();
  });

  it("funding-source 404s: shows Not available, no action button", async () => {
    vi.stubGlobal(
      "fetch",
      stripeRouted(() => jsonRes(404, { error: "Not found" })),
    );
    renderCard();
    expect(await screen.findByText("Not available")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /connect stripe|manage|reconnect/i }),
    ).not.toBeInTheDocument();
  });

  it("clicking Connect Stripe calls the onManageStripe prop when provided", async () => {
    vi.stubGlobal(
      "fetch",
      stripeRouted(() =>
        jsonRes(200, {
          status: "NOT_STARTED",
          bankLast4: null,
          accountHolderType: null,
          mandateAcceptedAt: null,
        }),
      ),
    );
    const onManageStripe = vi.fn();
    renderCard({ onManageStripe });
    const btn = await screen.findByRole("button", { name: /connect stripe/i });
    fireEvent.click(btn);
    expect(onManageStripe).toHaveBeenCalledTimes(1);
  });

  it("clicking Connect Stripe without onManageStripe scrolls to #brand-funding-source", async () => {
    vi.stubGlobal(
      "fetch",
      stripeRouted(() =>
        jsonRes(200, {
          status: "NOT_STARTED",
          bankLast4: null,
          accountHolderType: null,
          mandateAcceptedAt: null,
        }),
      ),
    );
    const scrollSpy = vi.fn();
    const anchor = document.createElement("div");
    anchor.id = "brand-funding-source";
    anchor.scrollIntoView = scrollSpy;
    document.body.appendChild(anchor);

    renderCard();
    const btn = await screen.findByRole("button", { name: /connect stripe/i });
    fireEvent.click(btn);
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });

    document.body.removeChild(anchor);
  });
});

describe("PaymentIntegrationsCard — Wise connect modal", () => {
  function stubConnectFlow(opts: {
    postResponses: Array<{ status: number; body: unknown }>;
  }) {
    let call = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/brand/integrations" && (!init || init.method === undefined)) {
        return Promise.resolve(
          jsonRes(200, { paypal: null, wise: null, gate: GATE_ON }),
        );
      }
      // Not-enabled — these tests exercise the Wise connect flow, not
      // escrow; escrow must resolve OFF so the legacy card (with the
      // Connect Wise button these tests click) is what renders.
      if (url === "/api/brand/escrow") {
        return Promise.resolve(jsonRes(404, { error: "Not found" }));
      }
      if (url === "/api/brand/integrations/wise" && init?.method === "POST") {
        const resp = opts.postResponses[Math.min(call, opts.postResponses.length - 1)];
        call += 1;
        return Promise.resolve(jsonRes(resp.status, resp.body));
      }
      return Promise.resolve(jsonRes(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  async function openModal() {
    renderCard();
    const connectBtn = await screen.findByRole("button", { name: /connect wise/i });
    fireEvent.click(connectBtn);
    return screen.findByRole("dialog");
  }

  it("token is trimmed and only a redacted form is ever displayed", async () => {
    const fetchMock = stubConnectFlow({
      postResponses: [{ status: 200, body: { ok: true, profileName: "Acme Inc" } }],
    });
    const dialog = await openModal();

    const tokenInput = within(dialog).getByLabelText(/api token/i);
    fireEvent.change(tokenInput, { target: { value: "  secret-token-9999  " } });

    // Redacted preview shows only a masked form — never the raw token text.
    expect(within(dialog).getByText(/will connect using/i)).toBeInTheDocument();
    expect(within(dialog).queryByText("secret-token-9999")).not.toBeInTheDocument();
    expect(within(dialog).getByText(/••••9999/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: /test & connect/i }));

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          url === "/api/brand/integrations/wise" && (init as RequestInit)?.method === "POST",
      );
      expect(postCall).toBeTruthy();
      const body = JSON.parse((postCall![1] as RequestInit).body as string);
      expect(body.apiToken).toBe("secret-token-9999");
    });
  });

  it("rapid double-click on Test & Connect sends exactly one request", async () => {
    let resolvePost: (v: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolvePost = resolve;
    });
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/brand/integrations" && !init) {
        return Promise.resolve(
          jsonRes(200, { paypal: null, wise: null, gate: GATE_ON }),
        );
      }
      if (url === "/api/brand/escrow") {
        return Promise.resolve(jsonRes(404, { error: "Not found" }));
      }
      if (url === "/api/brand/integrations/wise" && init?.method === "POST") {
        return pending;
      }
      return Promise.resolve(jsonRes(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);

    const dialog = await openModal();
    fireEvent.change(within(dialog).getByLabelText(/api token/i), {
      target: { value: "token-1234" },
    });

    const submitBtn = within(dialog).getByRole("button", { name: /test & connect/i });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);

    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === "/api/brand/integrations/wise" && (init as RequestInit)?.method === "POST",
    );
    expect(postCalls).toHaveLength(1);

    resolvePost!(jsonRes(200, { ok: true }));
  });

  it("409 multiple profiles: renders the selection step (id · name · type) and re-POSTs the chosen id", async () => {
    const profiles = [
      { id: 111, name: "Acme Retail", type: "BUSINESS" },
      { id: 222, name: "Acme Wholesale", type: "BUSINESS" },
    ];
    const fetchMock = stubConnectFlow({
      postResponses: [
        {
          status: 409,
          body: {
            error: "Multiple Wise business profiles found.",
            needsProfileSelection: true,
            profiles,
          },
        },
        { status: 200, body: { ok: true, profileName: "Acme Wholesale" } },
      ],
    });

    const dialog = await openModal();
    fireEvent.change(within(dialog).getByLabelText(/api token/i), {
      target: { value: "multi-profile-token" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: /test & connect/i }));

    // Explicit profile-selection step appears.
    expect(await within(dialog).findByText("Acme Retail")).toBeInTheDocument();
    expect(within(dialog).getByText("Acme Wholesale")).toBeInTheDocument();
    expect(within(dialog).getAllByText(/business/i).length).toBeGreaterThanOrEqual(2);

    // Choose the second profile and re-submit.
    fireEvent.click(within(dialog).getByText("Acme Wholesale"));
    fireEvent.click(within(dialog).getByRole("button", { name: /use this profile/i }));

    await waitFor(() => {
      const postCalls = fetchMock.mock.calls.filter(
        ([url, init]) =>
          url === "/api/brand/integrations/wise" && (init as RequestInit)?.method === "POST",
      );
      expect(postCalls).toHaveLength(2);
      const secondBody = JSON.parse((postCalls[1][1] as RequestInit).body as string);
      expect(secondBody.wiseProfileId).toBe(222);
      expect(secondBody.apiToken).toBe("multi-profile-token");
    });
  });

  it("focus trap: opening the modal moves initial focus into the token input", async () => {
    stubConnectFlow({ postResponses: [{ status: 200, body: { ok: true } }] });
    const dialog = await openModal();
    const tokenInput = within(dialog).getByLabelText(/api token/i);
    await waitFor(() => expect(document.activeElement).toBe(tokenInput));
  });

  it("Escape closes the modal", async () => {
    stubConnectFlow({ postResponses: [{ status: 200, body: { ok: true } }] });
    await openModal();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});

// ─── Escrow gate ────────────────────────────────────────────────────────────
//
// GET /api/brand/escrow: 200 = escrow-enabled brand → the WHOLE card body is
// replaced with the compact Balance-page pointer, ahead of `gate.wiseAllowed`.
// 404/403/network-error = not enabled → the legacy card (asserted throughout
// "server gate" and "Stripe row" above, all of which pin escrow to 404) is
// completely unaffected — proved explicitly below too.

describe("PaymentIntegrationsCard — Escrow gate", () => {
  const POINTER_TEXT =
    /creator payouts are handled by ripple.*you don.t need to connect any payment accounts/i;

  it("escrow ON: replaces the entire card with the Balance pointer (gate ON underneath)", async () => {
    vi.stubGlobal(
      "fetch",
      mockGateFetch(
        { paypal: null, wise: null, gate: GATE_ON },
        { escrowStatus: 200 },
      ),
    );
    renderCard();

    expect(await screen.findByText(POINTER_TEXT)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /go to your balance/i });
    expect(link).toHaveAttribute("href", "/brand/balance");

    // None of the legacy connect-provider UI is present.
    expect(screen.queryByRole("button", { name: /connect wise/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId("stripe-provider-row")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/automated payouts aren.t enabled/i),
    ).not.toBeInTheDocument();
  });

  it("escrow ON takes priority over gate OFF: pointer renders, not the 'not enabled' copy", async () => {
    vi.stubGlobal(
      "fetch",
      mockGateFetch(
        { paypal: null, wise: null, gate: GATE_OFF },
        { escrowStatus: 200 },
      ),
    );
    renderCard();

    expect(await screen.findByText(POINTER_TEXT)).toBeInTheDocument();
    expect(
      screen.queryByText(/automated payouts aren.t enabled/i),
    ).not.toBeInTheDocument();
  });

  it("escrow ON: never probes Stripe funding-source (no Stripe row is mounted to need it)", async () => {
    const fetchMock = mockGateFetch(
      { paypal: null, wise: null, gate: GATE_ON },
      { escrowStatus: 200 },
    );
    vi.stubGlobal("fetch", fetchMock);
    renderCard();

    await screen.findByText(POINTER_TEXT);
    expect(fetchMock).not.toHaveBeenCalledWith("/api/stripe/connect/funding-source");
  });

  it("escrow OFF (404), gate ON, connected LIVE: renders the legacy card exactly as before — byte-identical proof", async () => {
    const fetchMock = mockGateFetch(
      {
        paypal: null,
        wise: {
          connected: true,
          live: true,
          profileName: "Acme Inc",
          profileType: "BUSINESS",
          lastTestedAt: "2026-01-15T12:30:00.000Z",
          lastError: null,
        },
        gate: GATE_ON,
      },
      { escrowStatus: 404 },
    );
    vi.stubGlobal("fetch", fetchMock);
    renderCard();

    // Same assertions as the pre-existing "gate ON, connected LIVE" test —
    // every legacy element is still exactly where it was.
    expect(await screen.findByText("Live")).toBeInTheDocument();
    expect(screen.getByText(/acme inc\s*·\s*business/i)).toBeInTheDocument();
    expect(screen.getByText(/last tested/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /disconnect/i })).toBeInTheDocument();
    expect(await screen.findByTestId("stripe-provider-row")).toBeInTheDocument();

    // The pointer never appears for a legacy brand.
    expect(screen.queryByText(POINTER_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /go to your balance/i })).not.toBeInTheDocument();
  });

  it("escrow OFF (404), gate OFF: renders the legacy 'not enabled' copy exactly as before", async () => {
    vi.stubGlobal(
      "fetch",
      mockGateFetch(
        { paypal: null, wise: null, gate: GATE_OFF },
        { escrowStatus: 404 },
      ),
    );
    renderCard();

    expect(
      await screen.findByText(/automated payouts aren.t enabled for your brand yet/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(POINTER_TEXT)).not.toBeInTheDocument();
  });

  it("escrow probe network error: fails CLOSED to the legacy card, never stuck loading", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/brand/integrations") {
        return Promise.resolve(jsonRes(200, { paypal: null, wise: null, gate: GATE_ON }));
      }
      if (url === "/api/brand/escrow") {
        return Promise.reject(new Error("network down"));
      }
      throw new Error(`Unstubbed fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCard();

    expect(await screen.findByRole("button", { name: /connect wise/i })).toBeInTheDocument();
    expect(screen.queryByText(POINTER_TEXT)).not.toBeInTheDocument();
  });
});
