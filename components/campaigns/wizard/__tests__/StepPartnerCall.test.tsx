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

const BOOKING_URL = "https://calendar.app.google/qxYquvptmbEYugkJA";
const campaign = { id: "new1", name: "Study" } as WizardCampaign;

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
  it("shows the booking CTA and keeps Continue disabled until this campaign is attested", async () => {
    const onNext = vi.fn();
    render(
      <StepPartnerCall campaign={campaign} onNext={onNext} onBack={vi.fn()} />,
    );

    expect(await screen.findByTestId("create-step-partner-call")).toBeTruthy();
    expect(screen.getByText(BOOSTED_EMPTY_ACCOUNTS_COPY)).toBeTruthy();
    expect(screen.getByTestId("create-step-partner-call-book").getAttribute("href")).toBe(
      BOOKING_URL,
    );
    expect(screen.queryByRole("button", { name: /instagram|tiktok|connect/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^continue$/i })).toBeDisabled();

    await userEvent.click(screen.getByTestId("create-step-partner-call-attest"));

    await screen.findByTestId("create-step-partner-call-attested");
    expect(screen.getByText(PARTNER_CALL_SELF_ATTESTED_NOTE)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^continue$/i })).toBeEnabled();

    const attestPosts = calls.filter(
      (c) => c.url === PARTNER_CALL_API_PATH && c.method === "POST",
    );
    expect(attestPosts).toHaveLength(1);
    expect(attestPosts[0].body).toEqual({ campaignId: "new1" });
    expect(calls.some((c) => c.url.includes("/boost") && c.method === "POST")).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: /^continue$/i }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("does not treat opening the calendar as an attestation", async () => {
    render(
      <StepPartnerCall campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />,
    );
    await screen.findByTestId("create-step-partner-call-book");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(screen.getByRole("button", { name: /^continue$/i })).toBeDisabled();
  });

  it("Continue is already enabled when GET /boost is no longer PARTNER_CALL_REQUIRED", async () => {
    attested = true;
    render(
      <StepPartnerCall campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^continue$/i })).toBeEnabled(),
    );
    expect(screen.getByTestId("create-step-partner-call-attested")).toBeTruthy();
  });
});
