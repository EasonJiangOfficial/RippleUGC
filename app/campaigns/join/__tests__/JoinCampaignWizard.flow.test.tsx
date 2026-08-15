// @vitest-environment jsdom
/**
 * End-to-end driver behaviour for the JOIN wizard (app/campaigns/join/page.tsx)
 * under COMMIT-AT-FINISH (Resolution B).
 *
 * The owner contract this pins:
 *   - ENTRY previews the master READ-ONLY (GET /api/campaigns/joinable/[master])
 *     and performs ZERO writes: no POST /join, no create, until FINISH. Abandoning
 *     at any step leaves zero residue (nothing exists yet).
 *   - Every editable step "saves" into CLIENT-HELD state only — NO network call
 *     mid-wizard. The ONE commit is the finish POST /api/campaigns/joinable/
 *     [master]/join, whose body carries the joiner's accumulated edits.
 *   - CASE A (brand replica): step 1 (name & color) SKIPPED; steps 2-4 (hashtags
 *     / limit / pay) render READ-ONLY, prefilled; the finish POST carries NO
 *     brand-controlled fields (belt) — even a tampered seed name never reaches it.
 *   - CASE B (standalone): step 1 renders + is editable; every later step is
 *     editable + prefilled; the finish POST body carries the exact edits.
 *   - entry failures BEFORE the wizard opens: preview 403 → creator-required
 *     screen; preview 404 → inline error. FINISH plan-cap → capped screen.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PREVIEW_LOAD_TIMEOUT_MS } from "@/components/campaigns/wizard/join-wizard-core";
import { BOOSTED_CAMPAIGN_CREDITS_PER_MONTH } from "@/lib/plan/boosted-campaigns";
import { PREMIUM_POST_CREDITS } from "@/lib/plan/max-benefits";
import { PLAN_RAILS_SUMMARY } from "@/lib/plan-features";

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

import JoinCampaignWizardPage from "@/app/campaigns/join/page";

interface Resp {
  ok: boolean;
  status: number;
  body: Record<string, unknown> | null;
}
let calls: { url: string; method: string; body?: Record<string, unknown> }[];

/** Brand master preview (CASE A) — brandId set → steps 2-4 read-only. */
function brandPreview(): Resp {
  return {
    ok: true,
    status: 200,
    body: {
      id: "master-a",
      name: "Acme Open",
      color: "#111111",
      brandId: "brand-7", // CASE A
      description: "desc",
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
    },
  };
}

/** Standalone master preview (CASE B) — brandId null → everything editable. */
function standalonePreview(): Resp {
  return {
    ok: true,
    status: 200,
    body: {
      id: "master-b",
      name: "Solo Run",
      color: "#2563eb",
      brandId: null, // CASE B
      description: "desc",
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
    },
  };
}

/**
 * COMMUNITY-org master preview (CASE B) — brandId SET but the server-computed
 * `brandSponsored` is false, so every step is editable exactly like a standalone
 * master. This is the reported "daily video limit stuck at 2" case: the joiner
 * must be able to raise the master's dailyVideos (2) to their own value.
 */
function communityPreview(): Resp {
  return {
    ok: true,
    status: 200,
    body: {
      id: "master-c",
      name: "Community Run",
      color: "#2563eb",
      brandId: "community-org-1", // carries a brandId…
      brandSponsored: false, // …but is NOT brand-sponsored → editable
      description: "desc",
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
    },
  };
}

const FINISH_OK = (id: string): Resp => ({
  ok: true,
  status: 201,
  body: { message: "Joined", campaignId: id },
});

/**
 * Wire the fetch stub: GET /api/campaigns/joinable/<master> → preview; POST
 * .../join → finish. Records every call so the test can assert what (if
 * anything) was written and when.
 */
function installFetch(
  preview: Resp,
  finish: Resp,
  /**
   * What GET /api/accounts returns for step 5. Defaults to `{}` (the historic
   * stub — parseAccounts treats a non-array as "no accounts"). Pass rows to
   * exercise the account PICKER: /api/accounts is the creator's ENTIRE account
   * list, so each row carries the campaign it is already bound to.
   */
  accounts?: unknown,
  /**
   * When set, `/api/credits/balance` reports this plan so FulfilmentChoice
   * can resolve real eligibility, and `POST /api/campaigns/<id>/boost`
   * succeeds — the pair a BOOSTED-path test needs. Omit for tests that only
   * ever choose Normal.
   */
  creditsPlan?: "PRO" | "MAX" | "LITE",
) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      const mk = (r: Resp) =>
        ({ ok: r.ok, status: r.status, json: async () => r.body }) as Response;
      if (url.endsWith("/boost") && method === "POST") {
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
      }
      if (url.includes("/join") && method === "POST") return mk(finish);
      if (method === "GET" && url.includes("/api/campaigns/joinable/")) {
        return mk(preview);
      }
      if (
        method === "GET" &&
        url.startsWith("/api/accounts") &&
        accounts !== undefined
      ) {
        return { ok: true, status: 200, json: async () => accounts } as Response;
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
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch,
  );
}

