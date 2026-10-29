// @vitest-environment jsdom
/**
 * AddPaymentModal — records a manual (out-of-band) payment.
 *
 *  1. Loads the brand's creator roster (BrandMembership-backed endpoint)
 *     when opened and lists creators in the picker.
 *  2. Happy path: POSTs the full payload (creator, campaign, amount, method,
 *     note, date) to /api/brand/payments and triggers the parent refresh.
 *  3. Omits note/date from the payload when left empty.
 *  4. Client-side validation blocks a non-positive amount BEFORE any POST.
 *  5. Surfaces the API error message on a failed POST and keeps the modal
 *     open (no refresh).
 *  6. Defaults the campaign picker to the brand's program campaign
 *     (isProgramCampaign) even when a newer creator copy leads the list;
 *     falls back to the first entry when no program flag is present.
 *
 * The pickers are the app's standard dropdown (components/ui/SelectField,
 * owner 2026-10-29: "the ui need to match"), not native <select>s, so the
 * tests open the trigger and click the option instead of fireEvent.change.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from "@/__tests__/helpers/select-field";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import { AddPaymentModal } from "@/components/brand/AddPaymentModal";

vi.mock("@/components/ui/DateField", async () =>
  await import("@/__tests__/helpers/date-field-mock"),
);

// framer-motion passthrough (cached per tag so re-renders never remount the
// subtree and wipe controlled input state — see the custom-cycle test).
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
    motion: new Proxy(
      {},
      { get: (_target, key: string) => passthrough(String(key)) },
    ),
  };
});

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}

let fetchCalls: RecordedCall[];
let postResponse: { ok: boolean; status: number; body: unknown };

function stubFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    fetchCalls.push({
      url,
      method,
      body: init?.body ? JSON.parse(init.body as string) : null,
    });
    if (url.startsWith("/api/brand/creators")) {
      return {
        ok: true,
        json: async () => ({
          creators: [
            { id: "cr-1", name: "Alice", email: "alice@x.com" },
            { id: "cr-2", name: null, email: "bob@x.com" },
          ],
        }),
      } as unknown as Response;
    }
    if (url.startsWith("/api/brand/payments") && method === "POST") {
      return {
        ok: postResponse.ok,
        status: postResponse.status,
        json: async () => postResponse.body,
      } as unknown as Response;
    }
    return { ok: true, json: async () => ({}) } as unknown as Response;
  });
}

const CAMPAIGNS = [{ id: "camp-1", name: "UGC Program" }];

function renderModal(
  onCreated = vi.fn(),
  onClose = vi.fn(),
  campaigns: Array<{
    id: string;
    name: string;
    isProgramCampaign?: boolean;
  }> = CAMPAIGNS,
) {
  render(
    <ToastProvider>
      <ToastWrapper />
      <AddPaymentModal
        isOpen
        onClose={onClose}
        campaigns={campaigns}
        onCreated={onCreated}
      />
    </ToastProvider>,
  );
  return { onCreated, onClose };
}

/** Wait until the roster has loaded (the trigger leaves "Loading creators..."). */
async function findLoadedCreatorTrigger() {
  const trigger = await screen.findByLabelText("Creator");
  await waitFor(() => expect(selectedText(trigger)).toBe("Select creator..."));
  return trigger;
}

async function fillHappyPath() {
  await pickOption(await findLoadedCreatorTrigger(), "Alice");
  fireEvent.change(screen.getByLabelText("Amount in dollars"), {
    target: { value: "125.5" },
  });
  await pickOption(screen.getByLabelText("Payment method"), "Wise");
}

