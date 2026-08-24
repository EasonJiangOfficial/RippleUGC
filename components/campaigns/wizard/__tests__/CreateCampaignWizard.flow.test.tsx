// @vitest-environment jsdom
/**
 * End-to-end driver behaviour for the standard create-your-own campaign wizard
 * (app/campaigns/new/page.tsx).
 *
 * Verifies the step machine as a whole: create at Step 1, per-step PATCH,
 * BACK-navigation preserving already-saved state, and the finish action
 * navigating to the new campaign. The heavy leaves (StepPay's shared pay editor
 * and StepAccounts' OAuth flow) are stubbed to isolate the driver; StepBasics,
 * StepHashtags and StepDailyLimit run for real so their save wiring is exercised.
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

function installFetch() {
  store = baseCampaign();
  calls = [];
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

  it("starts on Step 1 (create) and cannot advance without a created campaign", async () => {
    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /create your UGC deal/i });
    // No campaign was created, so no configuration step is rendered.
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    // Create button disabled until a name is entered.
    expect(
      screen.getByRole("button", { name: /create UGC deal/i }),
    ).toBeDisabled();
  });

  it("creates, PATCHes per step, preserves saved state across BACK-nav, and finishes to the campaign page", async () => {
    render(<CreateCampaignWizardPage />);
    const user = userEvent.setup();

    // ── Step 1: create ────────────────────────────────────────────────
    await screen.findByRole("heading", { name: /create your UGC deal/i });
    await user.type(screen.getByLabelText(/UGC deal name/i), "Study");
    await user.click(screen.getByRole("button", { name: /create UGC deal/i }));

    // ── Step 2: hashtags → PATCH ──────────────────────────────────────
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.type(screen.getByLabelText(/hashtags/i), "#a #b");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // ── Step 3: daily limit → change to 3, PATCH ──────────────────────
    await screen.findByRole("heading", { name: /daily video limit/i });
    const inc = screen.getByRole("button", { name: /increase daily videos/i });
    await user.click(inc);
    await user.click(inc);
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // ── Step 4: pay (stub) → BACK to daily limit ──────────────────────
    await screen.findByText("pay-continue");
    await user.click(screen.getByText("pay-back"));

    // Back on the daily-limit step: the previously-saved value (3) is
    // restored from campaign state, NOT reset to the default of 1.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();

    // Forward again (unchanged → no extra PATCH) through pay + accounts.
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByText("pay-continue");
    await user.click(screen.getByText("pay-continue"));
    await screen.findByText("accounts-continue");
    await user.click(screen.getByText("accounts-continue"));

    // ── Step 6: review reflects saved config, finish navigates ────────
    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText("#a")).toBeInTheDocument();
    expect(screen.getByText("#b")).toBeInTheDocument();
    expect(screen.getByText("3 videos / day")).toBeInTheDocument();
    expect(screen.getByText("No pay set yet")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /go to UGC deal/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns/new1");

    // Exactly one create POST, carrying the legacy { name, color } shape only.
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
    await screen.findByRole("heading", { name: /create your UGC deal/i });
    await userEvent.click(screen.getByRole("button", { name: /back to UGC deals/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
    // No draft row exists yet, so there is nothing to keep/discard and no POST.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });
});
