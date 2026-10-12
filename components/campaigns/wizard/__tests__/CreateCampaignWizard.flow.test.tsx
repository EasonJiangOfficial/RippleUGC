// @vitest-environment jsdom
/**
 * End-to-end driver behaviour for the standard create-your-own campaign wizard
 * (app/campaigns/new/page.tsx).
 *
 * Verifies the step machine as a whole: fulfilment choice at Step 1, the
 * PERSISTENCE BOUNDARY (steps 1-5 write nothing; the row is created once, on
 * leaving the pay step for the connect step), per-step PATCH afterwards,
 * BACK-navigation preserving already-saved state (INCL. the fulfilment choice
 * itself), the charge boundary (Back frozen while the finish/boost request is
 * in flight), and the finish action navigating to the new campaign. The heavy leaves (StepPay's shared pay editor and
 * StepAccounts' OAuth flow) are stubbed to isolate the driver; StepFulfilment,
 * StepBasics, StepHashtags and StepDailyLimit run for real so their save
 * wiring is exercised.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BOOSTED_CAMPAIGN_CREDITS_PER_MONTH } from "@/lib/plan/boosted-campaigns";
import { PREMIUM_POST_CREDITS } from "@/lib/plan/max-benefits";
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

/** Step 1: pick a fulfilment value and Continue. */
async function chooseFulfilment(
  user: ReturnType<typeof userEvent.setup>,
  which: "normal" | "boosted" = "normal",
) {
  await screen.findByRole("heading", { name: /choose your UGC Deal type/i });
  const radioName =
    which === "normal" ? /normal: non-phone posting/i : /boosted: posting and warm-up on real phones/i;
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

  it("starts on Step 1 (fulfilment choice) with no Back, then Step 2 blocks advancing without a name", async () => {
    render(<CreateCampaignWizardPage />);
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });
    // Nothing to go back to on step 1.
    expect(screen.queryByRole("button", { name: /^back$/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();

    await chooseFulfilment(user, "normal");

    await screen.findByRole("heading", { name: /create your UGC deal/i });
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

  it("buffers steps 2-5 with ZERO writes, creates the row ONCE at the connect boundary, preserves saved state across BACK-nav, and finishes to the campaign page", async () => {
    render(<CreateCampaignWizardPage />);
    const user = userEvent.setup();

    // ── Step 1: fulfilment ─────────────────────────────────────────────
    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });
    expect(screen.getByText(/1\/7/)).toBeInTheDocument();
    await chooseFulfilment(user, "normal");

    // ── Step 2: name & color — buffered, NOT created ───────────────────
    await screen.findByRole("heading", { name: /create your UGC deal/i });
    expect(screen.getByText(/2\/7/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/UGC Deal name/i), "Study");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // ── Step 3: hashtags → buffered ───────────────────────────────────
    await screen.findByRole("heading", { name: /default hashtags & @mentions/i });
    expect(screen.getByText(/3\/7/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/hashtags/i), "#a #b");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // ── Step 4: daily limit → change to 3, buffered ───────────────────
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

    // ── Step 5: pay (stub) → BACK to daily limit ──────────────────────
    await user.click(screen.getByText("pay-back"));

    // Back on the daily-limit step: the previously-buffered value (3) is
    // restored from the in-memory draft, NOT reset to the default of 1.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();

    // Keep walking Back all the way to Step 1 — the fulfilment choice made
    // there must still be selected (state is lifted to the page, not lost).
    await user.click(screen.getByRole("button", { name: /^back$/i })); // → step 3 hashtags
    await screen.findByRole("heading", { name: /default hashtags/i });
    // The buffered hashtags survived too.
    expect(screen.getByLabelText(/hashtags/i)).toHaveValue("#a #b");
    await user.click(screen.getByRole("button", { name: /^back$/i })); // → step 2 name
    await screen.findByRole("heading", { name: /create your UGC deal/i });
    expect(screen.getByLabelText(/UGC Deal name/i)).toHaveValue("Study");
    await user.click(screen.getByRole("button", { name: /^back$/i })); // → step 1 fulfilment
    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });
    expect(screen.getByRole("radio", { name: /normal: non-phone posting/i })).toBeChecked();

    // Forward again through the whole wizard — still no writes until pay.
    await user.click(screen.getByRole("button", { name: /continue/i })); // fulfilment → name
    await screen.findByRole("heading", { name: /create your UGC deal/i });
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

    // ── Step 7: review reflects the saved config, finish navigates ────
    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText(/7\/7/)).toBeInTheDocument();
    expect(screen.getByText("#a")).toBeInTheDocument();
    expect(screen.getByText("#b")).toBeInTheDocument();
    expect(screen.getByText("3 videos / day")).toBeInTheDocument();
    expect(screen.getByText("No pay set yet")).toBeInTheDocument();
    // No fulfilment picker at Review anymore — the choice already happened.
    expect(screen.queryByTestId("fulfilment-choice")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1");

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

    await chooseFulfilment(user, "normal");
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
    const draft = JSON.parse(localStorage.getItem("ripple-create-campaign-progress")!);
    expect(draft).toMatchObject({ campaignId: null, step: 2, basicsDraft: { name: "Study" } });
    await user.clear(screen.getByLabelText(/UGC Deal name/i));
    await user.type(screen.getByLabelText(/UGC Deal name/i), "Study revised");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(1);
  });

  it("ABANDONING a half-filled wizard writes nothing — no row to discard, no confirm dialog", async () => {
    render(<CreateCampaignWizardPage />);
    const user = userEvent.setup();
    await chooseFulfilment(user, "normal");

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

/** Walk the minimal path from Step 1 to the Review step, choosing `which`. */
async function walkToReview(
  user: ReturnType<typeof userEvent.setup>,
  which: "normal" | "boosted" = "normal",
  atPartnerCall?: () => Promise<void>,
) {
  await chooseFulfilment(user, which);
  await screen.findByRole("heading", { name: /create your UGC deal/i });
  await user.type(screen.getByLabelText(/UGC Deal name/i), "Study");
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await screen.findByRole("heading", { name: /default hashtags/i });
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await screen.findByRole("heading", { name: /daily video limit/i });
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await screen.findByText("pay-continue");
  await user.click(screen.getByText("pay-continue"));
  if (which === "boosted") {
    await screen.findByTestId("create-step-partner-call");
    expect(screen.queryByText("accounts-continue")).not.toBeInTheDocument();
    // ⛔ No attest click since 2026-08-26: only a partner marks the call, so
    // the step is informational and Continue is not gated on it.
    expect(screen.queryByTestId("create-step-partner-call-attest")).toBeNull();
    if (atPartnerCall) await atPartnerCall();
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
    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });

    // Neither radio pre-selected — a silent default would pick one for a
    // creator who never chose, and Normal vs Boosted is a real money decision.
    expect(screen.getByRole("radio", { name: /normal: non-phone posting/i })).not.toBeChecked();
    await waitFor(() =>
      expect(
        screen.getByRole("radio", { name: /boosted: posting and warm-up on real phones/i }),
      ).not.toBeChecked(),
    );
    // Finish (here, Continue past step 1) stays blocked until a choice is
    // made — the SAME gate the old Review-step Finish button used to enforce,
    // now enforced at the front of the wizard instead of at the end.
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();

    // The posting-vs-warmup explanation is the SAME sentence every other
    // pricing surface renders — imported, never retyped.
    expect(
      screen.getByText(/Non-phone posting is free on every plan/),
    ).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: /normal: non-phone posting/i }));
    expect(screen.getByRole("button", { name: /continue/i })).toBeEnabled();
  });

  it("the boosted price shown is read from the rate constants, EXTRA included", async () => {
    installFetch("PRO");
    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });

    const price = await screen.findByTestId("boosted-price");
    // Assert against the CONSTANTS (lib/credits/rates.ts via
    // lib/plan/boosted-campaigns.ts + lib/plan/max-benefits.ts) — if the rate
    // table ever changes, this test must change with it, not silently pass a
    // number that drifted from what actually gets charged.
    expect(price.textContent).toContain(String(PREMIUM_POST_CREDITS));
    // Owner, 2026-09-04: "Don't mention dollars on this." Credits only, no $.
    expect(price.textContent).not.toContain("$");

    // ⛳ THE MONTHLY EXTRA IS BACK ON THE CARD, AND BOUNDED. Owner,
    // 2026-08-31: *"no for pro it's 1 boosted campaign included, with a
    // ceiling of 3"*. Pro's 2nd and 3rd deals ARE for sale at
    // `BOOSTED_CAMPAIGN_CREDITS_PER_MONTH`, so the chip must quote it — a
    // revision that deleted this chip also deleted the sale and made Pro
    // loss-making. Read from the rate table, never a literal.
    expect(price.textContent).toMatch(
      new RegExp(`${BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits`),
    );

    // What the card says INSTEAD: the live inclusion, three on PRO.
    expect((await screen.findByTestId("boosted-included-count")).textContent).toMatch(
      /left of\s*1\s*included/i,
    );
  });

  it("a plan that cannot boost (LITE) shows why, and Boosted stays unselectable", async () => {
    installFetch("LITE");
    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });

    expect(await screen.findByTestId("boosted-ineligible")).toBeInTheDocument();
    expect(
      screen.getByRole("radio", { name: /boosted: posting and warm-up on real phones/i }),
    ).toBeDisabled();
  });

  it("a choice made at Step 1 survives every intermediate step and still reaches POST /api/campaigns/[id]/boost — the SAME route BoostCampaignPanel uses — at Finish", async () => {
    installFetch("PRO");
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);
    await walkToReview(user, "boosted");

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await waitFor(() => expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1"));
    const boostCalls = calls.filter(
      (c) => c.url === "/api/campaigns/new1/boost" && c.method === "POST",
    );
    expect(boostCalls).toHaveLength(1);
  });

  it("switching Facebook cross-post OFF at Step 6 PATCHes it before Finish, and /boost still carries only maxChargeCredits", async () => {
    installFetch("PRO");
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);
    await walkToReview(user, "boosted", async () => {
      const sw = screen.getByRole("switch", {
        name: "Cross-post boosted Instagram posts to Facebook",
      });
      expect(sw.getAttribute("aria-checked")).toBe("true");
      await user.click(sw);
      await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    });

    const patches = calls.filter(
      (c) =>
        c.url === "/api/campaigns/new1" &&
        c.method === "PATCH" &&
        (c.body as Record<string, unknown>)?.boostedFacebookCrosspost !== undefined,
    );
    expect(patches).toHaveLength(1);
    expect(patches[0].body).toEqual({ boostedFacebookCrosspost: false });
    expect(screen.getByText("Cross-posting off")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));
    await waitFor(() => expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1"));
    const boostIdx = calls.findIndex(
      (c) => c.url === "/api/campaigns/new1/boost" && c.method === "POST",
    );
    expect(calls.indexOf(patches[0])).toBeLessThan(boostIdx);
    // Only maxChargeCredits may ride (JSON drops it when undefined). The
    // cross-post choice is never re-sent to the charge route.
    expect(
      Object.keys((calls[boostIdx].body ?? {}) as object).filter((k) => k !== "maxChargeCredits"),
    ).toEqual([]);
  });

  it("Back returns from Step 2 to Step 1 with the fulfilment choice still selected", async () => {
    installFetch("PRO");
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);
    await chooseFulfilment(user, "boosted");

    await screen.findByRole("heading", { name: /create your UGC deal/i });
    await user.click(screen.getByRole("button", { name: /^back$/i }));

    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });
    expect(
      screen.getByRole("radio", { name: /boosted: posting and warm-up on real phones/i }),
    ).toBeChecked();
  });

  it("boosted create never renders OAuth StepAccounts — the call step is required before POST /boost", async () => {
    installFetch("PRO");
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);
    await walkToReview(user, "boosted");

    expect(screen.queryByText("accounts-continue")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));
    await waitFor(() => expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1"));
    // The creator surface writes NOTHING to the partner-call API any more.
    expect(
      calls.filter((c) => c.url === "/api/creator/partner-call" && c.method === "POST"),
    ).toHaveLength(0);
    expect(
      calls.filter((c) => c.url === "/api/campaigns/new1/boost" && c.method === "POST"),
    ).toHaveLength(1);
  });

  // ⛔ OWNER 2026-08-27: *"dont make it a gate to book a call on the flow"*.
  // The UGC Deal must be creatable end to end with the call UNMARKED — which
  // is the only state a creator can ever be in, since only a partner marks it.
  // The BOOST is what waits, not the deal.
  it("a boosted deal is created end to end with the call UNMARKED", async () => {
    // ⛳ 2026-08-31: the boost no longer 403s on an unmarked call — it just
    // boosts. The property this case guards ("creatable end to end with the
    // call unmarked") is unchanged; only the server's answer changed.
    installFetch("PRO");
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);

    // The partner-call step was walked THROUGH, not satisfied: nothing marked
    // it, and `walkToReview` clicks Continue straight past it.
    await walkToReview(user, "boosted");
    expect(
      calls.filter((c) => c.url === "/api/creator/partner-call" && c.method === "POST"),
    ).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    // ⚠️ RE-EXPRESSED TWICE. 2026-08-27 dropped the "Finish without boosting"
    // click that the PARTNER_CALL_REQUIRED refusal used to put on screen;
    // 2026-08-31 removed the refusal itself. Either way the property is the
    // same and is now trivially true: the wizard offers no downgrade, because
    // the boost simply succeeds.
    await waitFor(() => expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1"));
    expect(
      screen.queryByRole("button", { name: /finish without boosting/i }),
    ).not.toBeInTheDocument();

    // The deal exists and the creator lands on it.
    expect(
      calls.filter((c) => c.url === "/api/campaigns" && c.method === "POST"),
    ).not.toHaveLength(0);
  });

  it("finishing as boosted shows NO error and lands on a genuinely boosted deal", async () => {
    // ⚠️ RE-EXPRESSED TWICE. 2026-08-27 asserted that a PARTNER_CALL_REQUIRED
    // refusal rendered no red text and continued "as boosted" — which meant
    // pending, and only pending, because nothing had been charged. Owner,
    // 2026-08-31: *"that shoudlnt be a thing"*. The property survives at full
    // strength for the first time: no error text of any kind, the wizard
    // navigates, and the deal the creator lands on is ACTUALLY boosted because
    // the POST succeeded and charged.
    installFetch("PRO");
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);
    await walkToReview(user, "boosted");
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await waitFor(() => expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1"));
    expect(screen.queryByText(/couldn't boost/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/book a partner call for this UGC Deal before boosting/i),
    ).not.toBeInTheDocument();
    expect(
      calls.filter((c) => c.url === "/api/campaigns/new1/boost" && c.method === "POST"),
    ).toHaveLength(1);
  });

  // ⛔ THE OTHER HALF, AND THE REASON THE SUPPRESSION IS ONE REASON WIDE. A
  // boost that fails for a reason the CREATOR can act on must still stop the
  // wizard in red and still offer the downgrade — hiding it would strand a
  // creator on a deal that is not boosted and never will be.
  it("a non-partner-call boost failure still errors and offers Finish without boosting", async () => {
    installFetch("PRO", async () =>
      ({
        ok: false,
        status: 402,
        json: async () => ({
          error: "You need 50 credits to boost this UGC Deal.",
          reason: "INSUFFICIENT_CREDITS",
        }),
      }) as Response,
    );
    const user = userEvent.setup();
    render(<CreateCampaignWizardPage />);
    await walkToReview(user, "boosted");
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    expect(
      await screen.findByText(/you need 50 credits to boost this UGC Deal/i),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /finish without boosting/i }),
    ).toBeInTheDocument();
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

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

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
