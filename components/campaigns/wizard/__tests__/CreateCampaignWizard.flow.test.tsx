// @vitest-environment jsdom
/**
 * End-to-end driver behaviour for the standard create-your-own campaign wizard
 * (app/campaigns/new/page.tsx).
 *
 * Verifies the step machine as a whole: name & color at Step 1 (spec change
 * 2026-10-21: the "Normal or boosted" Step 1 went with boosted posting, and
 * Finish never calls /boost), the PERSISTENCE BOUNDARY (steps 1-4 write
 * nothing; the row is created once, on leaving the pay step for the connect
 * step), per-step PATCH afterwards, BACK-navigation preserving already-saved
 * state, and the finish action navigating to the new campaign. The heavy
 * leaves (StepPay's shared pay editor and StepAccounts' OAuth flow) are
 * stubbed to isolate the driver; StepBasics, StepHashtags and StepDailyLimit
 * run for real so their save wiring is exercised.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
// Strip animation so AnimatePresence step transitions mount synchronously.
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            variants,
            layout,
            ...rest
          } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const pushSpy = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushSpy, replace: vi.fn() }),
}));

// Stub the two heavy onboarding leaves the driver reuses — light Continue/Back
// buttons that only exercise the driver's navigation callbacks.
// The pay stub mirrors the REAL StepPay's contract exactly where it matters:
// Continue always calls onSave first and only advances when it returns null.
// That is the door the row is created behind, so a stub that called onNext
// directly would walk straight past the persistence boundary under test.
vi.mock("@/components/onboarding/StepPay", () => ({
  StepPay: ({
    onSave,
    onNext,
    onBack,
  }: {
    onSave: (d: Record<string, unknown>) => Promise<string | null>;
    onNext: () => void;
    onBack: () => void;
  }) => {
    const React = require("react");
    const [err, setErr] = React.useState(null);
    return React.createElement("div", null, [
      React.createElement(
        "button",
        {
          key: "n",
          onClick: async () => {
            const msg = await onSave({});
            if (msg) {
              setErr(msg);
              return;
            }
            onNext();
          },
        },
        "pay-continue",
      ),
      React.createElement("button", { key: "b", onClick: onBack }, "pay-back"),
      err ? React.createElement("p", { key: "e", role: "alert" }, err) : null,
    ]);
  },
}));
vi.mock("@/components/onboarding/StepAccounts", () => ({
  StepAccounts: ({ onNext, onBack }: { onNext: () => void; onBack: () => void }) => {
    const React = require("react");
    return React.createElement("div", null, [
      React.createElement(
        "button",
        { key: "n", onClick: onNext },
        "accounts-continue",
      ),
      React.createElement(
        "button",
        { key: "b", onClick: onBack },
        "accounts-back",
      ),
    ]);
  },
}));

import CreateCampaignWizardPage from "@/app/campaigns/new/page";

let store: Record<string, unknown>;
let calls: { url: string; method: string; body?: unknown }[];
let partnerCallAttested: boolean;

function baseCampaign(): Record<string, unknown> {
  return {
    id: "new1",
    name: "Study",
    color: "#2563eb",
    brandId: null,
    userId: "u1",
    defaultHashtags: null,
    dailyVideos: 1,
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmMinViews: null,
  };
}

/**
 * @param creditsPlan When set, `/api/credits/balance` reports this plan
 *   (metered PRO/MAX or unmetered otherwise) so FulfilmentChoice can resolve
 *   real eligibility instead of the default "plan unknown" state, and
 *   `POST /api/campaigns/new1/boost` succeeds — the pair a BOOSTED-path test
 *   needs. Omit for tests that only ever choose Normal.
 * @param boostImpl Override the boost-route response (e.g. a never-resolving
 *   promise to pin the mid-flight "finishing" state).
 */
