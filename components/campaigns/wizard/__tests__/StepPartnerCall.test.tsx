// @vitest-environment jsdom
/**
 * Create-wizard Step 6 when fulfilment is BOOSTED — book + attest, no OAuth.
 *
 * The create path used to render StepAccounts then POST /boost with no call,
 * which 403'd PARTNER_CALL_REQUIRED ("Couldn't boost."). This leaf is how
 * create satisfies the pre-debit gate. The gate itself is not re-implemented
 * here — GET /boost still names PARTNER_CALL_REQUIRED until this campaign is
 * attested, and Continue stays disabled until then.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StepPartnerCall } from "@/components/campaigns/wizard/StepPartnerCall";
import {
  BOOSTED_EMPTY_ACCOUNTS_COPY,
  PARTNER_CALL_API_PATH,
  PARTNER_CALL_PARTNER_MARKS_COPY,
  PARTNER_CALL_SELF_ATTESTED_NOTE,
} from "@/lib/creator/partner-call";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";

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

const BOOKING_URL = "https://calendly.com/swello-ai/onboarding";
const campaign = { id: "new1", name: "Study" } as WizardCampaign;
const FB = { facebookCrosspost: true, onFacebookCrosspostChange: vi.fn() };

function gatedPreview() {
  return {
    available: true,
    eligible: true,
    boosted: false,
    blockedReason: "PARTNER_CALL_REQUIRED",
    partnerCallRequired: true,
    partnerCallBookingUrl: BOOKING_URL,
  };
}

function openPreview() {
  return {
    available: true,
    eligible: true,
    boosted: false,
    blockedReason: null,
    partnerCallRequired: false,
    partnerCallBookingUrl: BOOKING_URL,
  };
}

let attested = false;
let calls: { url: string; method: string; body?: unknown }[];

function installFetch() {
  attested = false;
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url === "/api/campaigns/new1/boost" && method === "GET") {
        return {
          ok: true,
          json: async () => (attested ? openPreview() : gatedPreview()),
        } as Response;
      }
      if (url === PARTNER_CALL_API_PATH && method === "POST") {
        attested = true;
        return { ok: true, json: async () => ({ required: true, satisfied: true }) } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  installFetch();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("StepPartnerCall", () => {
  // ⛔ RE-EXPRESSED 2026-08-26. This used to click the attest button and prove
  // Continue unlocked. Owner: *"on the creator side you cant mark the call as
  // booked from creator side, the admin partner can only do that"*. There is
  // no attest button, and Continue can no longer be gated on a tick the
  // creator cannot make (that would strand them in the wizard forever). What
  // survives: the booking link, the partner-marks copy, no writes at all, and
  // Continue reaching the next step.
  it("shows the booking CTA and no creator-side way to tick the call off", async () => {
    const onNext = vi.fn();
    render(
      <StepPartnerCall {...FB} campaign={campaign} onNext={onNext} onBack={vi.fn()} />,
    );

    expect(await screen.findByTestId("create-step-partner-call")).toBeTruthy();
    expect(screen.getByText(BOOSTED_EMPTY_ACCOUNTS_COPY)).toBeTruthy();
    expect(screen.getByTestId("create-step-partner-call-book").getAttribute("href")).toBe(
      BOOKING_URL,
    );
    expect(screen.queryByRole("button", { name: /instagram|tiktok|connect/i })).toBeNull();
    expect(screen.queryByTestId("create-step-partner-call-attest")).toBeNull();
    expect(
      screen.getByTestId("create-step-partner-call-partner-marks").textContent,
    ).toBe(PARTNER_CALL_PARTNER_MARKS_COPY);

    // Nothing on this step writes anything, to any route.
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);

    await userEvent.click(screen.getByRole("button", { name: /^continue$/i }));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.url === PARTNER_CALL_API_PATH && c.method === "POST")).toBe(
      false,
    );
    expect(calls.some((c) => c.url.includes("/boost") && c.method === "POST")).toBe(false);
  });

  // ⛔ THE OWNER'S QUESTION, AS A TEST (2026-08-27): *"how does it know i've
  // booked the call? dont make it a gate to book a call on the flow"*. It
  // cannot know, so this step must never be a wall. Continue stays live in
  // every state this component can be in.
  it("Continue is NEVER blocked, in any state", async () => {
    const onNext = vi.fn();
    render(
      <StepPartnerCall {...FB} campaign={campaign} onNext={onNext} onBack={vi.fn()} />,
    );

    // The call is UNMARKED — blockedReason is PARTNER_CALL_REQUIRED — and the
    // creator can still leave the step.
    await screen.findByTestId("create-step-partner-call-book");
    const continueButton = screen.getByRole("button", { name: /^continue$/i });
    expect(continueButton).toBeEnabled();
    await userEvent.click(continueButton);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("Continue survives a FAILED check — our request is not their problem", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })) as unknown as typeof fetch,
    );
    const onNext = vi.fn();
    render(
      <StepPartnerCall {...FB} campaign={campaign} onNext={onNext} onBack={vi.fn()} />,
    );
    await screen.findByText(/couldn't check your partner call/i);
    const continueButton = screen.getByRole("button", { name: /^continue$/i });
    expect(continueButton).toBeEnabled();
    await userEvent.click(continueButton);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("reads as a what-happens-next note, not a refusal", async () => {
    render(
      <StepPartnerCall {...FB} campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />,
    );
    const step = await screen.findByTestId("create-step-partner-call");
    // No danger treatment anywhere on the step: the red is what made this
    // read as a wall.
    expect(step.querySelector("[class*='color-danger']")).toBeNull();
    // And it names who does the marking, so nobody waits for a tick of their own.
    expect(step.textContent).toMatch(/a ripple partner runs the call/i);
    expect(step.textContent).toMatch(/boosting starts once that happens/i);
    expect(step.textContent).toContain("UGC Deal");
  });

  it("does not treat opening the calendar as an attestation", async () => {
    render(
      <StepPartnerCall {...FB} campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />,
    );
    await screen.findByTestId("create-step-partner-call-book");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("Continue is already enabled when GET /boost is no longer PARTNER_CALL_REQUIRED", async () => {
    attested = true;
    render(
      <StepPartnerCall {...FB} campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^continue$/i })).toBeEnabled(),
    );
    expect(screen.getByTestId("create-step-partner-call-attested")).toBeTruthy();
  });

  describe("Facebook cross-post switch", () => {
    it("renders one switch, ON by default, and reports OFF on click", async () => {
      const onChange = vi.fn();
      render(
        <StepPartnerCall
          campaign={campaign}
          facebookCrosspost
          onFacebookCrosspostChange={onChange}
          onNext={vi.fn()}
          onBack={vi.fn()}
        />,
      );
      const sw = screen.getByRole("switch", {
        name: "Cross-post boosted Instagram posts to Facebook",
      });
      expect(screen.getAllByRole("switch")).toHaveLength(1);
      expect(sw.getAttribute("aria-checked")).toBe("true");
      expect(sw).toBeEnabled();
      expect(screen.getByText("Cross-post to Facebook")).toBeTruthy();
      expect(screen.getByText(/charged as 2 platforms/i)).toBeTruthy();
      await userEvent.click(sw);
      expect(onChange).toHaveBeenCalledWith(false);
      // The step itself never writes: the wizard owns the save.
      expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);
    });

    it("is not locked by linking in the join wizard (no deal yet)", () => {
      render(
        <StepPartnerCall
          campaign={null}
          facebookCrosspost={false}
          onFacebookCrosspostChange={vi.fn()}
          onNext={vi.fn()}
          onBack={vi.fn()}
        />,
      );
      const sw = screen.getByRole("switch");
      expect(sw.getAttribute("aria-checked")).toBe("false");
      expect(sw).toBeEnabled();
    });

    it("locks while saving and shows a refused save", () => {
      render(
        <StepPartnerCall
          campaign={campaign}
          facebookCrosspost
          onFacebookCrosspostChange={vi.fn()}
          savingFacebookCrosspost
          facebookCrosspostError="Couldn't save that. Try again."
          onNext={vi.fn()}
          onBack={vi.fn()}
        />,
      );
      expect(screen.getByRole("switch")).toBeDisabled();
      expect(screen.getByRole("alert").textContent).toBe("Couldn't save that. Try again.");
    });
  });
});
