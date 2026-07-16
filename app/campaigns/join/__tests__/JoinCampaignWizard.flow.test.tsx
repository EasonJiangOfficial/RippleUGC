// @vitest-environment jsdom
/**
 * End-to-end driver behaviour for the JOIN wizard (app/campaigns/join/page.tsx).
 *
 * Covers the owner contract:
 *   - CASE A (brand replica): steps 2-4 (hashtags / limit / pay) render
 *     READ-ONLY, prefilled from the master's copied defaults, and the whole
 *     walk-through issues NO PATCH (belt); steps 5-6 (accounts / review-notes)
 *     stay editable — a notes edit DOES PATCH, and only `notes`.
 *   - CASE B (standalone replica): every step is editable + prefilled; edits to
 *     hashtags / limit / pay persist to the replica exactly.
 *   - Entry response handling BEFORE the wizard opens: plan-cap → capped screen
 *     (no wizard, no seed GET); name-conflict → inline error (no wizard);
 *     not-creator → creator-required screen (no wizard).
 *
 * The heavy StepAccounts (OAuth) leaf is stubbed; StepHashtags, StepDailyLimit,
 * and the real StepPay/PayStructureForm run for real so read-only vs editable
 * is exercised against the actual inputs.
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

// Stub the OAuth-heavy connect leaf — a light Continue/Back the driver drives.
vi.mock("@/components/onboarding/StepAccounts", () => ({
  StepAccounts: ({ onNext, onBack }: { onNext: () => void; onBack: () => void }) => {
    const React = require("react");
    return React.createElement("div", null, [
      React.createElement("button", { key: "n", onClick: onNext }, "accounts-continue"),
      React.createElement("button", { key: "b", onClick: onBack }, "accounts-back"),
    ]);
  },
}));

import JoinCampaignWizardPage from "@/app/campaigns/join/page";

interface Store {
  [k: string]: unknown;
}
let store: Store;
let calls: { url: string; method: string; body?: Record<string, unknown> }[];

function brandReplica(): Store {
  return {
    id: "replica-1",
    name: "Acme Open",
    color: "#111111",
    brandId: "brand-7", // CASE A
    masterCampaignId: "master-a",
    userId: "creator-1",
    defaultHashtags: "#brand #fixed",
    dailyVideos: 4,
    paymentPerVideo: 25,
    basePayMinViews: 1000,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmMinViews: null,
    notes: null,
  };
}

function standaloneReplica(): Store {
  return {
    id: "replica-2",
    name: "Solo Run",
    color: "#2563eb",
    brandId: null, // CASE B
    masterCampaignId: "master-b",
    userId: "creator-1",
    defaultHashtags: "#seed",
    dailyVideos: 2,
    paymentPerVideo: 10,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmMinViews: null,
    notes: null,
  };
}

interface JoinResponse {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}

/**
 * Wire the fetch stub. `join` decides the POST /join outcome; a brand-strip
 * mirror on PATCH drops brand-controlled keys when the seeded replica has a
 * brandId (so the mock behaves like the real server strip).
 */
function installFetch(seed: Store | null, join: JoinResponse) {
  store = seed ? { ...seed } : {};
  calls = [];
  const BRAND_KEYS = [
    "name",
    "color",
    "description",
    "defaultHashtags",
    "dailyVideos",
    "paymentPerVideo",
    "basePayMinViews",
    "viewBonuses",
    "viewBonusMode",
    "cpmRate",
    "cpmViewUnit",
    "cpmCapViews",
    "cpmMinViews",
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      const res = (b: unknown, status = 200, ok = true) =>
        ({ ok, status, json: async () => b }) as Response;

      if (url.includes("/join") && method === "POST") {
        return res(join.body, join.status, join.ok);
      }
      if (url === `/api/campaigns/${store.id}` && method === "GET") {
        return res({ ...store });
      }
      if (url === `/api/campaigns/${store.id}` && method === "PATCH") {
        // Server-side brand strip mirror: a brand replica ignores brand-owned
        // keys, so a would-be pay/hashtag write is a silent no-op.
        const incoming: Record<string, unknown> = { ...body };
        if (store.brandId) {
          for (const k of BRAND_KEYS) delete incoming[k];
        }
        store = { ...store, ...incoming };
        return res({ ...store });
      }
      return res({});
    }) as unknown as typeof fetch,
  );
}

function setMaster(id: string) {
  window.history.replaceState({}, "", `/campaigns/join?master=${id}`);
}

beforeEach(() => {
  vi.restoreAllMocks();
  pushSpy.mockReset();
});

const CREATED = (id: string): JoinResponse => ({
  ok: true,
  status: 201,
  body: { message: "Joined", campaignId: id },
});