function installFetch(
  creditsPlan?: "PRO" | "MAX" | "LITE",
  boostImpl?: () => Promise<Response>,
  createImpl?: () => Promise<Response>,
) {
  store = baseCampaign();
  calls = [];
  partnerCallAttested = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url === "/api/campaigns/limit") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ used: 0, limit: null }),
        } as Response;
      }
      if (url === "/api/campaigns" && method === "POST") {
        if (createImpl) return createImpl();
        store = { ...store, ...body };
        return { ok: true, status: 201, json: async () => ({ ...store }) } as Response;
      }
      if (url === "/api/campaigns/new1" && method === "GET") {
        return { ok: true, status: 200, json: async () => ({ ...store }) } as Response;
      }
      if (url === "/api/campaigns/new1" && method === "PATCH") {
        store = { ...store, ...body };
        return { ok: true, status: 200, json: async () => ({ ...store }) } as Response;
      }
      if (url === "/api/credits/balance" && creditsPlan) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            metered: creditsPlan !== "LITE",
            plan: creditsPlan,
            balanceCredits: 200,
            monthlyAllotmentCredits: 90,
            postCostCredits: 0,
            editCostCredits: 4,
            accountStatus: "ACTIVE",
            currentCycleKey: null,
            lowBalance: false,
          }),
        } as Response;
      }
      if (url === "/api/campaigns/new1/boost" && method === "GET") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            available: true,
            eligible: true,
            boosted: false,
            chargeCredits: 0, recurringCredits: 0,
            // ⛳ 2026-08-31: an outstanding call is REPORTED, never blocking.
            blockedReason: null,
            partnerCallRequired: !partnerCallAttested,
            partnerCallBookingUrl: "https://calendly.com/swello-ai/onboarding",
          }),
        } as Response;
      }
      if (url === "/api/creator/partner-call" && method === "POST") {
        partnerCallAttested = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({ required: true, satisfied: true }),
        } as Response;
      }
      if (url === "/api/campaigns/new1/boost" && method === "POST") {
        if (boostImpl) return boostImpl();
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, campaignId: "new1", chargeCredits: 50 }),
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch,
  );
}


