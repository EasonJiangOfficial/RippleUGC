// @vitest-environment jsdom
/**
 * Abandonment-cluster coverage for the create-your-own wizard driver
 * (app/campaigns/new/page.tsx), fix round 1:
 *
 *  - Resume after refresh: a stored draft re-fetches the campaign and resumes at
 *    the saved step with the FETCHED state (not defaults); skips the cap check.
 *  - A stored draft whose row is gone (404) is cleared → fresh Step 1.
 *  - Finish clears the draft.
 *  - Cancel is an explicit choice: Discard deletes the row (frees the slot);
 *    Keep leaves the draft intact and resumable.
 *  - Cap pre-check blocks Step 1 with the upgrade screen.
 *  - An unparseable 2xx PATCH surfaces a step error and does NOT advance.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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

vi.mock("@/components/onboarding/StepPay", () => ({
  StepPay: ({ onNext, onBack }: { onNext: () => void; onBack: () => void }) => {
    const React = require("react");
    return React.createElement("div", null, [
      React.createElement("button", { key: "n", onClick: onNext }, "pay-continue"),
      React.createElement("button", { key: "b", onClick: onBack }, "pay-back"),
    ]);
  },
}));
vi.mock("@/components/onboarding/StepAccounts", () => ({
  StepAccounts: ({ onNext, onBack }: { onNext: () => void; onBack: () => void }) => {
    const React = require("react");
    return React.createElement("div", null, [
      React.createElement("button", { key: "n", onClick: onNext }, "accounts-continue"),
      React.createElement("button", { key: "b", onClick: onBack }, "accounts-back"),
    ]);
  },
}));

import CreateCampaignWizardPage from "@/app/campaigns/new/page";

const CREATE_KEY = "ripple-create-campaign-progress";

function ownCampaign(overrides: Record<string, unknown> = {}) {
  return {
    id: "existing1",
    name: "Resumed",
    color: "#8b5cf6",
    brandId: null,
    userId: "u1",
    defaultHashtags: "#x",
    dailyVideos: 4,
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmMinViews: null,
    ...overrides,
  };
}

interface FetchConfig {
  limit?: { used: number; limit: number | null };
  campaigns?: Record<string, Record<string, unknown> | "404">;
  patchGarbage?: boolean;
  /** First DELETE returns 500, subsequent ones succeed (retry-path coverage). */
  deleteFailFirst?: boolean;
}

let calls: { url: string; method: string }[];

function installFetch(config: FetchConfig = {}) {
  const limit = config.limit ?? { used: 0, limit: null };
  const campaigns: Record<string, Record<string, unknown> | "404"> = {
    ...(config.campaigns ?? {}),
  };
  let deleteAttempts = 0;
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      const ok = (body: unknown, status = 200) =>
        ({ ok: true, status, json: async () => body }) as Response;
      const notFound = () =>
        ({ ok: false, status: 404, json: async () => ({ error: "Not found" }) }) as Response;

      if (url === "/api/campaigns/limit") return ok(limit);

      const m = url.match(/^\/api\/campaigns\/([^/]+)$/);
      if (m) {
        const id = m[1];
        if (method === "GET") {
          const c = campaigns[id];
          return c && c !== "404" ? ok(c) : notFound();
        }
        if (method === "PATCH") {
          const body = init?.body ? JSON.parse(String(init.body)) : {};
          if (config.patchGarbage) return ok({ unexpected: true });
          const c = campaigns[id];
          const merged = c && c !== "404" ? { ...c, ...body } : ownCampaign(body);
          campaigns[id] = merged;
          return ok(merged);
        }
        if (method === "DELETE") {
          deleteAttempts += 1;
          if (config.deleteFailFirst && deleteAttempts === 1) {
            return {
              ok: false,
              status: 500,
              json: async () => ({ error: "Delete failed" }),
            } as Response;
          }
          delete campaigns[id];
          return ok({ success: true });
        }
      }
      return ok({});
    }) as unknown as typeof fetch,
  );
}

