// @vitest-environment jsdom
/**
 * PayNowModal — detached-payment (deleted creator/campaign) null-safety.
 *
 * fix/delete-preserves-payments detaches a Payment from its creator/campaign
 * (FK SET NULL) instead of hard-deleting it, so `payment.creator` and
 * `payment.campaign` can be NULL on the brand Payments screen. The modal header
 * used to dereference `payment.creator.name` / `payment.campaign.name`
 * unconditionally, which throws for a detached row. The fallback chain must be:
 *   creator.name → creator.email → deletedCreatorName → deletedCreatorEmail →
 *   "Deleted creator", and campaign.name → "Deleted campaign".
 *
 * These render the header in the initial (loading) state — it is drawn
 * regardless of the payout-info fetch — so `fetch` is stubbed to a pending
 * promise to keep the modal in `loading` and never touch the network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import {
  PayNowModal,
  type PayNowPaymentRecord,
} from "@/components/brand/PayNowModal";

// framer-motion passthrough (no animation timers in jsdom).
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(tag, function Motion({ children, ...props }: Record<string, unknown>) {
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
      });
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, key: string) => passthrough(String(key)) }),
  };
});

// Keep the modal in its initial `loading` state: the payout-info fetch never
// resolves, so no setState fires after mount and the header is all we assert on.
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const BASE: Omit<
  PayNowPaymentRecord,
  "creator" | "campaign" | "deletedCreatorName" | "deletedCreatorEmail"
> = {
  id: "pay-1",
  creatorId: "cr-1",
  amount: 125.5,
  currency: "USD",
  method: "WISE",
  status: "PENDING",
};

function renderModal(payment: PayNowPaymentRecord) {
  render(
    <ToastProvider>
      <ToastWrapper />
      <PayNowModal payment={payment} onClose={vi.fn()} onPaid={vi.fn()} />
    </ToastProvider>,
  );
}

describe("PayNowModal — detached payment fallbacks", () => {
  it("live creator + campaign: shows the creator name and campaign name (no fallback)", () => {
    renderModal({
      ...BASE,
      creator: { id: "cr-1", name: "Alice Creator", email: "alice@x.test" },
      campaign: { id: "camp-1", name: "UGC Program" },
      deletedCreatorName: null,
      deletedCreatorEmail: null,
    });
    expect(screen.getByText("Alice Creator")).toBeInTheDocument();
    expect(screen.getByText("UGC Program")).toBeInTheDocument();
    expect(screen.queryByText("Deleted creator")).not.toBeInTheDocument();
    expect(screen.queryByText("Deleted UGC deal")).not.toBeInTheDocument();
  });

  it("detached payment with a snapshot: shows the deleted*Name, NOT the generic label", () => {
    renderModal({
      ...BASE,
      creator: null,
      campaign: null,
      deletedCreatorName: "Bygone Creator",
      deletedCreatorEmail: "bygone@x.test",
    });
    // Snapshot identity wins over the generic "Deleted creator" placeholder.
    expect(screen.getByText("Bygone Creator")).toBeInTheDocument();
    expect(screen.queryByText("Deleted creator")).not.toBeInTheDocument();
    // Campaign has no snapshot field → generic label.
    expect(screen.getByText("Deleted UGC deal")).toBeInTheDocument();
  });

  it("fully detached payment (no snapshot): renders the generic labels, does NOT crash", () => {
    renderModal({
      ...BASE,
      creator: null,
      campaign: null,
      deletedCreatorName: null,
      deletedCreatorEmail: null,
    });
    expect(screen.getByText("Deleted creator")).toBeInTheDocument();
    expect(screen.getByText("Deleted UGC deal")).toBeInTheDocument();
  });

  it("detached payment falls back to the snapshot EMAIL when no snapshot name", () => {
    renderModal({
      ...BASE,
      creator: null,
      campaign: null,
      deletedCreatorName: null,
      deletedCreatorEmail: "only-email@x.test",
    });
    expect(screen.getByText("only-email@x.test")).toBeInTheDocument();
    expect(screen.queryByText("Deleted creator")).not.toBeInTheDocument();
  });
});

/**
 * Codex G15 — the manual Wise lane can return 202 { ok:true, status:"SENT",
 * reconciling:true } when the transfer was CREATED but its funding outcome could not
 * be confirmed (network error/timeout after the create). That AMBIGUOUS outcome must
 * render a DISTINCT "confirming" state — never the plain green "Payout sent!" success,
 * which would falsely tell the operator the money is confirmed on its way. A normal 200
 * success (no reconciling flag) must be unchanged.
 */