beforeEach(() => {
  fetchCalls = [];
  postResponse = { ok: true, status: 201, body: { payment: { id: "pay-1" } } };
  vi.stubGlobal("fetch", stubFetch());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("AddPaymentModal", () => {
  it("loads and lists the brand's creators (name, or email when unnamed)", async () => {
    renderModal();
    const names = openOptions(await findLoadedCreatorTrigger()).map((o) =>
      o.textContent?.trim(),
    );
    expect(names).toEqual(["Alice", "bob@x.com"]);
    closeOptions();
    expect(
      fetchCalls.filter((c) => c.url.startsWith("/api/brand/creators")),
    ).toHaveLength(1);
  });

  it("Escape closes an open picker menu but keeps the modal open", async () => {
    const { onClose } = renderModal();
    openOptions(await findLoadedCreatorTrigger());
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    // With no menu open, Escape still closes the modal.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("POSTs the full payload and refreshes the parent list on success", async () => {
    const { onCreated, onClose } = renderModal();
    await fillHappyPath();
    fireEvent.change(screen.getByLabelText("Payment date"), {
      target: { value: "2026-06-01" },
    });
    fireEvent.change(screen.getByLabelText("Payment note"), {
      target: { value: "June bonus" },
    });

    fireEvent.click(screen.getByRole("button", { name: /add payment/i }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onClose).toHaveBeenCalledTimes(1);
    const post = fetchCalls.find((c) => c.method === "POST");
    expect(post?.url).toBe("/api/brand/payments");
    expect(post?.body).toEqual({
      creatorId: "cr-1",
      campaignId: "camp-1",
      amount: 125.5,
      method: "WISE",
      note: "June bonus",
      date: "2026-06-01",
    });
  });

  it("omits note and date from the payload when left empty", async () => {
    const { onCreated } = renderModal();
    await fillHappyPath();

    fireEvent.click(screen.getByRole("button", { name: /add payment/i }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    const post = fetchCalls.find((c) => c.method === "POST");
    expect(post?.body).toEqual({
      creatorId: "cr-1",
      campaignId: "camp-1",
      amount: 125.5,
      method: "WISE",
    });
  });

  it("blocks a non-positive amount before any network call", async () => {
    renderModal();
    await pickOption(await findLoadedCreatorTrigger(), "Alice");
    fireEvent.change(screen.getByLabelText("Amount in dollars"), {
      target: { value: "0" },
    });

    fireEvent.click(screen.getByRole("button", { name: /add payment/i }));

    expect(
      await screen.findByText(/amount greater than zero/i),
    ).toBeTruthy();
    expect(fetchCalls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("defaults the campaign to the program campaign, not the newest copy", async () => {
    // Newest-first list: a creator copy leads, the program campaign follows.
    renderModal(vi.fn(), vi.fn(), [
      { id: "camp-copy", name: "UGC Program (Alice)", isProgramCampaign: false },
      { id: "camp-program", name: "UGC Program", isProgramCampaign: true },
    ]);

    const campaignTrigger = await screen.findByLabelText("UGC Deal");
    await waitFor(() =>
      expect(
        within(campaignTrigger).getByTestId("deal-option-camp-program"),
      ).toBeTruthy(),
    );

    // The selector stays fully usable: the copy can still be picked.
    await pickOption(campaignTrigger, /UGC Program \(Alice\)/);
    expect(within(campaignTrigger).getByTestId("deal-option-camp-copy")).toBeTruthy();
    expect(within(campaignTrigger).queryByTestId("deal-option-camp-program")).toBeNull();
  });

  it("falls back to the first campaign when none is flagged as the program", async () => {
    renderModal(vi.fn(), vi.fn(), [
      { id: "camp-a", name: "Campaign A" },
      { id: "camp-b", name: "Campaign B" },
    ]);

    const campaignTrigger = await screen.findByLabelText("UGC Deal");
    await waitFor(() =>
      expect(within(campaignTrigger).getByTestId("deal-option-camp-a")).toBeTruthy(),
    );
  });

  it("surfaces the API error and does not refresh on a failed POST", async () => {
    postResponse = {
      ok: false,
      status: 404,
      body: { error: "Creator not found." },
    };
    const { onCreated, onClose } = renderModal();
    await fillHappyPath();

    fireEvent.click(screen.getByRole("button", { name: /add payment/i }));

    expect(await screen.findByText("Creator not found.")).toBeTruthy();
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