function setMaster(id: string) {
  window.history.replaceState({}, "", `/campaigns/join?master=${id}`);
}

// The COMMIT is the POST to /join. Step 5 (inline connect) fires ACCOUNT-LEVEL
// POSTs (/api/accounts/sync-from-pfm) that create no campaign and are not the
// commit — the "zero writes until finish" invariant is specifically about the
// join commit, so scope the assertion to it.
const joinPostCalls = () =>
  calls.filter((c) => c.method === "POST" && c.url.includes("/join"));
const previewGets = () =>
  calls.filter(
    (c) => c.method === "GET" && c.url.includes("/api/campaigns/joinable/"),
  );

beforeEach(() => {
  vi.restoreAllMocks();
  pushSpy.mockReset();
  // The inline-connect step persists wizard state to sessionStorage keyed by
  // master id — clear it between tests so a prior test's snapshot can't restore
  // a later step over a fresh mount (test isolation, not a production concern:
  // real sessionStorage is tab-scoped).
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("JoinCampaignWizard · entry is a read-only preview (ZERO writes)", () => {
  it("opens on the preview, issues exactly ONE preview GET and ZERO writes before finish", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(previewGets()).toHaveLength(1);
    // The preview was a GET, not a POST — nothing was written at entry.
    expect(joinPostCalls()).toHaveLength(0);
    // The preview hit the master id (the finish-commit target), not a replica.
    expect(previewGets()[0].url).toContain("master-a");
  });

  it("(b) ABANDON — walking to review then exiting writes NOTHING (no POST /join at any step)", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(joinPostCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /continue/i })); // → limit
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(joinPostCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /continue/i })); // → pay
    await screen.findByRole("heading", { name: /pay structure/i });
    expect(joinPostCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /continue/i })); // → connect-later
    await screen.findByRole("heading", { name: /connect accounts/i });
    expect(joinPostCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /continue/i })); // → review
    await screen.findByRole("heading", { name: /review & finish/i });

    // Reached the LAST step without a single write. Now ABANDON via Cancel
    // (the shell's exit button is labelled "Back to campaigns").
    expect(joinPostCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /back to campaigns/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
    // Still zero writes — abandoning left zero residue.
    expect(joinPostCalls()).toHaveLength(0);
  });
});

describe("JoinCampaignWizard · CASE A brand replica (read-only 2-4, commit at finish)", () => {
  it("prefills + locks hashtags/limit/pay, skips step 1, and the finish POST carries NO brand fields", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Step 2 — hashtags: prefilled AND disabled; step 1 (name) NEVER renders.
    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(
      screen.queryByRole("heading", { name: /name & color/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/campaign name/i)).not.toBeInTheDocument();
    const tags = screen.getByLabelText(/hashtags/i) as HTMLInputElement;
    expect(tags.value).toBe("#brand #fixed");
    expect(tags).toBeDisabled();
    expect(screen.getByText("Set by the brand")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 3 — daily limit prefilled to 4, steppers disabled, and the read-only
    // indicator is visible (regression: the prod bug showed a bare, silently-dead
    // stepper — a brand replica must SAY the limit is brand-set).
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("4 videos per day")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /increase daily videos/i }),
    ).toBeDisabled();
    expect(screen.getByText("Set by the brand")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 4 — pay base rate prefilled to 25 and disabled.
    await screen.findByRole("heading", { name: /pay structure/i });
    const basePay = screen.getByLabelText(/base pay per video/i) as HTMLInputElement;
    expect(basePay.value).toBe("25");
    expect(basePay).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 5 — connect-later (informational, no OAuth) → Step 6 review.
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));

    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText("$25/video · min 1K views")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));
    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1"),
    );

    // THE money/authz rail: exactly ONE commit POST, and its body carried NO
    // brand-controlled field (the read-only steps never wrote to client state).
    const posts = joinPostCalls();
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain("master-a");
    const sent = posts[0].body ?? {};
    for (const k of [
      "name",
      "color",
      "paymentPerVideo",
      "basePayMinViews",
      "defaultHashtags",
      "dailyVideos",
    ]) {
      expect(k in sent).toBe(false);
    }
  });

  it("notes stay editable on a brand replica — the finish POST carries ONLY notes", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));

    await screen.findByRole("heading", { name: /review & finish/i });
    await user.type(
      screen.getByLabelText(/personal notes/i),
      "remember to post mornings",
    );
    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1"),
    );
    const posts = joinPostCalls();
    expect(posts).toHaveLength(1);
    // Brand replica with zero inline connects and zero picked accounts → ONLY
    // notes plus the two (empty) attach hints. No brand-controlled field leaks.
    expect(posts[0].body).toEqual({
      notes: "remember to post mornings",
      connectedPlatforms: [],
      connectedAccountIds: [],
    });
  });

  it("NEGATIVE — a tampered seed name never reaches the finish POST (step 1 gated on brandId)", async () => {
    setMaster("master-a");
    const tampered = brandPreview();
    tampered.body!.name = "<script>alert(document.cookie)</script>";
    installFetch(tampered, FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(
      screen.queryByRole("heading", { name: /name & color/i }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.type(screen.getByLabelText(/personal notes/i), "note");
    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1"),
    );
    const posts = joinPostCalls();
    expect(posts).toHaveLength(1);
    expect("name" in (posts[0].body ?? {})).toBe(false);
    expect(posts[0].body).toEqual({
      notes: "note",
      connectedPlatforms: [],
      connectedAccountIds: [],
    });
  });
});

