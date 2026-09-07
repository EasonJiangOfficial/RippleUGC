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

const paySubmission = vi.hoisted(() => ({ fields: {} as Record<string, unknown> }));
const pushSpy = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushSpy, replace: vi.fn() }),
}));

// Mirrors the real StepPay's contract: Continue saves first and only advances
// when that returns null. It is the door the campaign row is created behind
// (see the persistence boundary in app/campaigns/new/page.tsx).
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
            const msg = await onSave(paySubmission.fields);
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

let calls: { url: string; method: string; body?: unknown }[];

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
      calls.push({
        url,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const ok = (body: unknown, status = 200) =>
        ({ ok: true, status, json: async () => body }) as Response;
      const notFound = () =>
        ({ ok: false, status: 404, json: async () => ({ error: "Not found" }) }) as Response;

      if (url === "/api/campaigns/limit") return ok(limit);

      if (url === "/api/campaigns" && method === "POST") {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const created = ownCampaign({ id: "created1", ...body });
        campaigns["created1"] = created;
        return ok(created, 201);
      }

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

function seedDraft(
  campaignId: string | null,
  step: number,
  fulfilment?: "NORMAL" | "BOOSTED",
  extras?: {
    basicsDraft?: { name: string; color: string };
    stepDraft?: { defaultHashtags?: string; dailyVideos?: number };
    pending?: Record<string, unknown>;
  },
) {
  window.localStorage.setItem(
    CREATE_KEY,
    JSON.stringify({
      campaignId,
      step,
      ...(fulfilment ? { fulfilment } : {}),
      ...(extras?.basicsDraft ? { basicsDraft: extras.basicsDraft } : {}),
      ...(extras?.stepDraft ? { stepDraft: extras.stepDraft } : {}),
      ...(extras?.pending ? { pending: extras.pending } : {}),
    }),
  );
}
function rawDraft(): unknown {
  const raw = window.localStorage.getItem(CREATE_KEY);
  return raw ? JSON.parse(raw) : null;
}

describe("CreateCampaignWizard · abandonment cluster", () => {
  beforeEach(() => {
  paySubmission.fields = {};
    vi.restoreAllMocks();
    pushSpy.mockReset();
    window.localStorage.clear();
  });

  it("resumes a stored draft at the saved step with the FETCHED state, skipping the cap check", async () => {
    seedDraft("existing1", 4);
    installFetch({ campaigns: { existing1: ownCampaign({ dailyVideos: 4 }) } });

    render(<CreateCampaignWizardPage />);

    // Lands on step 4 (daily limit) showing the fetched value 4, not the default 1.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("4 videos per day")).toBeInTheDocument();

    // Resume re-fetched the campaign but did NOT run the plan-cap check.
    expect(calls.some((c) => c.url === "/api/campaigns/existing1" && c.method === "GET")).toBe(true);
    expect(calls.some((c) => c.url === "/api/campaigns/limit")).toBe(false);
  });

  it("advances a connect-step (6) draft to review once the campaign has a connected account (mobile loop fix)", async () => {
    // The mobile draft loop: the OAuth redirect attached the account but landed
    // on /campaigns/<id>, leaving the draft pinned at the connect step. On
    // resume, the re-fetched campaign already has an account → jump to
    // review, not "Connect".
    seedDraft("existing1", 6);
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
    // The advance is persisted so a later refresh doesn't drop back to the
    // connect step.
    expect(rawDraft()).toEqual({ campaignId: "existing1", step: 7 });
  });

  it("preserves a connect-step (6) draft with NO connected account (in-progress, not skipped)", async () => {
    seedDraft("existing1", 6);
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
    expect(rawDraft()).toEqual({ campaignId: "existing1", step: 6 });
  });

  it("clears a stored draft whose campaign is gone (404) and starts fresh at Step 1 (fulfilment)", async () => {
    seedDraft("gone1", 3);
    installFetch({ campaigns: { gone1: "404" }, limit: { used: 0, limit: null } });

    render(<CreateCampaignWizardPage />);

    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });
    expect(rawDraft()).toBeNull();
    // After clearing, it fell through to the (unlimited) cap check.
    expect(calls.some((c) => c.url === "/api/campaigns/limit")).toBe(true);
  });

  it("clears the draft on finish", async () => {
    // Resuming directly at Review (7) with the Step-1 choice already
    // persisted in the draft — the ONLY way Finish can be enabled here, since
    // Review no longer carries a picker of its own.
    seedDraft("existing1", 7, "NORMAL");
    installFetch({ campaigns: { existing1: ownCampaign() } });

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /review & finish/i });

    await userEvent.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns/existing1");
    expect(rawDraft()).toBeNull();
  });

  it("resuming at Review WITHOUT a persisted fulfilment choice leaves Finish disabled (no picker there to fix it, must Back to Step 1)", async () => {
    seedDraft("existing1", 7);
    installFetch({ campaigns: { existing1: ownCampaign() } });

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /review & finish/i });

    expect(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i })).toBeDisabled();
    expect(screen.queryByTestId("fulfilment-choice")).not.toBeInTheDocument();
  });

  it("Discard deletes the draft row (frees the slot) and clears the marker", async () => {
    seedDraft("existing1", 4);
    installFetch({ campaigns: { existing1: ownCampaign() } });

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /daily video limit/i });

    await userEvent.click(screen.getByRole("button", { name: /back to UGC deals/i }));
    // Explicit choice dialog appears (a row exists).
    await screen.findByRole("dialog", { name: /leave UGC deal setup/i });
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
    seedDraft("existing1", 4);
    installFetch({ campaigns: { existing1: ownCampaign() } });

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /daily video limit/i });

    await userEvent.click(screen.getByRole("button", { name: /back to UGC deals/i }));
    await screen.findByRole("dialog", { name: /leave UGC deal setup/i });
    await userEvent.click(screen.getByRole("button", { name: /keep draft/i }));

    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    // The draft is still there for next time.
    expect(rawDraft()).toEqual({ campaignId: "existing1", step: 4 });
  });

  it("Discard failure keeps the draft + dialog (no orphan), and a retry succeeds", async () => {
    seedDraft("existing1", 4);
    installFetch({
      campaigns: { existing1: ownCampaign() },
      deleteFailFirst: true,
    });

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /daily video limit/i });

    await userEvent.click(screen.getByRole("button", { name: /back to UGC deals/i }));
    await screen.findByRole("dialog", { name: /leave UGC deal setup/i });

    // First attempt: DELETE 500 → error shown, draft PRESERVED, no navigation,
    // dialog still open (no orphan campaign with a lost resume path).
    await userEvent.click(screen.getByRole("button", { name: /discard draft/i }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/try again/i),
    );
    expect(rawDraft()).toEqual({ campaignId: "existing1", step: 4 });
    expect(pushSpy).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: /leave UGC deal setup/i }),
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
    // fresh at Step 1 / fulfilment (this guards the parsed.brandId === null
    // resume gate).
    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });
    expect(rawDraft()).toBeNull();
    expect(calls.some((c) => c.url === "/api/campaigns/limit")).toBe(true);
  });

  it("cap pre-check blocks Step 1 and offers upgrade (no name input rendered)", async () => {
    installFetch({ limit: { used: 1, limit: 1 } });

    render(<CreateCampaignWizardPage />);

    await screen.findByRole("heading", { name: /UGC deal limit reached/i });
    expect(
      screen.queryByRole("heading", { name: /create your UGC deal/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/UGC deal name/i)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /upgrade plan/i }));
    expect(pushSpy).toHaveBeenCalledWith("/pricing");
  });

  it("an unparseable 2xx PATCH surfaces a step error and does NOT advance", async () => {
    seedDraft("existing1", 4);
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

// Owner, 2026-08-14: "if I refresh mid creating campaign it should store my
// answers and remember which step i was at" — "with all the answers loaded
// in". A real browser refresh re-mounts the whole React tree from scratch;
// seeding localStorage BEFORE render() (as every test above already does for
// a post-creation resume) is the faithful way to simulate that here.
describe("CreateCampaignWizard · resume on refresh (owner, 2026-08-14)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    pushSpy.mockReset();
    window.localStorage.clear();
  });

  it("PRE-creation: refreshing after choosing Boosted at Step 1 (never advanced) restores Step 1 with the choice pre-selected", async () => {
    seedDraft(null, 1, "BOOSTED");
    installFetch();

    render(<CreateCampaignWizardPage />);

    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });
    expect(
      screen.getByRole("radio", { name: /boosted: posting and warm-up on real phones/i }),
    ).toBeChecked();
    // Still gated behind the plan cap on a pre-creation resume, same as fresh.
    expect(calls.some((c) => c.url === "/api/campaigns/limit")).toBe(true);
    // Nothing was ever created.
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("PRE-creation: refreshing after typing a name/color at Step 2 (never persisted) restores Step 2 with the typed values loaded in", async () => {
    seedDraft(null, 2, "NORMAL", {
      basicsDraft: { name: "Half Typed", color: "#10b981" },
    });
    installFetch();

    render(<CreateCampaignWizardPage />);

    await screen.findByRole("heading", { name: /create your UGC deal/i });
    expect(screen.getByLabelText(/UGC Deal name/i)).toHaveValue("Half Typed");
    expect(
      screen.getByRole("button", { name: /use color #10b981/i }),
    ).toBeInTheDocument();

    // Continuing from a resumed pre-creation draft still writes NOTHING — it
    // just walks on to the next buffered step.
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(calls.some((c) => c.method !== "GET")).toBe(false);
  });

  it("PRE-creation: a draft carrying buffered answers resumes at the pay step with them loaded, and creates ONE row carrying them all", async () => {
    // The owner's "middle of creation" state, faithfully: four screens of
    // answers, still zero rows in the database.
    seedDraft(null, 5, "NORMAL", {
      basicsDraft: { name: "Buffered", color: "#10b981" },
      pending: { defaultHashtags: "#kept", dailyVideos: 6 },
    });
    installFetch();

    render(<CreateCampaignWizardPage />);
    await screen.findByText("pay-continue");
    expect(calls.some((c) => c.method !== "GET")).toBe(false);

    // Back to the daily-limit step: the buffered value, not the default.
    await userEvent.click(screen.getByText("pay-back"));
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("6 videos per day")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    // Crossing the boundary creates exactly one row with the create-schema
    // fields, and follows with a PATCH for the rest.
    await screen.findByText("pay-continue");
    await userEvent.click(screen.getByText("pay-continue"));
    await screen.findByText("accounts-continue");

    const posts = calls.filter(
      (c) => c.url === "/api/campaigns" && c.method === "POST",
    );
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({
      name: "Buffered",
      color: "#10b981",
      defaultHashtags: "#kept",
    });
    const patches = calls.filter(
      (c) => c.url === "/api/campaigns/created1" && c.method === "PATCH",
    );
    expect(patches).toHaveLength(1);
    expect(patches[0].body).toEqual({ dailyVideos: 6 });
  });

  it("PRE-creation: a hand-edited draft claiming the connect step is clamped back — no step can be reached without a row", async () => {
    seedDraft(null, 6, "NORMAL", {
      basicsDraft: { name: "Tampered", color: "#111111" },
    });
    installFetch();

    render(<CreateCampaignWizardPage />);

    // Lands on the pay step (the last client-only one), never the connect step.
    await screen.findByText("pay-continue");
    expect(screen.queryByText("accounts-continue")).not.toBeInTheDocument();
  });

  it("PRE-creation cap re-check: if the cap was hit since the draft was saved, resuming shows the upgrade screen, not a name form", async () => {
    seedDraft(null, 2, "NORMAL", { basicsDraft: { name: "X", color: "#111111" } });
    installFetch({ limit: { used: 1, limit: 1 } });

    render(<CreateCampaignWizardPage />);

    await screen.findByRole("heading", { name: /UGC Deal limit reached/i });
    expect(screen.queryByLabelText(/UGC Deal name/i)).not.toBeInTheDocument();
  });

  it("Cancel from a PRE-creation draft clears it — the next visit does not resume a ghost", async () => {
    seedDraft(null, 1, "NORMAL");
    installFetch();

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });

    await userEvent.click(
      screen.getByRole("button", { name: /back to UGC deals/i }),
    );
    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
    expect(rawDraft()).toBeNull();
  });

  it("POST-creation: a value typed but not yet Continued past on the daily-limit step survives a refresh", async () => {
    seedDraft("existing1", 4, "NORMAL", { stepDraft: { dailyVideos: 9 } });
    installFetch({ campaigns: { existing1: ownCampaign({ dailyVideos: 2 }) } });

    render(<CreateCampaignWizardPage />);

    // Shows the TYPED-but-unsaved 9, not the last-saved 2.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("9 videos per day")).toBeInTheDocument();
  });

  it("POST-creation: a value typed but not yet Continued past on the hashtags step survives a refresh", async () => {
    seedDraft("existing1", 3, "NORMAL", {
      stepDraft: { defaultHashtags: "#unsaved" },
    });
    installFetch({ campaigns: { existing1: ownCampaign({ defaultHashtags: "#old" }) } });

    render(<CreateCampaignWizardPage />);

    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(screen.getByLabelText(/hashtags/i)).toHaveValue("#unsaved");
  });

  it("the current-step draft is dropped once the user navigates away — Back from daily-limit to hashtags never shows a stale value", async () => {
    seedDraft("existing1", 4, "NORMAL", { stepDraft: { dailyVideos: 9 } });
    installFetch({
      campaigns: { existing1: ownCampaign({ defaultHashtags: "#saved", dailyVideos: 2 }) },
    });

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("9 videos per day")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^back$/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    // The real, saved value — not a leaked/stale stepDraft from the step we left.
    expect(screen.getByLabelText(/hashtags/i)).toHaveValue("#saved");
    // The persisted draft no longer carries the stale dailyVideos value either.
    expect((rawDraft() as { stepDraft?: unknown })?.stepDraft).toBeUndefined();
  });

  it("a resumed wizard cannot re-trigger a boost charge that already succeeded — Finish clears the draft before navigating", async () => {
    seedDraft("existing1", 7, "BOOSTED");
    // Boost route succeeds — the scenario where a stray resume into an
    // already-charged state would matter most.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        if (url === "/api/campaigns/existing1/boost" && method === "GET") return { ok: true, json: async () => ({ available: true, eligible: true, boosted: true, chargeCredits: 0, recurringCredits: 0, blockedReason: null }) } as Response;
        if (url === "/api/campaigns/existing1/boost" && method === "POST") {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, campaignId: "existing1", chargedCredits: 30 }),
          } as Response;
        }
        if (url === "/api/campaigns/existing1" && method === "GET") {
          return { ok: true, status: 200, json: async () => ownCampaign() } as Response;
        }
        return { ok: true, status: 200, json: async () => ({}) } as Response;
      }) as unknown as typeof fetch,
    );

    render(<CreateCampaignWizardPage />);
    await screen.findByRole("heading", { name: /review & finish/i });
    await userEvent.click(await screen.findByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/existing1"),
    );
    // The draft (including the BOOSTED choice) is gone — a refresh landing
    // "here" after this point has nothing to resume into that could replay
    // the charge.
    expect(rawDraft()).toBeNull();
  });
});

