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

function renderCard() {
  return render(
    <ToastProvider>
      <ToastWrapper />
      <PaymentIntegrationsCard />
    </ToastProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PaymentIntegrationsCard — server gate", () => {
  it("gate OFF: explanatory copy, no 'Coming soon' string, and no network calls beyond the initial GET", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(jsonRes(200, { paypal: null, wise: null, gate: GATE_OFF })),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderCard();

    expect(
      await screen.findByText(/automated payouts aren.t enabled for your brand yet/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /connect wise/i })).not.toBeInTheDocument();

    // Only the single status GET fired — no further integration network calls.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/brand/integrations");
  });

  it("gate ON, never connected: shows 'Connect Wise'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(jsonRes(200, { paypal: null, wise: null, gate: GATE_ON })),
      ),
    );
    renderCard();
    expect(await screen.findByRole("button", { name: /connect wise/i })).toBeInTheDocument();
  });

  it("gate ON, disconnected-but-retained (row exists, no lastError): shows 'Reconnect', not an error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          jsonRes(200, {
            paypal: null,
            wise: {
              connected: false,
              live: false,
              lastTestedAt: "2026-01-01T00:00:00.000Z",
              lastError: null,
            },
            gate: GATE_ON,
          }),
        ),
      ),
    );
    renderCard();
    expect(await screen.findByRole("button", { name: /reconnect/i })).toBeInTheDocument();
    expect(screen.queryByText(/error/i)).not.toBeInTheDocument();
  });

  it("gate ON, error state: surfaces lastError and offers Reconnect", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          jsonRes(200, {
            paypal: null,
            wise: {
              connected: false,
              live: false,
              lastTestedAt: "2026-01-01T00:00:00.000Z",
              lastError: "Unable to reach Wise",
            },
            gate: GATE_ON,
          }),
        ),
      ),
    );
    renderCard();
    expect(await screen.findByText("Unable to reach Wise")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /reconnect/i })).toBeInTheDocument();
  });

  it("gate ON, connected LIVE: badge, profile name + type, lastTestedAt", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          jsonRes(200, {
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
        ),
      ),
    );
    renderCard();
    expect(await screen.findByText("Live")).toBeInTheDocument();
    expect(screen.getByText(/acme inc/i)).toBeInTheDocument();
    expect(screen.getByText(/business/i)).toBeInTheDocument();
    expect(screen.getByText(/last tested/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /disconnect/i })).toBeInTheDocument();
  });

  it("gate ON: PayPal connect UI is hidden (provider not working — owner request 2026-07-22), Wise is unaffected", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          jsonRes(200, {
            paypal: null,
            wise: null,
            gate: GATE_ON,
          }),
        ),
      ),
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
      vi.fn(() =>
        Promise.resolve(
          jsonRes(200, {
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
        ),
      ),
    );
    renderCard();
    expect(await screen.findByText("Sandbox")).toBeInTheDocument();
    expect(screen.queryByText("Live")).not.toBeInTheDocument();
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