describe("JoinCampaignWizard · CASE B standalone replica (all editable, commit at finish)", () => {
  it("prefills every step incl step 1, and the finish POST carries the exact edits", async () => {
    setMaster("master-b");
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Step 1 — name & color prefilled, editable.
    await screen.findByRole("heading", { name: /name & color/i });
    const nameInput = screen.getByLabelText(/campaign name/i) as HTMLInputElement;
    expect(nameInput.value).toBe("Solo Run");
    await user.clear(nameInput);
    await user.type(nameInput, "My Own Run");
    await user.click(screen.getByRole("button", { name: /use color #10b981/i }));
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 2 — hashtags prefilled + editable.
    await screen.findByRole("heading", { name: /default hashtags/i });
    const tags = screen.getByLabelText(/hashtags/i) as HTMLInputElement;
    expect(tags.value).toBe("#seed");
    expect(tags).not.toBeDisabled();
    expect(screen.queryByText("Set by the brand")).not.toBeInTheDocument();
    await user.clear(tags);
    await user.type(tags, "#seed #more");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 3 — daily limit prefilled to 2, editable → 3.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("2 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /increase daily videos/i }));
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 4 — pay prefilled to 10, editable → 20.
    await screen.findByRole("heading", { name: /pay structure/i });
    const basePay = screen.getByLabelText(/base pay per video/i) as HTMLInputElement;
    expect(basePay.value).toBe("10");
    expect(basePay).not.toBeDisabled();
    await user.clear(basePay);
    await user.type(basePay, "20");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 5 connect-later → Step 6 review reflects the edits.
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText("My Own Run")).toBeInTheDocument();
    expect(screen.getByText("#more")).toBeInTheDocument();
    expect(screen.getByText("3 videos / day")).toBeInTheDocument();
    expect(screen.getByText("$20/video")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));
    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-2"),
    );

    // Exactly ONE commit POST; its body carries the exact edits.
    const posts = joinPostCalls();
    expect(posts).toHaveLength(1);
    const sent = posts[0].body ?? {};
    expect(sent.name).toBe("My Own Run");
    expect(sent.color).toBe("#10b981");
    expect(sent.defaultHashtags).toBe("#seed #more");
    expect(sent.dailyVideos).toBe(3);
    expect(sent.paymentPerVideo).toBe(20);
  });

  it("NEGATIVE — clearing the name blocks Continue on step 1 and never opens step 2 or writes", async () => {
    setMaster("master-b");
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /name & color/i });
    await user.clear(screen.getByLabelText(/campaign name/i));
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    expect(joinPostCalls()).toHaveLength(0);
  });
});