describe("PayNowModal — G15 reconciling send outcome", () => {
  const LIVE: PayNowPaymentRecord = {
    ...BASE,
    creator: { id: "cr-1", name: "Alice Creator", email: "alice@x.test" },
    campaign: { id: "camp-1", name: "UGC Program" },
    deletedCreatorName: null,
    deletedCreatorEmail: null,
  };

  // Route the two load fetches to a ready WISE state, and the payout POST to a
  // per-test configurable response.
  function stubFetch(payout: { status: number; body: unknown }) {
    const jsonRes = (status: number, body: unknown): Response =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      }) as unknown as Response;

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/payout-info")) {
          return Promise.resolve(jsonRes(200, { method: "WISE", handle: "alice-wise" }));
        }
        if (url.includes("/api/brand/integrations")) {
          return Promise.resolve(jsonRes(200, { wise: { connected: true } }));
        }
        if (url.includes("/payout/wise")) {
          return Promise.resolve(jsonRes(payout.status, payout.body));
        }
        return Promise.resolve(jsonRes(200, {}));
      }),
    );
  }

  async function renderReadyAndSend(payout: { status: number; body: unknown }) {
    const onPaid = vi.fn();
    const onClose = vi.fn();
    stubFetch(payout);
    render(
      <ToastProvider>
        <ToastWrapper />
        <PayNowModal payment={LIVE} onClose={onClose} onPaid={onPaid} />
      </ToastProvider>,
    );
    // Wait for the "ready" state, then fire the send.
    const sendBtn = await screen.findByRole("button", { name: /via Wise/i });
    fireEvent.click(sendBtn);
    return { onPaid, onClose };
  }

  it("202 reconciling:true → shows the amber 'confirming' outcome, NOT the green 'Payout sent!' success", async () => {
    await renderReadyAndSend({
      status: 202,
      body: { ok: true, status: "SENT", reconciling: true },
    });

    expect(await screen.findByText("Sent to Wise, confirming")).toBeInTheDocument();
    // The confident-success copy must be absent — this is the whole point of G15.
    expect(screen.queryByText("Payout sent!")).not.toBeInTheDocument();
    // The informational (not success) toast fired.
    expect(
      await screen.findByText("Sent to Wise, confirming payout"),
    ).toBeInTheDocument();
  });

  it("200 ok with NO reconciling flag → unchanged confident 'Payout sent!' success", async () => {
    await renderReadyAndSend({
      status: 200,
      body: { ok: true, status: "SENT" },
    });

    // "Payout sent!" appears in BOTH the SuccessBody and the toast; assert the
    // ledger line that is UNIQUE to the success body to prove the success outcome
    // (not merely the toast) rendered.
    expect(
      await screen.findByText("Recorded on your payment ledger"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Sent to Wise, confirming")).not.toBeInTheDocument();
  });

  it("non-2xx payout error → send-error, never the reconciling or success outcome", async () => {
    await renderReadyAndSend({
      status: 500,
      body: { error: "Wise upstream exploded" },
    });

    expect(await screen.findByText("Wise upstream exploded")).toBeInTheDocument();
    expect(screen.queryByText("Sent to Wise, confirming")).not.toBeInTheDocument();
    expect(screen.queryByText("Payout sent!")).not.toBeInTheDocument();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// The missing-integration outcome must not offer a control that doesn't exist.
//
// A creator can be set up for PayPal while the brand has no PayPal connection.
// The modal used to answer that with a "Connect PayPal" button linking to
// `/brand/settings#integrations` — but the PayPal connect row and its modal were
// commented out of PaymentIntegrationsCard on 2026-07-22 (owner request: the
// provider isn't working). The button therefore led to a page with no PayPal
// control on it: a dead end at the end of a money flow. Wise keeps its CTA,
// because the Wise connect row is genuinely there.
//
// UPDATED (H4): the Wise CTA was a `<Link href="/brand/settings#integrations">`.
// `/brand/settings` is a server redirect to `/settings` and drops the fragment,
// and no `#integrations` anchor exists anywhere — a dead end.
//
// UPDATED AGAIN (H4 verify): re-pointing that Link at
// `/brand/payments#brand-funding-source` did not fix it either, because
// app/brand/payments/page.tsx is the ONLY place PayNowModal is mounted — the
// CTA navigated to the page it was already on and left this full-viewport
// overlay covering the destination. It is now a BUTTON that closes the modal
// and scrolls to `#brand-funding-source`, so the test drives the click and
// asserts both halves instead of reading an href string (an href assertion is
// exactly what let the same dead end survive a fix).
// ───────────────────────────────────────────────────────────────────────────
describe("PayNowModal — missing integration has no dead-end CTA", () => {
  const LIVE: PayNowPaymentRecord = {
    ...BASE,
    creator: { id: "cr-1", name: "Alice Creator", email: "alice@x.test" },
    campaign: { id: "camp-1", name: "UGC Program" },
    deletedCreatorName: null,
    deletedCreatorEmail: null,
  };

  /** Loads the modal with `method` chosen by the creator and NOTHING connected. */
  function stubDisconnected(method: "PAYPAL" | "WISE") {
    const jsonRes = (status: number, body: unknown): Response =>
      ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/payout-info")) {
          return Promise.resolve(jsonRes(200, { method, paypalEmail: "alice@x.test" }));
        }
        if (url.includes("/api/brand/integrations")) {
          // Neither provider connected → the modal's `missing-integration` state.
          return Promise.resolve(jsonRes(200, {}));
        }
        return Promise.resolve(jsonRes(200, {}));
      }),
    );
  }

  function renderModal(onClose: () => void = vi.fn()) {
    render(
      <ToastProvider>
        <ToastWrapper />
        <PayNowModal payment={LIVE} onClose={onClose} onPaid={vi.fn()} />
      </ToastProvider>,
    );
  }

  it("PAYPAL: states the truth and offers NO link to a page with no PayPal control", async () => {
    stubDisconnected("PAYPAL");
    renderModal();

    expect(await screen.findByText("PayPal payouts aren't available")).toBeInTheDocument();
    // The dead-end CTA is gone.
    expect(screen.queryByRole("button", { name: /Connect PayPal/i })).not.toBeInTheDocument();
    expect(
      document.querySelector('a[href="/brand/payments#brand-funding-source"]'),
    ).toBeNull();
    expect(
      document.querySelector('a[href="/brand/settings#integrations"]'),
    ).toBeNull();
    // And it names the resolution that actually exists.
    expect(screen.getByText(/switch their payout method to Wise/i)).toBeInTheDocument();
  });

  it("WISE: its Connect CTA CLOSES the modal and scrolls to the funding card it covers", async () => {
    stubDisconnected("WISE");
    const onClose = vi.fn();
    // The real anchor, as app/brand/payments/page.tsx renders it around
    // BrandFundingSection. jsdom has no scrollIntoView, so it is stubbed here.
    const anchor = document.createElement("div");
    anchor.id = "brand-funding-source";
    const scrollIntoView = vi.fn();
    (anchor as unknown as { scrollIntoView: () => void }).scrollIntoView =
      scrollIntoView;
    document.body.appendChild(anchor);

    renderModal(onClose);

    expect(await screen.findByText("Wise not connected")).toBeInTheDocument();
    const cta = screen.getByRole("button", { name: /Connect Wise/i });
    // ⛔ NOT A LINK. A link here navigates to the page the modal is mounted on.
    expect(cta.closest("a")).toBeNull();

    fireEvent.click(cta);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    anchor.remove();
  });
});

