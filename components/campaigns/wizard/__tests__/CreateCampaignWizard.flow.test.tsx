// @vitest-environment jsdom
/**
 * End-to-end driver behaviour for the standard create-your-own campaign wizard
 * (app/campaigns/new/page.tsx).
 *
 * Verifies the step machine as a whole: fulfilment choice at Step 1, create at
 * Step 2, per-step PATCH, BACK-navigation preserving already-saved state (INCL.
 * the fulfilment choice itself), the Step 1 charge boundary (Back frozen while
 * the finish/boost request is in flight), and the finish action navigating to
 * the new campaign. The heavy leaves (StepPay's shared pay editor and
 * StepAccounts' OAuth flow) are stubbed to isolate the driver; StepFulfilment,
 * StepBasics, StepHashtags and StepDailyLimit run for real so their save
 * wiring is exercised.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BOOSTED_CAMPAIGN_CREDITS_PER_MONTH } from "@/lib/plan/boosted-campaigns";
import { PREMIUM_POST_CREDITS } from "@/lib/plan/max-benefits";
import { PLAN_RAILS_SUMMARY } from "@/lib/plan-features";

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
vi.mock("@/components/onboarding/StepPay", () => ({
  StepPay: ({ onNext, onBack }: { onNext: () => void; onBack: () => void }) => {
    const React = require("react");
    return React.createElement("div", null, [
      React.createElement(
        "button",
        { key: "n", onClick: onNext },
        "pay-continue",
      ),
      React.createElement("button", { key: "b", onClick: onBack }, "pay-back"),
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
        store = { ...store, name: body.name, color: body.color };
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
            blockedReason: partnerCallAttested ? null : "PARTNER_CALL_REQUIRED",
            partnerCallRequired: !partnerCallAttested,
            partnerCallBookingUrl: "https://calendar.app.google/qxYquvptmbEYugkJA",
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

/** Step 1: pick a fulfilment value and Continue. */
async function chooseFulfilment(
  user: ReturnType<typeof userEvent.setup>,
  which: "normal" | "boosted" = "normal",
) {
  await screen.findByRole("heading", { name: /choose your campaign type/i });
  const radioName =
    which === "normal" ? /normal: auto-posting/i : /boosted: auto-posting and auto-warmup/i;
  if (which === "boosted") {
    // Boosted is disabled until the plan resolves — wait for the price block.
    await screen.findByTestId("boosted-price");
  }
  await user.click(screen.getByRole("radio", { name: radioName }));
  await user.click(screen.getByRole("button", { name: /continue/i }));
}