function seedDraft(campaignId: string, step: number) {
  window.localStorage.setItem(CREATE_KEY, JSON.stringify({ campaignId, step }));
}
function rawDraft(): unknown {
  const raw = window.localStorage.getItem(CREATE_KEY);
  return raw ? JSON.parse(raw) : null;
}

describe("CreateCampaignWizard · abandonment cluster", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    pushSpy.mockReset();
    window.localStorage.clear();
  });

  it("resumes a stored draft at the saved step with the FETCHED state, skipping the cap check", async () => {
    seedDraft("existing1", 3);
    installFetch({ campaigns: { existing1: ownCampaign({ dailyVideos: 4 }) } });

    render(<CreateCampaignWizardPage />);

    // Lands on step 3 (daily limit) showing the fetched value 4, not the default 1.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("4 videos per day")).toBeInTheDocument();

    // Resume re-fetched the campaign but did NOT run the plan-cap check.
    expect(calls.some((c) => c.url === "/api/campaigns/existing1" && c.method === "GET")).toBe(true);
    expect(calls.some((c) => c.url === "/api/campaigns/limit")).toBe(false);
  });

  it("advances a connect-step (5) draft to review once the campaign has a connected account (mobile loop fix)", async () => {
    // The mobile draft loop: the OAuth redirect attached the account but landed
    // on /campaigns/<id>, leaving the draft pinned at step 5. On resume, the
    // re-fetched campaign already has an account → jump to review, not "Connect".
    seedDraft("existing1", 5);
    installFetch({
      campaigns: {
        existing1: ownCampaign({
          connectedAccounts: [
            { id: "a1", platform: "INSTAGRAM", username: "creator" },
          ],
        }),
      },
    });

    render(<CreateCampaignWizardPage />);

    await screen.findByRole("heading", { name: /review & finish/i });
    // Never re-showed the connect step's stub.
    expect(screen.queryByText("accounts-continue")).not.toBeInTheDocument();
    // The advance is persisted so a later refresh doesn't drop back to step 5.
    expect(rawDraft()).toEqual({ campaignId: "existing1", step: 6 });
  });

  it("preserves a connect-step (5) draft with NO connected account (in-progress, not skipped)", async () => {
    seedDraft("existing1", 5);
    installFetch({
      campaigns: { existing1: ownCampaign({ connectedAccounts: [] }) },
    });

    render(<CreateCampaignWizardPage />);

    // Stays on the connect step (its stub renders) — a genuinely in-progress
    // draft is never fast-forwarded.
    await screen.findByText("accounts-continue");
    expect(
      screen.queryByRole("heading", { name: /review & finish/i }),
    ).not.toBeInTheDocument();
    expect(rawDraft()).toEqual({ campaignId: "existing1", step: 5 });
  });

  it("clears a stored draft whose campaign is gone (404) and starts fresh at Step 1", async () => {
    seedDraft("gone1", 3);
    installFetch({ campaigns: { gone1: "404" }, limit: { used: 0, limit: null } });

    render(<CreateCampaignWizardPage />);

    await screen.findByRole("heading", { name: /create your campaign/i });
    expect(rawDraft()).toBeNull();
    // After clearing, it fell through to the (unlimited) cap check.
    expect(calls.some((c) => c.url === "/api/campaigns/limit")).toBe(true);
  });

  it("clears the draft on finish", async () => {
    seedDraft("existing1", 6);
    installFetch({ campaigns: { existing1: ownCampaign() } });

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /review & finish/i });

    await userEvent.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await userEvent.click(screen.getByRole("button", { name: /go to campaign/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns/existing1");
    expect(rawDraft()).toBeNull();
  });

  it("Discard deletes the draft row (frees the slot) and clears the marker", async () => {
    seedDraft("existing1", 3);
    installFetch({ campaigns: { existing1: ownCampaign() } });

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /daily video limit/i });

    await userEvent.click(screen.getByRole("button", { name: /back to campaigns/i }));
    // Explicit choice dialog appears (a row exists).
    await screen.findByRole("dialog", { name: /leave campaign setup/i });
    await userEvent.click(screen.getByRole("button", { name: /discard draft/i }));

    await waitFor(() =>
      expect(
        calls.some((c) => c.url === "/api/campaigns/existing1" && c.method === "DELETE"),
      ).toBe(true),
    );
    expect(rawDraft()).toBeNull();
    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
  });

  it("Keep draft leaves the row + marker intact and resumable (no DELETE)", async () => {
    seedDraft("existing1", 3);
    installFetch({ campaigns: { existing1: ownCampaign() } });

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /daily video limit/i });

    await userEvent.click(screen.getByRole("button", { name: /back to campaigns/i }));
    await screen.findByRole("dialog", { name: /leave campaign setup/i });
    await userEvent.click(screen.getByRole("button", { name: /keep draft/i }));

    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    // The draft is still there for next time.
    expect(rawDraft()).toEqual({ campaignId: "existing1", step: 3 });
  });

  it("Discard failure keeps the draft + dialog (no orphan), and a retry succeeds", async () => {
    seedDraft("existing1", 3);
    installFetch({
      campaigns: { existing1: ownCampaign() },
      deleteFailFirst: true,
    });

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /daily video limit/i });

    await userEvent.click(screen.getByRole("button", { name: /back to campaigns/i }));
    await screen.findByRole("dialog", { name: /leave campaign setup/i });

    // First attempt: DELETE 500 → error shown, draft PRESERVED, no navigation,
    // dialog still open (no orphan campaign with a lost resume path).
    await userEvent.click(screen.getByRole("button", { name: /discard draft/i }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/try again/i),
    );
    expect(rawDraft()).toEqual({ campaignId: "existing1", step: 3 });
    expect(pushSpy).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: /leave campaign setup/i }),
    ).toBeInTheDocument();

    // Retry: DELETE now succeeds → draft cleared + navigated.
    await userEvent.click(screen.getByRole("button", { name: /discard draft/i }));
    await waitFor(() => expect(rawDraft()).toBeNull());
    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
    expect(
      calls.filter((c) => c.url === "/api/campaigns/existing1" && c.method === "DELETE"),
    ).toHaveLength(2);
  });

  it("does NOT resume a draft whose fetched campaign is brand-linked (brandId != null) — clears + fresh", async () => {
    seedDraft("brandcamp", 3);
    installFetch({
      campaigns: { brandcamp: ownCampaign({ id: "brandcamp", brandId: "brand-x" }) },
      limit: { used: 0, limit: null },
    });

    render(<CreateCampaignWizardPage />);

    // A brand-linked row is not a create-your-own draft — clear it and start
    // fresh at Step 1 (this guards the parsed.brandId === null resume gate).
    await screen.findByRole("heading", { name: /create your campaign/i });
    expect(rawDraft()).toBeNull();
    expect(calls.some((c) => c.url === "/api/campaigns/limit")).toBe(true);
  });

  it("cap pre-check blocks Step 1 and offers upgrade (no name input rendered)", async () => {
    installFetch({ limit: { used: 1, limit: 1 } });

    render(<CreateCampaignWizardPage />);

    await screen.findByRole("heading", { name: /campaign limit reached/i });
    expect(
      screen.queryByRole("heading", { name: /create your campaign/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/campaign name/i)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /upgrade plan/i }));
    expect(pushSpy).toHaveBeenCalledWith("/pricing");
  });

  it("an unparseable 2xx PATCH surfaces a step error and does NOT advance", async () => {
    seedDraft("existing1", 3);
    installFetch({
      campaigns: { existing1: ownCampaign({ dailyVideos: 4 }) },
      patchGarbage: true,
    });

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /daily video limit/i });

    // Change the value so Continue actually PATCHes.
    await userEvent.click(screen.getByRole("button", { name: /increase daily videos/i }));
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    // Step error shown; still on the daily-limit step (pay stub NOT reached).
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/unexpected/i),
    );
    expect(
      screen.getByRole("heading", { name: /daily video limit/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText("pay-continue")).not.toBeInTheDocument();
  });
});