describe("JoinCampaignWizard · step-4 pay lanes are locked ONLY when a brand really set them", () => {
  // INVERTED GUARD (owner report 2026-08: "there are two options that are
  // locked and only set by campaign, which doesn't even make sense because
  // these are open campaigns. There are no brands controlling them").
  //
  // This block used to assert the counting / retainer / flat-rate lanes were
  // frozen on EVERY join, standalone included, because finishSchema + JoinEdits
  // did not declare those keys and an editable control would have dropped the
  // joiner's money input in zod's unknown-key strip. That was a SCHEMA
  // limitation wearing a "Set by the campaign" chip. The commit now accepts all
  // six fields for a NOT-sponsored master, so the assertion is inverted: open /
  // community masters are EDITABLE and their values REACH the commit, while a
  // brand-SPONSORED master stays frozen and reaches the commit with nothing.
  const stack2Body = {
    viewAggregationMode: "COMBINED",
    viewFreezeDays: 30,
    retainerEnabled: true,
    retainerAmount: 250,
    flatRateEnabled: true,
    flatRateAmount: 400,
  };
  /** CASE B — standalone (brandId null): nobody set these numbers. */
  const openStack2Preview = (): Resp => ({
    ok: true,
    status: 200,
    body: { ...standalonePreview().body, ...stack2Body },
  });
  /** CASE A — brand-sponsored (brandId set, no flag → fails closed to locked). */
  const brandStack2Preview = (): Resp => ({
    ok: true,
    status: 200,
    body: { ...brandPreview().body, ...stack2Body },
  });

  /** CASE B starts on step 1 (name & color). */
  async function walkToPay(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByRole("heading", { name: /name & color/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
  }

  /** CASE A skips step 1 — the wizard opens straight onto hashtags. */
  async function walkToPayBrand(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
  }

  async function finishFromPay(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));
  }

  it("OPEN master: the three lanes are EDITABLE, prefilled with the master's real values, and carry NO 'Set by the campaign' chip", async () => {
    setMaster("master-b");
    installFetch(openStack2Preview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await walkToPay(user);

    // Still seeded from the master (the preview sends the real numbers) …
    expect(
      (screen.getByLabelText("Retainer amount") as HTMLInputElement).value,
    ).toBe("250");
    expect(
      (screen.getByLabelText("Flat rate amount") as HTMLInputElement).value,
    ).toBe("400");
    expect((screen.getByLabelText("View freeze days") as HTMLInputElement).value).toBe(
      "30",
    );
    expect(
      screen.getByRole("button", { name: "Combine platforms" }),
    ).toHaveAttribute("aria-pressed", "true");

    // … but NOT frozen, and not attributed to a brand that does not exist.
    expect(screen.getByRole("button", { name: "Retainer" })).not.toBeDisabled();
    expect(screen.getByLabelText("Retainer amount")).not.toBeDisabled();
    expect(screen.getByLabelText("View freeze days")).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Flat rate" })).not.toBeDisabled();
    expect(screen.getByLabelText("Flat rate amount")).not.toBeDisabled();
    expect(screen.queryByText("Set by the campaign")).not.toBeInTheDocument();
  });

  it("OPEN master: the joiner's own flat rate + counting edits REACH the finish POST", async () => {
    setMaster("master-b");
    installFetch(openStack2Preview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await walkToPay(user);

    const flat = screen.getByLabelText("Flat rate amount") as HTMLInputElement;
    await user.clear(flat);
    await user.type(flat, "500");
    const freeze = screen.getByLabelText("View freeze days") as HTMLInputElement;
    await user.clear(freeze);
    await user.type(freeze, "21");
    await finishFromPay(user);

    await waitFor(() => expect(joinPostCalls()).toHaveLength(1));
    const sent = joinPostCalls()[0].body ?? {};
    expect(sent.flatRateEnabled).toBe(true);
    expect(sent.flatRateAmount).toBe(500);
    expect(sent.viewFreezeDays).toBe(21);
    expect(sent.viewAggregationMode).toBe("COMBINED");
    expect(sent.retainerEnabled).toBe(true);
    expect(sent.retainerAmount).toBe(250);
  });

  it("BRAND-SPONSORED master: the three lanes are STILL frozen and labelled 'Set by the campaign'", async () => {
    setMaster("master-a");
    installFetch(brandStack2Preview(), FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await walkToPayBrand(user);

    expect(screen.getByRole("button", { name: "Retainer" })).toBeDisabled();
    expect(screen.getByLabelText("Retainer amount")).toBeDisabled();
    expect(screen.getByLabelText("View freeze days")).toBeDisabled();
    // The one-time flat rate is the lane that matters most here: it is a
    // payment that can only ever be made once, and the brand committed to it.
    expect(screen.getByRole("button", { name: "Flat rate" })).toBeDisabled();
    expect(screen.getByLabelText("Flat rate amount")).toBeDisabled();
    expect(screen.getAllByText("Set by the campaign")).toHaveLength(3);
  });

  it("BRAND-SPONSORED master: the finish POST carries NONE of the six pay-lane fields", async () => {
    setMaster("master-a");
    installFetch(brandStack2Preview(), FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await walkToPayBrand(user);
    await finishFromPay(user);

    await waitFor(() => expect(joinPostCalls()).toHaveLength(1));
    const sent = joinPostCalls()[0].body ?? {};
    for (const key of [
      "viewAggregationMode",
      "viewFreezeDays",
      "retainerEnabled",
      "retainerAmount",
      "flatRateEnabled",
      "flatRateAmount",
    ]) {
      expect(key in sent).toBe(false);
    }
  });
});


describe("JoinCampaignWizard · COMMUNITY-org master (brandId set, NOT sponsored → editable)", () => {
  it("daily limit is EDITABLE for a community master: + raises 2 → 3, no 'Set by the brand', and the finish POST carries dailyVideos:3", async () => {
    setMaster("master-c");
    installFetch(communityPreview(), FINISH_OK("replica-3"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Step 1 (name & color) renders + is editable — a community master is CASE B,
    // exactly like a standalone one (NOT skipped as a brand replica would be).
    await screen.findByRole("heading", { name: /name & color/i });
    expect(screen.getByLabelText(/campaign name/i)).not.toBeDisabled();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 2 (hashtags) editable, no brand indicator.
    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(screen.getByLabelText(/hashtags/i)).not.toBeDisabled();
    expect(screen.queryByText("Set by the brand")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 3 (daily limit) — THE reported bug: prefilled to the master's 2, the
    // stepper is NOT disabled, and + raises it to 3. No "Set by the brand" pill.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("2 videos per day")).toBeInTheDocument();
    expect(screen.queryByText("Set by the brand")).not.toBeInTheDocument();
    const inc = screen.getByRole("button", { name: /increase daily videos/i });
    expect(inc).not.toBeDisabled();
    await user.click(inc);
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Walk the rest to finish.
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-3"),
    );

    // The ONE commit POST carries the joiner's raised daily limit — the community
    // joiner controls their own dailyVideos (no longer stuck at the master's 2).
    const posts = joinPostCalls();
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain("master-c");
    expect(posts[0].body?.dailyVideos).toBe(3);
  });

  it("daily limit stepper cap is unified at 30 (raised from 10) — + stops incrementing past 30", async () => {
    setMaster("master-c");
    installFetch(communityPreview(), FINISH_OK("replica-3"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /name & color/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Prefilled to the master's 2 — click + 28 times to reach the cap (30).
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("2 videos per day")).toBeInTheDocument();
    const inc = screen.getByRole("button", { name: /increase daily videos/i });
    for (let i = 0; i < 28; i++) {
      await user.click(inc);
    }
    expect(screen.getByText("30 videos per day")).toBeInTheDocument();

    // One more click must NOT push past 30 (regression guard for the old
    // MAX_DAILY_VIDEOS = 10 cap) — the button disables at the ceiling.
    expect(inc).toBeDisabled();
  });
});

describe("JoinCampaignWizard · inline connect (step 5) round-trip + auto-attach", () => {
  const PERSIST_KEY = (m: string) => `ripple-join-wizard-connect:${m}`;

  it("restores step 5 + connected platforms from persistence and carries them in the finish body", async () => {
    setMaster("master-b");
    // Simulate the pre-OAuth-redirect snapshot: the joiner reached step 5 and
    // had already connected Instagram before a same-tab OAuth round-trip.
    window.sessionStorage.setItem(
      PERSIST_KEY("master-b"),
      JSON.stringify({ step: 5, edits: {}, connectedPlatforms: ["instagram"] }),
    );
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Restored directly onto the connect step (not step 1) — the round-trip did
    // not lose progress.
    await screen.findByRole("heading", { name: /connect accounts/i });
    expect(
      screen.queryByRole("heading", { name: /name & color/i }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-2"),
    );
    const posts = joinPostCalls();
    expect(posts).toHaveLength(1);
    // The restored connected platform rides the finish body (the auto-attach hint).
    expect(posts[0].body?.connectedPlatforms).toEqual(["instagram"]);
    // Persistence is cleared after a successful commit.
    expect(window.sessionStorage.getItem(PERSIST_KEY("master-b"))).toBeNull();
  });

  it("surfaces a finish-time bound-elsewhere outcome on the campaign redirect via be_* params", async () => {
    setMaster("master-b");
    window.sessionStorage.setItem(
      PERSIST_KEY("master-b"),
      JSON.stringify({ step: 5, edits: {}, connectedPlatforms: ["instagram"] }),
    );
    installFetch(standalonePreview(), {
      ok: true,
      status: 201,
      body: {
        message: "Joined",
        campaignId: "replica-2",
        boundElsewhere: [
          {
            platform: "INSTAGRAM",
            campaignId: "camp-A",
            campaignName: "Campaign A",
            reason: "bound_elsewhere",
          },
        ],
      },
    });
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    // The join SUCCEEDED (redirected to the campaign) and the bound-elsewhere
    // outcome rides the shared be_* channel so the campaign page surfaces it.
    await waitFor(() => expect(pushSpy).toHaveBeenCalledTimes(1));
    const dest = pushSpy.mock.calls[0][0] as string;
    expect(dest).toContain("/campaigns/replica-2");
    expect(dest).toContain("be_platform=INSTAGRAM");
    expect(dest).toContain("be_campaignId=camp-A");
    expect(dest).toContain("be_reason=bound_elsewhere");
  });

  it("a ?success=<platform> return forces the connect step and records the platform", async () => {
    // Same-tab OAuth success return: no prior snapshot, only the success param.
    window.history.replaceState(
      {},
      "",
      "/campaigns/join?master=master-b&success=tiktok",
    );
    // The ?success return kicks the post-connect poll; return the just-connected
    // account AFTER the poll's baseline snapshot so it resolves on the first
    // iteration (no 30s idle poll) rather than the empty default.
    calls = [];
    let accountsCallCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, body });
        const mk = (r: Resp) =>
          ({ ok: r.ok, status: r.status, json: async () => r.body }) as Response;
        if (url.includes("/join") && method === "POST")
          return mk(FINISH_OK("replica-2"));
        if (method === "GET" && url.includes("/api/campaigns/joinable/"))
          return mk(standalonePreview());
        if (method === "GET" && url === "/api/accounts") {
          accountsCallCount += 1;
          // The mount reconcile refresh + the poll's baseline snapshot are both
          // empty; the row is revealed only from the poll's first loop refresh
          // (3rd call on), so `done` fires without burning the idle poll budget.
          const rows =
            accountsCallCount <= 2
              ? []
              : [{ id: "tt-1", platform: "TIKTOK", username: "me" }];
          return mk({ ok: true, status: 200, body: rows as never });
        }
        return mk({ ok: true, status: 200, body: {} });
      }) as unknown as typeof fetch,
    );
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Forced onto the connect step by the success return (not step 1).
    await screen.findByRole("heading", { name: /connect accounts/i });
    // The one-shot ?success param is scrubbed from the URL.
    expect(window.location.search).not.toContain("success=");

    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() => expect(pushSpy).toHaveBeenCalledTimes(1));
    const posts = joinPostCalls();
    expect(posts[0].body?.connectedPlatforms).toEqual(["tiktok"]);
  });

  it("a same-tab ?error=post_for_me_failed&detail=&platform= return renders the PLATFORM-AWARE copy (not the generic fallback), and scrubs all three params", async () => {
    // The Post-For-Me callback's failure redirect appends detail= and
    // platform= alongside error= (app/api/oauth/post-for-me/callback/route.ts)
    // so a same-tab (mobile / popup-blocked) failure return gets the SAME
    // platform-aware copy the desktop-popup path renders — here, the Facebook
    // missing-Page explanation — instead of the generic "didn't complete" text.
    window.history.replaceState(
      {},
      "",
      "/campaigns/join?master=master-b&error=post_for_me_failed&detail=no_valid_accounts&platform=facebook",
    );
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    render(<JoinCampaignWizardPage />);

    // Forced onto the connect step by the error return (mirrors ?success=).
    await screen.findByRole("heading", { name: /connect accounts/i });
    expect(
      await screen.findByText(/connectable Facebook Page/i),
    ).toBeInTheDocument();
    // The generic fallback must NOT be what rendered.
    expect(
      screen.queryByText(/^That connection didn't complete/i),
    ).not.toBeInTheDocument();

    // The one-shot ?error / ?detail / ?platform params are all scrubbed.
    expect(window.location.search).not.toContain("error=");
    expect(window.location.search).not.toContain("detail=");
    expect(window.location.search).not.toContain("platform=");
    // The master param survives the scrub.
    expect(window.location.search).toContain("master=master-b");
  });
});

describe("JoinCampaignWizard · entry + finish failures", () => {
  it("preview 403 → creator-required screen, no wizard, and NO commit POST", async () => {
    setMaster("master-a");
    installFetch(
      { ok: false, status: 403, body: { error: "Only creator accounts can join a brand campaign." } },
      FINISH_OK("x"),
    );
    render(<JoinCampaignWizardPage />);

    await screen.findByText(/creator account required/i);
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    expect(joinPostCalls()).toHaveLength(0);
  });

  it("preview 404 → inline error, wizard does NOT open, NO commit POST", async () => {
    setMaster("master-a");
    installFetch(
      { ok: false, status: 404, body: { error: "This campaign is not open for joining." } },
      FINISH_OK("x"),
    );
    render(<JoinCampaignWizardPage />);

    await screen.findByText(/couldn't join/i);
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    expect(joinPostCalls()).toHaveLength(0);
  });

  // Owner report 2026-08-14: joining a campaign hung on "Loading the
  // campaign…" forever, no error, no way out. Root cause: the preview fetch
  // had no timeout, and any throw outside the narrow try/catch left `phase`
  // stuck at "loading". These two tests pin the fix: a fetch that REJECTS (or
  // hangs past the timeout budget) must reach a real ERROR state — never an
  // eternal spinner — and Retry must recover.
  it("preview fetch REJECTS (network failure) → reaches an ERROR state (never stuck on the spinner), and Retry recovers", async () => {
    setMaster("master-a");
    let previewCallCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        if (method === "GET" && url.includes("/api/campaigns/joinable/")) {
          previewCallCount += 1;
          if (previewCallCount === 1) {
            throw new TypeError("Failed to fetch");
          }
          const preview = brandPreview();
          return {
            ok: preview.ok,
            status: preview.status,
            json: async () => preview.body,
          } as Response;
        }
        return { ok: true, status: 200, json: async () => ({}) } as Response;
      }) as unknown as typeof fetch,
    );
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Reaches a real error state — never the eternal "Loading the campaign…" spinner.
    await screen.findByText(/couldn't join/i);
    expect(screen.queryByText(/loading the campaign/i)).not.toBeInTheDocument();
    expect(screen.getByText(/couldn't reach the server/i)).toBeInTheDocument();

    // Retry re-issues the preview fetch; the second attempt succeeds and opens the wizard.
    await user.click(screen.getByRole("button", { name: /^retry$/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(previewCallCount).toBe(2);
  });

  it("preview fetch that HANGS (never resolves, never rejects) times out into an ERROR state instead of an eternal spinner", async () => {
    setMaster("master-a");
    vi.useFakeTimers();
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn((_url: string, init?: RequestInit) => {
          // Simulates a stalled connection: the promise never settles unless
          // the AbortController's signal fires.
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }) as unknown as typeof fetch,
      );
      render(<JoinCampaignWizardPage />);

      // Still within budget — must still be showing the determinate wait state.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PREVIEW_LOAD_TIMEOUT_MS - 1000);
      });
      expect(screen.getByText(/loading the campaign/i)).toBeInTheDocument();

      // Crossing the timeout budget aborts the hung fetch and reaches a terminal error.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(
        screen.getByText(/timed out waiting for the campaign to load/i),
      ).toBeInTheDocument();
      expect(screen.queryByText(/loading the campaign/i)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("FINISH plan-cap (403 upgradeRequired) → capped screen after the commit attempt", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), {
      ok: false,
      status: 403,
      body: { error: "Campaign limit reached.", upgradeRequired: true },
    });
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Walk to review, then finish → the commit returns capped.
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await screen.findByText(/campaign limit reached/i);
    expect(
      screen.getByRole("button", { name: /upgrade plan/i }),
    ).toBeInTheDocument();
    // The commit was attempted exactly once; no redirect happened.
    expect(joinPostCalls()).toHaveLength(1);
    expect(pushSpy).not.toHaveBeenCalledWith(expect.stringContaining("/campaigns/"));
  });
});

/**
 * STEP 5 — THE ACCOUNT PICKER, END TO END (owner report 2026-08: "I tried to
 * add a new campaign and when I got to the connect account section, it loaded
 * accounts from other campaigns for some reason").
 *
 * The unit tests pin the card's states; this pins the CONTRACT the page owns —
 * that what the creator ticks is what the finish-commit is told to attach, and
 * that ticking nothing promises nothing.
 */
describe("JoinCampaignWizard · step 5 sends the accounts the joiner PICKED", () => {
  const ACCOUNTS = [
    { id: "ig-free", platform: "INSTAGRAM", username: "ripple_ugc", campaignId: null },
    {
      id: "ig-busy",
      platform: "INSTAGRAM",
      username: "eason.lifts",
      campaignId: "camp-1",
      campaign: { id: "camp-1", name: "Lifting Run" },
    },
  ];

  async function walkToConnect(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByRole("heading", { name: /name & color/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
  }

  it("the ticked account id rides in the finish POST as connectedAccountIds", async () => {
    setMaster("master-b");
    installFetch(standalonePreview(), FINISH_OK("replica-2"), ACCOUNTS);
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await walkToConnect(user);

    // The busy account is not even offerable — the commit would refuse to move
    // it, so only the free one is a control.
    await user.click(
      await screen.findByRole("checkbox", { name: /ripple_ugc/ }),
    );
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() => expect(joinPostCalls()).toHaveLength(1));
    const sent = joinPostCalls()[0].body ?? {};
    expect(sent.connectedAccountIds).toEqual(["ig-free"]);
    // The in-use account is never offered up to the commit.
    expect(sent.connectedAccountIds).not.toContain("ig-busy");
  });

  it("NEGATIVE — walking past step 5 without ticking anything promises NOTHING", async () => {
    setMaster("master-b");
    installFetch(standalonePreview(), FINISH_OK("replica-2"), ACCOUNTS);
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await walkToConnect(user);

    // The creator OWNS accounts, and the old card said "Connected" here purely
    // because of that. Nothing is claimed and nothing is sent.
    await screen.findByText("@ripple_ugc");
    expect(screen.queryByText("Attaches on finish")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() => expect(joinPostCalls()).toHaveLength(1));
    expect(joinPostCalls()[0].body?.connectedAccountIds).toEqual([]);
  });
});

/** Walk the minimal (CASE A, step 1 skipped) path from entry to Review. */
async function walkJoinToReview(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("heading", { name: /default hashtags/i });
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await screen.findByRole("heading", { name: /daily video limit/i });
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await screen.findByRole("heading", { name: /pay structure/i });
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await screen.findByRole("heading", { name: /connect accounts/i });
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await screen.findByRole("heading", { name: /review & finish/i });
}

describe("JoinCampaignWizard · normal vs boosted choice (owner, 2026-08-14)", () => {
  it("Finish is disabled until a fulfilment is chosen, and explains the two rails in the owner's exact words", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "PRO");
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await walkJoinToReview(user);

    expect(screen.getByRole("radio", { name: /normal: auto-posting/i })).not.toBeChecked();
    await waitFor(() =>
      expect(
        screen.getByRole("radio", { name: /boosted: auto-posting and auto-warmup/i }),
      ).not.toBeChecked(),
    );
    expect(screen.getByRole("button", { name: /go to campaign/i })).toBeDisabled();
    expect(screen.getByText(PLAN_RAILS_SUMMARY)).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /normal: auto-posting/i }));
    expect(screen.getByRole("button", { name: /go to campaign/i })).toBeEnabled();
  });

  it("the boosted price shown is read from the rate constants, not a hardcoded literal", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "PRO");
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await walkJoinToReview(user);

    const price = await screen.findByTestId("boosted-price");
    expect(price.textContent).toContain(String(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH));
    expect(price.textContent).toContain(
      `$${BOOSTED_CAMPAIGN_CREDITS_PER_MONTH.toFixed(2)}`,
    );
    expect(price.textContent).toContain(String(PREMIUM_POST_CREDITS));
    expect(price.textContent).toContain(`$${PREMIUM_POST_CREDITS.toFixed(2)}`);
  });

  it("choosing Boosted charges through POST /api/campaigns/[id]/boost after the join commits, then navigates", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "PRO");
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await walkJoinToReview(user);

    await screen.findByTestId("boosted-price");
    await user.click(
      screen.getByRole("radio", { name: /boosted: auto-posting and auto-warmup/i }),
    );
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1"),
    );
    const boostCalls = calls.filter(
      (c) => c.url === "/api/campaigns/replica-1/boost" && c.method === "POST",
    );
    expect(boostCalls).toHaveLength(1);
    // The join commit happened first — the boost targets the campaign that
    // already exists, never fired speculatively before it.
    expect(joinPostCalls()).toHaveLength(1);
  });

  it("a plan that cannot boost (LITE) shows why, and Boosted stays unselectable", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "LITE");
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await walkJoinToReview(user);

    expect(await screen.findByTestId("boosted-ineligible")).toBeInTheDocument();
    expect(
      screen.getByRole("radio", { name: /boosted: auto-posting and auto-warmup/i }),
    ).toBeDisabled();
  });
});