describe("PayNowModal — Remind creator is a real send", () => {
  const PENDING: PayNowPaymentRecord = {
    ...BASE,
    status: "PENDING",
    creator: { id: "cr-1", name: "Alice Creator", email: "alice@x.test" },
    campaign: { id: "camp-1", name: "UGC Program" },
    deletedCreatorName: null,
    deletedCreatorEmail: null,
  };

  function stubNoPayoutInfo(remind?: { status: number; body: unknown }) {
    const jsonRes = (status: number, body: unknown): Response =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      }) as unknown as Response;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/payout-info")) {
        return Promise.resolve(jsonRes(404, { error: "not found" }));
      }
      if (url.includes("/remind")) {
        return Promise.resolve(
          jsonRes(remind?.status ?? 200, remind?.body ?? { ok: true, deduped: false }),
        );
      }
      return Promise.resolve(jsonRes(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("POSTs /remind and toasts Reminder sent", async () => {
    const fetchMock = stubNoPayoutInfo();
    render(
      <ToastProvider>
        <ToastWrapper />
        <PayNowModal payment={PENDING} onClose={vi.fn()} onPaid={vi.fn()} />
      </ToastProvider>,
    );
    const btn = await screen.findByRole("button", { name: /Remind creator/i });
    fireEvent.click(btn);
    expect(await screen.findByText("Reminder sent")).toBeInTheDocument();
    const remindCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes("/api/brand/payments/pay-1/remind"),
    );
    expect(remindCall).toBeTruthy();
    expect(remindCall![1]).toEqual(
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "PAYMENT" }),
      }),
    );
  });

  it("double-click while in flight sends ONE request", async () => {
    let resolveRemind: ((value: Response) => void) | undefined;
    const jsonRes = (status: number, body: unknown): Response =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      }) as unknown as Response;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/payout-info")) {
        return Promise.resolve(jsonRes(404, { error: "not found" }));
      }
      if (url.includes("/remind")) {
        return new Promise<Response>((resolve) => {
          resolveRemind = resolve;
        });
      }
      return Promise.resolve(jsonRes(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <ToastProvider>
        <ToastWrapper />
        <PayNowModal payment={PENDING} onClose={vi.fn()} onPaid={vi.fn()} />
      </ToastProvider>,
    );
    const btn = await screen.findByRole("button", { name: /Remind creator/i });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/remind"))).toHaveLength(1);
    resolveRemind!(jsonRes(200, { ok: true, deduped: false }));
    expect(await screen.findByText("Reminder sent")).toBeInTheDocument();
  });

  it("already paid — no fetch, error toast", async () => {
    const fetchMock = stubNoPayoutInfo();
    render(
      <ToastProvider>
        <ToastWrapper />
        <PayNowModal
          payment={{ ...PENDING, status: "SENT" }}
          onClose={vi.fn()}
          onPaid={vi.fn()}
        />
      </ToastProvider>,
    );
    const btn = await screen.findByRole("button", { name: /Remind creator/i });
    fireEvent.click(btn);
    expect(await screen.findByText("This payment is already paid.")).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes("/remind")),
    ).toBe(false);
  });

  it("no creator — no fetch, error toast", async () => {
    const fetchMock = stubNoPayoutInfo();
    render(
      <ToastProvider>
        <ToastWrapper />
        <PayNowModal
          payment={{
            ...PENDING,
            creatorId: "",
            creator: null,
            deletedCreatorName: "Gone",
            deletedCreatorEmail: null,
          }}
          onClose={vi.fn()}
          onPaid={vi.fn()}
        />
      </ToastProvider>,
    );
    const btn = await screen.findByRole("button", { name: /Remind creator/i });
    fireEvent.click(btn);
    expect(
      await screen.findByText("This payment has no creator to remind."),
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes("/remind")),
    ).toBe(false);
  });
});