describe("JoinCampaignWizard · CASE A brand replica (read-only 2-4)", () => {
  it("prefills + locks hashtags/limit/pay, keeps notes editable, and issues NO brand-field PATCH", async () => {
    setMaster("master-a");
    installFetch(brandReplica(), CREATED("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Step 2 — hashtags: prefilled AND disabled, with a "set by the brand" note.
    await screen.findByRole("heading", { name: /default hashtags/i });
    const tags = screen.getByLabelText(/hashtags/i) as HTMLInputElement;
    expect(tags.value).toBe("#brand #fixed"); // T5 prefill
    expect(tags).toBeDisabled(); // T2 read-only
    // The "Set by the brand" PILL (exact text — the step's sub-copy sentence
    // also contains the phrase, so match the pill precisely).
    expect(screen.getByText("Set by the brand")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 3 — daily limit: prefilled to 4, steppers disabled.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("4 videos per day")).toBeInTheDocument(); // prefill
    expect(
      screen.getByRole("button", { name: /increase daily videos/i }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /decrease daily videos/i }),
    ).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 4 — pay: base rate prefilled to 25 and disabled (brand-controlled).
    await screen.findByRole("heading", { name: /pay structure/i });
    const basePay = screen.getByLabelText(/base pay per video/i) as HTMLInputElement;
    expect(basePay.value).toBe("25"); // prefill
    expect(basePay).toBeDisabled(); // read-only fieldset

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 5 — accounts (stub) → Step 6 review.
    await screen.findByText("accounts-continue");
    await user.click(screen.getByText("accounts-continue"));

    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText("#brand")).toBeInTheDocument();
    expect(screen.getByText("#fixed")).toBeInTheDocument();
    expect(screen.getByText("4 videos / day")).toBeInTheDocument();
    expect(screen.getByText("$25/video · min 1K views")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /go to campaign/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1");

    // THE money/authz rail: walking a brand replica issued ZERO PATCHes — no
    // pay, hashtags, limit, name, or color ever left the client (belt). The
    // server strip is the backstop, mirrored above.
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
    // And the seed GET happened exactly once against the replica.
    expect(
      calls.filter(
        (c) => c.url === "/api/campaigns/replica-1" && c.method === "GET",
      ),
    ).toHaveLength(1);
  });

  it("notes stay editable on a brand replica — a notes edit PATCHes ONLY notes", async () => {
    setMaster("master-a");
    installFetch(brandReplica(), CREATED("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Jump to review: hashtags → limit → pay → accounts.
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByText("accounts-continue");
    await user.click(screen.getByText("accounts-continue"));

    await screen.findByRole("heading", { name: /review & finish/i });
    await user.type(
      screen.getByLabelText(/personal notes/i),
      "remember to post mornings",
    );
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() => expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1"));

    const patches = calls.filter((c) => c.method === "PATCH");
    expect(patches).toHaveLength(1);
    expect(patches[0].body).toEqual({ notes: "remember to post mornings" });
    // The persisted replica kept its brand pay untouched.
    expect(store.paymentPerVideo).toBe(25);
    expect(store.defaultHashtags).toBe("#brand #fixed");
    expect(store.notes).toBe("remember to post mornings");
  });
});

describe("JoinCampaignWizard · CASE B standalone replica (all editable)", () => {
  it("prefills every step and persists edits to hashtags/limit/pay exactly", async () => {
    setMaster("master-b");
    installFetch(standaloneReplica(), CREATED("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Step 2 — hashtags: prefilled AND editable.
    await screen.findByRole("heading", { name: /default hashtags/i });
    const tags = screen.getByLabelText(/hashtags/i) as HTMLInputElement;
    expect(tags.value).toBe("#seed"); // prefill
    expect(tags).not.toBeDisabled();
    expect(screen.queryByText("Set by the brand")).not.toBeInTheDocument();
    await user.clear(tags);
    await user.type(tags, "#seed #more");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 3 — daily limit: prefilled to 2, editable → 3.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("2 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /increase daily videos/i }));
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 4 — pay: base rate prefilled to 10, editable → 20.
    await screen.findByRole("heading", { name: /pay structure/i });
    const basePay = screen.getByLabelText(/base pay per video/i) as HTMLInputElement;
    expect(basePay.value).toBe("10"); // prefill
    expect(basePay).not.toBeDisabled();
    await user.clear(basePay);
    await user.type(basePay, "20");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 5 accounts → Step 6 review reflects the edits.
    await screen.findByText("accounts-continue");
    await user.click(screen.getByText("accounts-continue"));
    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText("#more")).toBeInTheDocument();
    expect(screen.getByText("3 videos / day")).toBeInTheDocument();
    expect(screen.getByText("$20/video")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /go to campaign/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-2");

    // The replica persisted the exact edits (standalone = creator-owned).
    expect(store.defaultHashtags).toBe("#seed #more");
    expect(store.dailyVideos).toBe(3);
    expect(store.paymentPerVideo).toBe(20);
  });
});

describe("JoinCampaignWizard · entry response handling (no wizard on failure)", () => {
  it("T6 PLAN_CAP: 403 upgradeRequired → capped screen, no wizard, no seed GET", async () => {
    setMaster("master-a");
    installFetch(null, {
      ok: false,
      status: 403,
      body: { error: "Campaign limit reached.", upgradeRequired: true },
    });
    render(<JoinCampaignWizardPage />);

    await screen.findByText(/campaign limit reached/i);
    expect(screen.getByRole("button", { name: /upgrade plan/i })).toBeInTheDocument();
    // No wizard step rendered, and we never GET a campaign (nothing was created).
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    expect(
      calls.filter((c) => c.method === "GET" && c.url.startsWith("/api/campaigns/")),
    ).toHaveLength(0);
  });

  it("T7 NAME_CONFLICT: 409 → inline error, wizard does NOT open", async () => {
    setMaster("master-a");
    installFetch(null, {
      ok: false,
      status: 409,
      body: {
        error:
          "You already have a campaign with this name linked to another brand.",
      },
    });
    render(<JoinCampaignWizardPage />);

    await screen.findByText(/couldn't join/i);
    expect(
      screen.getByText(/already have a campaign with this name/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
  });

  it("T10 NOT_CREATOR: 403 without upgradeRequired → creator-required screen, no wizard", async () => {
    setMaster("master-a");
    installFetch(null, {
      ok: false,
      status: 403,
      body: { error: "Only creator accounts can join a brand campaign." },
    });
    render(<JoinCampaignWizardPage />);

    await screen.findByText(/creator account required/i);
    expect(
      screen.getByText(/only creator accounts can join/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
  });
});