it("returns a duplicate-name refusal to the name field while retaining all buffered answers", async () => {
  paySubmission.fields = { paymentPerVideo: 3 };
  seedDraft(null, 5, "NORMAL", { basicsDraft: { name: "Existing deal", color: "#10b981" }, pending: { defaultHashtags: "#keep", dailyVideos: 6 } });
  installFetch();
  const normalFetch = globalThis.fetch;
  const posted: any[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/campaigns" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)); posted.push(body);
      if (body.name === "Existing deal") return { ok: false, status: 409, json: async () => ({ error: "A UGC deal with that name already exists" }) } as Response;
    }
    return normalFetch(url, init);
  }));
  render(<CreateCampaignWizardPage />);
  await userEvent.click(await screen.findByText("pay-continue"));
  await screen.findByRole("heading", { name: /create your UGC deal/i });
  expect(screen.getByRole("alert")).toHaveTextContent("A UGC deal with that name already exists");
  expect(screen.getByLabelText(/UGC Deal name/i)).toHaveValue("Existing deal");
  const stored = JSON.parse(localStorage.getItem("ripple-create-campaign-progress")!);
  expect(stored.step).toBe(2);
  expect(stored.pending).toMatchObject({ defaultHashtags: "#keep", dailyVideos: 6, paymentPerVideo: 3 });
  await userEvent.clear(screen.getByLabelText(/UGC Deal name/i));
  await userEvent.type(screen.getByLabelText(/UGC Deal name/i), "Unique deal");
  expect(screen.queryByRole("alert")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /continue/i }));
  await screen.findByRole("heading", { name: /default hashtags/i });
  await userEvent.click(screen.getByRole("button", { name: /continue/i }));
  await screen.findByRole("heading", { name: /daily video limit/i });
  await userEvent.click(screen.getByRole("button", { name: /continue/i }));
  await userEvent.click(await screen.findByText("pay-continue"));
  await screen.findByText("accounts-continue");
  expect(posted).toHaveLength(2);
  expect(posted[1].name).toBe("Unique deal");
});