describe("CreateCampaignWizard · driver flow", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    pushSpy.mockReset();
    window.localStorage.clear();
    installFetch();
  });

  it("starts on Step 1 (name & color) with no Back and no Normal-or-boosted choice, and blocks advancing without a name", async () => {
    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /create your UGC deal/i });
    expect(screen.getByText(/1\/6/)).toBeInTheDocument();
    // Nothing to go back to on step 1.
    expect(screen.queryByRole("button", { name: /^back$/i })).not.toBeInTheDocument();
    // The boosted choice is gone: no type picker, no radio, no boosted copy.
    expect(screen.queryByRole("heading", { name: /choose your UGC Deal type/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/boost/i);
    // No campaign was created, so no configuration step is rendered.
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    // Continue disabled until a name is entered — and there is no "Create"
    // button here any more: this step writes nothing.
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: /create UGC deal/i }),
    ).not.toBeInTheDocument();
  });

  it("buffers steps 1-4 with ZERO writes, creates the row ONCE at the connect boundary, preserves saved state across BACK-nav, and finishes to the campaign page", async () => {
    render(<CreateCampaignWizardPage />);
    const user = userEvent.setup();

    // ── Step 1: name & color — buffered, NOT created ───────────────────
    await screen.findByRole("heading", { name: /create your UGC deal/i });
    expect(screen.getByText(/1\/6/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/UGC Deal name/i), "Study");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // ── Step 2: hashtags → buffered ───────────────────────────────────
    await screen.findByRole("heading", { name: /default hashtags & @mentions/i });
    expect(screen.getByText(/2\/6/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/hashtags/i), "#a #b");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // ── Step 3: daily limit → change to 3, buffered ───────────────────
    await screen.findByRole("heading", { name: /daily video limit/i });
    const inc = screen.getByRole("button", { name: /increase daily videos/i });
    await user.click(inc);
    await user.click(inc);
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // ⛳ THE WHOLE POINT: four screens of answers, and not one write. An
    // abandoned wizard at this point leaves nothing behind to list or count.
    await screen.findByText("pay-continue");
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);

    // ── Step 4: pay (stub) → BACK to daily limit ──────────────────────
    await user.click(screen.getByText("pay-back"));

    // Back on the daily-limit step: the previously-buffered value (3) is
    // restored from the in-memory draft, NOT reset to the default of 1.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();

    // Keep walking Back all the way to Step 1 — every answer must survive
    // (state is lifted to the page, not lost).
    await user.click(screen.getByRole("button", { name: /^back$/i })); // → step 2 hashtags
    await screen.findByRole("heading", { name: /default hashtags/i });
    // The buffered hashtags survived too.
    expect(screen.getByLabelText(/hashtags/i)).toHaveValue("#a #b");
    await user.click(screen.getByRole("button", { name: /^back$/i })); // → step 1 name
    await screen.findByRole("heading", { name: /create your UGC deal/i });
    expect(screen.getByLabelText(/UGC Deal name/i)).toHaveValue("Study");
    // Step 1 is the first step: there is no further Back.
    expect(screen.queryByRole("button", { name: /^back$/i })).not.toBeInTheDocument();

    // Forward again through the whole wizard — still no writes until pay.
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByText("pay-continue");
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);

    // ── The persistence boundary: pay's Continue creates the row ──────
    await user.click(screen.getByText("pay-continue"));
    await screen.findByText("accounts-continue");
    await user.click(screen.getByText("accounts-continue"));

    // ── Step 6: review reflects the saved config, finish navigates ────
    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText(/6\/6/)).toBeInTheDocument();
    expect(screen.getByText("#a")).toBeInTheDocument();
    expect(screen.getByText("#b")).toBeInTheDocument();
    expect(screen.getByText("3 videos / day")).toBeInTheDocument();
    expect(screen.getByText("No pay set yet")).toBeInTheDocument();
    // No fulfilment row, no boosted price, no credit quote at Review.
    expect(screen.queryByTestId("fulfilment-choice")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/boost|credit/i);

    await user.click(screen.getByRole("button", { name: /^go to UGC deal$/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1");
    // Finishing never calls the boost route (or anything partner-call shaped).
    expect(calls.some((c) => /\/boost|partner-call/.test(c.url))).toBe(false);

    // EXACTLY ONE create, carrying everything the buffered steps collected
    // that POST's schema accepts — never brandId/userId, and never a second
    // row despite two forward passes through the name step.
    const posts = calls.filter(
      (c) => c.url === "/api/campaigns" && c.method === "POST",
    );
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({
      name: "Study",
      color: "#2563eb",
      defaultHashtags: "#a #b",
    });

    // The config POST's schema does not take (dailyVideos) followed in one
    // PATCH — exactly once, no duplicate write from the second forward pass.
    const dailyPatches = calls.filter(
      (c) =>
        c.url === "/api/campaigns/new1" &&
        c.method === "PATCH" &&
        c.body &&
        Object.prototype.hasOwnProperty.call(c.body, "dailyVideos"),
    );
    expect(dailyPatches).toHaveLength(1);
    expect((dailyPatches[0].body as { dailyVideos: number }).dailyVideos).toBe(3);
  });

  it("a duplicate-name refusal returns to its retained name field without crossing the persistence boundary", async () => {
    installFetch(undefined, undefined, async () =>
      ({
        ok: false,
        status: 409,
        json: async () => ({ error: "A UGC deal with that name already exists" }),
      }) as Response,
    );
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);

    await screen.findByRole("heading", { name: /create your UGC deal/i });
    await user.type(screen.getByLabelText(/UGC Deal name/i), "Study");
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByText("pay-continue");

    await user.click(screen.getByText("pay-continue"));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/already exists/i),
    );
    // The error belongs beside its editable field. No row exists, so Connect
    // remains unreachable; returning to Name must not create or patch anything.
    expect(screen.getByRole("heading", { name: /create your UGC deal/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/UGC Deal name/i)).toHaveValue("Study");
    expect(screen.queryByText("pay-continue")).not.toBeInTheDocument();
    expect(screen.queryByText("accounts-continue")).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
    const draft = JSON.parse(localStorage.getItem("ripple-create-campaign-progress-v2")!);
    expect(draft).toMatchObject({ campaignId: null, step: 1, basicsDraft: { name: "Study" } });
    await user.clear(screen.getByLabelText(/UGC Deal name/i));
    await user.type(screen.getByLabelText(/UGC Deal name/i), "Study revised");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(1);
  });

  it("ABANDONING a half-filled wizard writes nothing — no row to discard, no confirm dialog", async () => {
    render(<CreateCampaignWizardPage />);
    const user = userEvent.setup();

    // Fill the name and the hashtags — the exact "middle of creation" state the
    // owner reported showing up as if it were a finished UGC deal.
    await screen.findByRole("heading", { name: /create your UGC deal/i });
    await user.type(screen.getByLabelText(/UGC Deal name/i), "Half Made");
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.type(screen.getByLabelText(/hashtags/i), "#x");
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });

    await user.click(screen.getByRole("button", { name: /back to UGC deals/i }));

    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
    // Nothing exists, so there is nothing to keep or discard.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  });
});
