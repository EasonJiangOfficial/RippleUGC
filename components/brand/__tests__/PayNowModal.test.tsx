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
import { render, screen } from "@testing-library/react";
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
    expect(screen.queryByText("Deleted campaign")).not.toBeInTheDocument();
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
    expect(screen.getByText("Deleted campaign")).toBeInTheDocument();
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
    expect(screen.getByText("Deleted campaign")).toBeInTheDocument();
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