describe("CreateCampaignWizard · driver flow", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    pushSpy.mockReset();
    window.localStorage.clear();
    installFetch();
  });

  it("starts on Step 1 (fulfilment choice) with no Back, then Step 2 (create) blocks advancing without a created campaign", async () => {
    render(<CreateCampaignWizardPage />);
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: /choose your campaign type/i });
    // Nothing to go back to on step 1.
    expect(screen.queryByRole("button", { name: /^back$/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();

    await chooseFulfilment(user, "normal");

    await screen.findByRole("heading", { name: /create your campaign/i });
    // No campaign was created, so no configuration step is rendered.
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    // Create button disabled until a name is entered.
    expect(
      screen.getByRole("button", { name: /create campaign/i }),
    ).toBeDisabled();
  });

  it("creates, PATCHes per step, preserves saved state (incl. the fulfilment choice) across BACK-nav, and finishes to the campaign page", async () => {
    render(<CreateCampaignWizardPage />);
    const user = userEvent.setup();

    // ── Step 1: fulfilment ─────────────────────────────────────────────
    await screen.findByRole("heading", { name: /choose your campaign type/i });
    expect(screen.getByText(/1\/7/)).toBeInTheDocument();
    await chooseFulfilment(user, "normal");

    // ── Step 2: create ────────────────────────────────────────────────
    await screen.findByRole("heading", { name: /create your campaign/i });
    expect(screen.getByText(/2\/7/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/campaign name/i), "Study");
    await user.click(screen.getByRole("button", { name: /create campaign/i }));

    // ── Step 3: hashtags → PATCH ──────────────────────────────────────
    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(screen.getByText(/3\/7/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/hashtags/i), "#a #b");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // ── Step 4: daily limit → change to 3, PATCH ──────────────────────
    await screen.findByRole("heading", { name: /daily video limit/i });
    const inc = screen.getByRole("button", { name: /increase daily videos/i });
    await user.click(inc);
    await user.click(inc);
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // ── Step 5: pay (stub) → BACK to daily limit ──────────────────────
    await screen.findByText("pay-continue");
    await user.click(screen.getByText("pay-back"));

    // Back on the daily-limit step: the previously-saved value (3) is
    // restored from campaign state, NOT reset to the default of 1.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();

    // Keep walking Back all the way to Step 1 — the fulfilment choice made
    // there must still be selected (state is lifted to the page, not lost).
    await user.click(screen.getByRole("button", { name: /^back$/i })); // → step 3 hashtags
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /^back$/i })); // → step 2 create
    await screen.findByRole("heading", { name: /create your campaign/i });
    // The typed name survived the round trip (campaign is the source of truth
    // once created).
    expect(screen.getByLabelText(/campaign name/i)).toHaveValue("Study");
    await user.click(screen.getByRole("button", { name: /^back$/i })); // → step 1 fulfilment
    await screen.findByRole("heading", { name: /choose your campaign type/i });
    expect(screen.getByRole("radio", { name: /normal: auto-posting/i })).toBeChecked();

    // Forward again through the whole wizard (unchanged values → no extra
    // PATCH), re-clicking Continue past the campaign name (unchanged, so
    // Continue does not re-POST) through to review.
    await user.click(screen.getByRole("button", { name: /continue/i })); // fulfilment → create
    await screen.findByRole("heading", { name: /create your campaign/i });
    // Campaign already exists here (revisit) — the button reads "Continue",
    // not "Create campaign", and unchanged name/color PATCHes nothing.
    expect(
      screen.queryByRole("button", { name: /^create campaign$/i }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByText("pay-continue");
    await user.click(screen.getByText("pay-continue"));
    await screen.findByText("accounts-continue");
    await user.click(screen.getByText("accounts-continue"));

    // ── Step 7: review reflects saved config, finish navigates ────────
    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText(/7\/7/)).toBeInTheDocument();
    expect(screen.getByText("#a")).toBeInTheDocument();
    expect(screen.getByText("#b")).toBeInTheDocument();
    expect(screen.getByText("3 videos / day")).toBeInTheDocument();
    expect(screen.getByText("No pay set yet")).toBeInTheDocument();
    // No fulfilment picker at Review anymore — the choice already happened.
    expect(screen.queryByTestId("fulfilment-choice")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /go to campaign/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1");

    // Exactly one create POST, carrying the legacy { name, color } shape only
    // — the earlier "unchanged name" revisit through Step 2 did NOT re-POST.
    const posts = calls.filter(
      (c) => c.url === "/api/campaigns" && c.method === "POST",
    );
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({ name: "Study", color: "#2563eb" });

    // dailyVideos was PATCHed exactly once (the unchanged forward pass added no
    // duplicate write).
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

  it("Cancel before anything is created leaves straight to /campaigns (no confirm, no writes)", async () => {
    render(<CreateCampaignWizardPage />);
    const user = userEvent.setup();
    await chooseFulfilment(user, "normal");
    await screen.findByRole("heading", { name: /create your campaign/i });
    await userEvent.click(screen.getByRole("button", { name: /back to campaigns/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
    // No draft row exists yet, so there is nothing to keep/discard and no POST.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });
});

/** Walk the minimal path from Step 1 to the Review step, choosing `which`. */
async function walkToReview(
  user: ReturnType<typeof userEvent.setup>,
  which: "normal" | "boosted" = "normal",
) {
  await chooseFulfilment(user, which);
  await screen.findByRole("heading", { name: /create your campaign/i });
  await user.type(screen.getByLabelText(/campaign name/i), "Study");
  await user.click(screen.getByRole("button", { name: /create campaign/i }));
  await screen.findByRole("heading", { name: /default hashtags/i });
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await screen.findByRole("heading", { name: /daily video limit/i });
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await screen.findByText("pay-continue");
  await user.click(screen.getByText("pay-continue"));
  if (which === "boosted") {
    await screen.findByTestId("create-step-partner-call");
    expect(screen.queryByText("accounts-continue")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("create-step-partner-call-attest"));
    await screen.findByTestId("create-step-partner-call-attested");
    await user.click(screen.getByRole("button", { name: /^continue$/i }));
  } else {
    await screen.findByText("accounts-continue");
    await user.click(screen.getByText("accounts-continue"));
  }
  await screen.findByRole("heading", { name: /review & finish/i });
}

describe("CreateCampaignWizard · normal vs boosted choice (owner, 2026-08-14)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    pushSpy.mockReset();
    window.localStorage.clear();
  });

  it("fulfilment choice renders as Step 1: Continue disabled until chosen, and explains the two rails in the owner's exact words", async () => {
    installFetch("PRO");
    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /choose your campaign type/i });

    // Neither radio pre-selected — a silent default would pick one for a
    // creator who never chose, and Normal vs Boosted is a real money decision.
    expect(screen.getByRole("radio", { name: /normal: auto-posting/i })).not.toBeChecked();
    await waitFor(() =>
      expect(
        screen.getByRole("radio", { name: /boosted: auto-posting and auto-warmup/i }),
      ).not.toBeChecked(),
    );
    // Finish (here, Continue past step 1) stays blocked until a choice is
    // made — the SAME gate the old Review-step Finish button used to enforce,
    // now enforced at the front of the wizard instead of at the end.
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();

    // The posting-vs-warmup explanation is the SAME sentence every other
    // pricing surface renders — imported, never retyped.
    expect(screen.getByText(PLAN_RAILS_SUMMARY)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    expect(screen.getByRole("button", { name: /continue/i })).toBeEnabled();
  });

  it("the boosted price shown is read from the rate constants, not a hardcoded literal", async () => {
    installFetch("PRO");
    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /choose your campaign type/i });

    const price = await screen.findByTestId("boosted-price");
    // Assert against the CONSTANTS (lib/credits/rates.ts via
    // lib/plan/boosted-campaigns.ts + lib/plan/max-benefits.ts) — if the rate
    // table ever changes, this test must change with it, not silently pass a
    // number that drifted from what actually gets charged.
    expect(price.textContent).toContain(String(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH));
    expect(price.textContent).toContain(
      `$${BOOSTED_CAMPAIGN_CREDITS_PER_MONTH.toFixed(2)}`,
    );
    expect(price.textContent).toContain(String(PREMIUM_POST_CREDITS));
    expect(price.textContent).toContain(`$${PREMIUM_POST_CREDITS.toFixed(2)}`);
  });

  it("a plan that cannot boost (LITE) shows why, and Boosted stays unselectable", async () => {
    installFetch("LITE");
    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /choose your campaign type/i });

    expect(await screen.findByTestId("boosted-ineligible")).toBeInTheDocument();
    expect(
      screen.getByRole("radio", { name: /boosted: auto-posting and auto-warmup/i }),
    ).toBeDisabled();
  });

  it("a choice made at Step 1 survives every intermediate step and still reaches POST /api/campaigns/[id]/boost — the SAME route BoostCampaignPanel uses — at Finish", async () => {
    installFetch("PRO");
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);
    await walkToReview(user, "boosted");

    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() => expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1"));
    const boostCalls = calls.filter(
      (c) => c.url === "/api/campaigns/new1/boost" && c.method === "POST",
    );
    expect(boostCalls).toHaveLength(1);
  });

  it("Back returns from Step 2 to Step 1 with the fulfilment choice still selected", async () => {
    installFetch("PRO");
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);
    await chooseFulfilment(user, "boosted");

    await screen.findByRole("heading", { name: /create your campaign/i });
    await user.click(screen.getByRole("button", { name: /^back$/i }));

    await screen.findByRole("heading", { name: /choose your campaign type/i });
    expect(
      screen.getByRole("radio", { name: /boosted: auto-posting and auto-warmup/i }),
    ).toBeChecked();
  });

  it("boosted create never renders OAuth StepAccounts — the call step is required before POST /boost", async () => {
    installFetch("PRO");
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);
    await walkToReview(user, "boosted");

    expect(screen.queryByText("accounts-continue")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));
    await waitFor(() => expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1"));
    expect(
      calls.filter((c) => c.url === "/api/creator/partner-call" && c.method === "POST"),
    ).toHaveLength(1);
    expect(
      calls.filter((c) => c.url === "/api/campaigns/new1/boost" && c.method === "POST"),
    ).toHaveLength(1);
  });

  it("a PARTNER_CALL_REQUIRED finish is not reported as Couldn't boost", async () => {
    installFetch("PRO", async () =>
      ({
        ok: false,
        status: 403,
        json: async () => ({
          error: "Book a partner call first",
          reason: "PARTNER_CALL_REQUIRED",
        }),
      }) as Response,
    );
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);
    await walkToReview(user, "boosted");
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));
    expect(
      await screen.findByText(/book a partner call for this campaign before boosting/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/couldn't boost/i)).not.toBeInTheDocument();
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it("Back is frozen while the finish (boost charge) request is in flight — cannot cross the charge boundary", async () => {
    let resolveBoost: ((r: Response) => void) | null = null;
    const pending = new Promise<Response>((resolve) => {
      resolveBoost = resolve;
    });
    installFetch("PRO", () => pending);
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);
    await walkToReview(user, "boosted");

    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    // Mid-flight: the boost POST hasn't resolved yet — Back must be disabled,
    // never clickable, so a click here cannot race a second Finish and risk
    // a double charge.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^back$/i })).toBeDisabled(),
    );

    // Let the in-flight request settle so the test doesn't leak a pending timer.
    resolveBoost!({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, campaignId: "new1", chargeCredits: 50 }),
    } as Response);
    await waitFor(() => expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1"));
  });
});
