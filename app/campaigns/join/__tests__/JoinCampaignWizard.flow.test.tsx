// @vitest-environment jsdom
/**
 * End-to-end driver behaviour for the JOIN wizard (app/campaigns/join/page.tsx)
 * under COMMIT-AT-FINISH (Resolution B).
 *
 * The owner contract this pins:
 *   - Step 1 is the normal-vs-boosted CHOICE (owner, 2026-08-14: "same with
 *     the create your campaign flow") — always shown, for BOTH cases, never
 *     skipped. The CHARGE still happens at Finish, through the ONE existing
 *     POST /api/campaigns/[id]/boost route, after the join itself commits.
 *   - ENTRY previews the master READ-ONLY (GET /api/campaigns/joinable/[master])
 *     and performs ZERO writes: no POST /join, no create, until FINISH. Abandoning
 *     at any step leaves zero residue (nothing exists yet).
 *   - Every editable step "saves" into CLIENT-HELD state only — NO network call
 *     mid-wizard. The ONE commit is the finish POST /api/campaigns/joinable/
 *     [master]/join, whose body carries the joiner's accumulated edits.
 *   - CASE A (brand replica): name & color SKIPPED; hashtags/limit/pay render
 *     READ-ONLY, prefilled; the finish POST carries NO brand-controlled fields
 *     (belt) — even a tampered seed name never reaches it.
 *   - CASE B (standalone): name & color renders + is editable; every later
 *     step is editable + prefilled; the finish POST body carries the exact edits.
 *   - entry failures BEFORE the wizard opens: preview 403 → creator-required
 *     screen; preview 404 → inline error. FINISH plan-cap → capped screen.
 *   - Back navigation preserves state (incl. the Step-1 choice, carried via the
 *     wizard-connect-persist snapshot so it survives any restore past Step 1),
 *     is absent on Step 1, and cannot cross the commit/charge boundary.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PREVIEW_LOAD_TIMEOUT_MS } from "@/components/campaigns/wizard/join-wizard-core";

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

/** Brand master preview (CASE A) — brandId set → hashtags/limit/pay read-only. */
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
   * What GET /api/accounts returns for the connect step. Defaults to `{}`
   * (the historic stub — parseAccounts treats a non-array as "no accounts").
   * Pass rows to exercise the account PICKER: /api/accounts is the creator's
   * ENTIRE account list, so each row carries the campaign it is already
   * bound to.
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
      if (url === "/api/campaigns/boost-quote" && method === "GET") return { ok: true, status: 200, json: async () => ({ available: true, eligible: true, chargeCredits: 0, recurringCredits: 0, blockedReason: null }) } as Response;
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

/** Step 1: pick a fulfilment value and Continue. Always the first screen now,
 *  for BOTH CASE A and CASE B — owner, 2026-08-14: "same with the create your
 *  campaign flow". */
async function chooseFulfilment(
  user: ReturnType<typeof userEvent.setup>,
  which: "normal" | "boosted" = "normal",
) {
  await screen.findByRole("heading", { name: /choose your UGC Deal type/i });
  // ⛳ SINCE 2026-08-26 THE JOIN WIZARD OFFERS BOTH (owner: *"you should be
  // able to choose normal vs boosted how else would it become boosted"*).
  await user.click(
    screen.getByRole(
      "radio",
      which === "boosted"
        ? { name: /boosted: posting and warm-up on real phones/i }
        : { name: /normal: non-phone posting/i },
    ),
  );
  await user.click(screen.getByRole("button", { name: /continue/i }));
}

// The COMMIT is the POST to /join. The connect step fires ACCOUNT-LEVEL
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
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await chooseFulfilment(user, "normal");

    await screen.findByRole("heading", { name: /default hashtags & @mentions/i });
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

    await chooseFulfilment(user, "normal");
    expect(joinPostCalls()).toHaveLength(0);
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
    await user.click(screen.getByRole("button", { name: /back to UGC deals/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
    // Still zero writes — abandoning left zero residue.
    expect(joinPostCalls()).toHaveLength(0);
  });
});

describe("JoinCampaignWizard · CASE A brand replica (read-only hashtags/limit/pay, commit at finish)", () => {
  it("prefills + locks hashtags/limit/pay, skips name & color, and the finish POST carries NO brand fields", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await chooseFulfilment(user, "normal");

    // Hashtags: prefilled AND disabled; name & color NEVER renders (brand-owned).
    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(
      screen.queryByRole("heading", { name: /name & color/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/UGC deal name/i)).not.toBeInTheDocument();
    const tags = screen.getByLabelText(/hashtags/i) as HTMLInputElement;
    expect(tags.value).toBe("#brand #fixed");
    expect(tags).toBeDisabled();
    expect(screen.getByText("Set by the brand")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Daily limit prefilled to 4, steppers disabled, and the read-only
    // indicator is visible (regression: the prod bug showed a bare, silently-dead
    // stepper — a brand replica must SAY the limit is brand-set).
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("4 videos per day")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /increase daily videos/i }),
    ).toBeDisabled();
    expect(screen.getByText("Set by the brand")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 4 — the brand's pay is STATED, not offered as a dead input. A
    // read-only pay structure renders as a summary, so "cannot be edited" is
    // proved by the absence of the control rather than by a disabled one.
    await screen.findByRole("heading", { name: /pay structure/i });
    expect(screen.getByText("$25.00")).toBeInTheDocument();
    expect(screen.queryByLabelText(/base pay per video/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Connect-later (informational, no OAuth) → review.
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));

    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText("$25/video · min 1K views")).toBeInTheDocument();
    // No picker here anymore — the choice already happened at Step 1.
    expect(screen.queryByTestId("fulfilment-choice")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));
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

    await chooseFulfilment(user, "normal");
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
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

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

  it("NEGATIVE — a tampered seed name never reaches the finish POST (name & color gated on brandId)", async () => {
    setMaster("master-a");
    const tampered = brandPreview();
    tampered.body!.name = "<script>alert(document.cookie)</script>";
    installFetch(tampered, FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await chooseFulfilment(user, "normal");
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
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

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
  it("prefills every step incl name & color, and the finish POST carries the exact edits", async () => {
    setMaster("master-b");
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await chooseFulfilment(user, "normal");

    // Name & color prefilled, editable.
    await screen.findByRole("heading", { name: /name & color/i });
    const nameInput = screen.getByLabelText(/UGC deal name/i) as HTMLInputElement;
    expect(nameInput.value).toBe("Solo Run");
    await user.clear(nameInput);
    await user.type(nameInput, "My Own Run");
    await user.click(screen.getByRole("button", { name: /use color #10b981/i }));
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Hashtags prefilled + editable.
    await screen.findByRole("heading", { name: /default hashtags/i });
    const tags = screen.getByLabelText(/hashtags/i) as HTMLInputElement;
    expect(tags.value).toBe("#seed");
    expect(tags).not.toBeDisabled();
    expect(screen.queryByText("Set by the brand")).not.toBeInTheDocument();
    await user.clear(tags);
    await user.type(tags, "#seed #more");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Daily limit prefilled to 2, editable → 3.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("2 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /increase daily videos/i }));
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Pay prefilled to 10, editable → 20.
    await screen.findByRole("heading", { name: /pay structure/i });
    const basePay = screen.getByLabelText(/base pay per video/i) as HTMLInputElement;
    expect(basePay.value).toBe("10");
    expect(basePay).not.toBeDisabled();
    await user.clear(basePay);
    await user.type(basePay, "20");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Connect-later → review reflects the edits.
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText("My Own Run")).toBeInTheDocument();
    expect(screen.getByText("#more")).toBeInTheDocument();
    expect(screen.getByText("3 videos / day")).toBeInTheDocument();
    expect(screen.getByText("$20/video")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));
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

  it("NEGATIVE — clearing the name blocks Continue on the name & color step and never opens hashtags or writes", async () => {
    setMaster("master-b");
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await chooseFulfilment(user, "normal");
    await screen.findByRole("heading", { name: /name & color/i });
    await user.clear(screen.getByLabelText(/UGC deal name/i));
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    expect(joinPostCalls()).toHaveLength(0);
  });
});

describe("JoinCampaignWizard · pay lanes are locked ONLY when a brand really set them", () => {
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

  /** CASE B: Step 1 (fulfilment) → name & color → hashtags → limit → pay. */
  async function walkToPay(user: ReturnType<typeof userEvent.setup>) {
    await chooseFulfilment(user, "normal");
    await screen.findByRole("heading", { name: /name & color/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
  }

  /** CASE A skips name & color — Step 1 (fulfilment) → hashtags → limit → pay. */
  async function walkToPayBrand(user: ReturnType<typeof userEvent.setup>) {
    await chooseFulfilment(user, "normal");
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
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));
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

    // …and EDITABLE. This replica is the joiner's OWN campaign; no brand ever
    // set these numbers, so none of the three lanes is frozen and none wears
    // the lock chip. (These assertions were `toBeDisabled()` until the
    // inversion described at the top of this block — the freeze was a
    // finish-schema limitation wearing a "Set by the campaign" label.)
    expect(screen.getByRole("button", { name: "Retainer" })).not.toBeDisabled();
    expect(screen.getByLabelText("Retainer amount")).not.toBeDisabled();
    expect(screen.getByLabelText("View freeze days")).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Flat rate" })).not.toBeDisabled();
    expect(screen.queryAllByText("Set by the UGC deal")).toHaveLength(0);

    // …as are the lanes the joiner has always owned.
    expect(screen.getByLabelText(/base pay per video/i)).not.toBeDisabled();
  });

  it("OPEN master: the joiner's own flat rate + counting edits REACH the finish POST", async () => {
    setMaster("master-b");
    installFetch(openStack2Preview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await walkToPay(user);

    const basePay = screen.getByLabelText(/base pay per video/i) as HTMLInputElement;
    await user.clear(basePay);
    await user.type(basePay, "20");

    // The two lanes the old guard claimed were brand-owned: change the counting
    // mode away from the master's COMBINED, and re-size the one-time flat rate.
    await user.click(screen.getByRole("button", { name: "Highest platform" }));
    const flat = screen.getByLabelText("Flat rate amount") as HTMLInputElement;
    await user.clear(flat);
    await user.type(flat, "999");

    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await waitFor(() => expect(joinPostCalls()).toHaveLength(1));
    const sent = joinPostCalls()[0].body ?? {};
    // They REACH the commit. Before the inversion the finish schema did not
    // declare these keys at all, so an editable control would have dropped the
    // joiner's money input in zod's unknown-key strip — which is exactly why
    // this used to assert `key in sent === false`.
    expect(sent.paymentPerVideo).toBe(20);
    expect(sent.viewAggregationMode).toBe("HIGHEST");
    expect(sent.flatRateAmount).toBe(999);
  });
});


describe("JoinCampaignWizard · COMMUNITY-org master (brandId set, NOT sponsored → editable)", () => {
  it("daily limit is EDITABLE for a community master: + raises 2 → 3, no 'Set by the brand', and the finish POST carries dailyVideos:3", async () => {
    setMaster("master-c");
    installFetch(communityPreview(), FINISH_OK("replica-3"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await chooseFulfilment(user, "normal");

    // Name & color renders + is editable — a community master is CASE B,
    // exactly like a standalone one (NOT skipped as a brand replica would be).
    await screen.findByRole("heading", { name: /name & color/i });
    expect(screen.getByLabelText(/UGC deal name/i)).not.toBeDisabled();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Hashtags editable, no brand indicator.
    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(screen.getByLabelText(/hashtags/i)).not.toBeDisabled();
    expect(screen.queryByText("Set by the brand")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Daily limit — THE reported bug: prefilled to the master's 2, the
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
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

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

    await chooseFulfilment(user, "normal");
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

describe("JoinCampaignWizard · inline connect round-trip + auto-attach", () => {
  const PERSIST_KEY = (m: string) => `ripple-join-wizard-connect:${m}`;

  it("restores the connect step + connected platforms from persistence and carries them in the finish body", async () => {
    setMaster("master-b");
    // Simulate the pre-OAuth-redirect snapshot: the joiner reached the
    // connect step — having already chosen Normal at Step 1 (persistState
    // fires on every nav, so a REAL journey always has this by the time it
    // reaches here) — and had already connected Instagram, before a
    // same-tab OAuth round-trip.
    window.sessionStorage.setItem(
      PERSIST_KEY("master-b"),
      JSON.stringify({
        step: 6,
        edits: {},
        connectedPlatforms: ["instagram"],
        fulfilment: "NORMAL",
      }),
    );
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Restored directly onto the connect step (not step 1 or name & color) —
    // the round-trip did not lose progress.
    await screen.findByRole("heading", { name: /connect accounts/i });
    expect(
      screen.queryByRole("heading", { name: /choose your UGC Deal type/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /name & color/i }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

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
      JSON.stringify({
        step: 6,
        edits: {},
        connectedPlatforms: ["instagram"],
        fulfilment: "NORMAL",
      }),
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
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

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
    // Same-tab OAuth success return. A prior snapshot with the Step-1 choice
    // already made is what a REAL journey would have left behind (persistState
    // fires on every nav, including reaching the connect step before the OAuth
    // redirect); seeded here so Finish is reachable — the step/edits values
    // are what this test is actually pinning ("no prior progress otherwise").
    window.sessionStorage.setItem(
      PERSIST_KEY("master-b"),
      JSON.stringify({ step: 1, edits: {}, connectedPlatforms: [], fulfilment: "NORMAL" }),
    );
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
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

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
      { ok: false, status: 403, body: { error: "Only creator accounts can join a brand UGC deal." } },
      FINISH_OK("x"),
    );
    render(<JoinCampaignWizardPage />);

    await screen.findByText(/creator account required/i);
    expect(
      screen.queryByRole("heading", { name: /choose your UGC Deal type/i }),
    ).not.toBeInTheDocument();
    expect(joinPostCalls()).toHaveLength(0);
  });

  it("preview 404 → inline error, wizard does NOT open, NO commit POST", async () => {
    setMaster("master-a");
    installFetch(
      { ok: false, status: 404, body: { error: "This UGC deal is not open for joining." } },
      FINISH_OK("x"),
    );
    render(<JoinCampaignWizardPage />);

    await screen.findByText(/couldn't join/i);
    expect(
      screen.queryByRole("heading", { name: /choose your UGC Deal type/i }),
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
    expect(screen.queryByText(/loading the UGC deal/i)).not.toBeInTheDocument();
    expect(screen.getByText(/couldn't reach the server/i)).toBeInTheDocument();

    // Retry re-issues the preview fetch; the second attempt succeeds and opens the wizard.
    // The control is labelled "Try again" (production copy, pinned by
    // join-reaches-terminal-state.test.tsx); what this test is about is that
    // it re-issues the preview IN PLACE rather than reloading the page.
    await user.click(screen.getByRole("button", { name: /try again/i }));
    await chooseFulfilment(user, "normal");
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
      expect(screen.getByText(/loading the UGC deal/i)).toBeInTheDocument();

      // Crossing the timeout budget aborts the hung fetch and reaches a terminal error.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(
        screen.getByText(/timed out waiting for the UGC deal to load/i),
      ).toBeInTheDocument();
      expect(screen.queryByText(/loading the UGC deal/i)).not.toBeInTheDocument();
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
    await chooseFulfilment(user, "normal");
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await screen.findByText(/UGC deal limit reached/i);
    expect(
      screen.getByRole("button", { name: /upgrade plan/i }),
    ).toBeInTheDocument();
    // The commit was attempted exactly once; no redirect happened.
    expect(joinPostCalls()).toHaveLength(1);
    expect(pushSpy).not.toHaveBeenCalledWith(expect.stringContaining("/campaigns/"));
  });
});

/**
 * THE ACCOUNT PICKER, END TO END (owner report 2026-08: "I tried to add a
 * new campaign and when I got to the connect account section, it loaded
 * accounts from other campaigns for some reason").
 *
 * The unit tests pin the card's states; this pins the CONTRACT the page owns —
 * that what the creator ticks is what the finish-commit is told to attach, and
 * that ticking nothing promises nothing.
 */
describe("JoinCampaignWizard · connect step sends the accounts the joiner PICKED", () => {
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
    await chooseFulfilment(user, "normal");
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
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await waitFor(() => expect(joinPostCalls()).toHaveLength(1));
    const sent = joinPostCalls()[0].body ?? {};
    expect(sent.connectedAccountIds).toEqual(["ig-free"]);
    // The in-use account is never offered up to the commit.
    expect(sent.connectedAccountIds).not.toContain("ig-busy");
  });

  it("NEGATIVE — walking past the connect step without ticking anything promises NOTHING", async () => {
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
    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await waitFor(() => expect(joinPostCalls()).toHaveLength(1));
    expect(joinPostCalls()[0].body?.connectedAccountIds).toEqual([]);
  });
});

/** Walk the minimal (CASE A, name & color skipped) path from hashtags to
 *  Review. Callers choose fulfilment first via chooseFulfilment(). */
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

describe("JoinCampaignWizard · a BOOSTED join books a call, it does not OAuth", () => {
  // ⛳ THE OWNER'S EXACT REPORT (2026-08-26): *"if I choose boosted campagin it
  // shoudlnt show this it shoudl show booking a call"*, shown the Instagram /
  // TikTok OAuth buttons on Step 6. On the partner rail the PARTNER attaches
  // the accounts on the call, so a creator OAuth screen there contradicts the
  // model AND the admin-controlled-connect refusal they would hit anyway. The
  // create wizard already branched here; the join wizard never did, because
  // until this change a joined deal could not be boosted.
  it("Step 6 shows the partner call, never the OAuth connect step", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "PRO");
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await chooseFulfilment(user, "boosted");

    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // The partner-call step, not "Connect accounts".
    expect(await screen.findByTestId("create-step-partner-call")).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: /connect accounts/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /instagram|tiktok|youtube|facebook/i }),
    ).not.toBeInTheDocument();
    // And no creator-side tick, on this surface either.
    expect(screen.queryByTestId("create-step-partner-call-attest")).toBeNull();
  });

  it("choosing BOOSTED does call /boost at Finish, with the REPLICA's id", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "PRO");
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await chooseFulfilment(user, "boosted");

    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByTestId("create-step-partner-call");
    await user.click(screen.getByRole("button", { name: /^continue$/i }));
    await screen.findByRole("heading", { name: /review & finish/i });

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.url === "/api/campaigns/replica-1/boost" && c.method === "POST",
        ),
      ).toBe(true),
    );
  });

  it("Facebook cross-post is ON by default; switching it OFF shows on Review and rides in the join POST", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "PRO");
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await chooseFulfilment(user, "boosted");

    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByTestId("create-step-partner-call");
    const sw = screen.getByRole("switch", {
      name: "Cross-post boosted Instagram posts to Facebook",
    });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    await user.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("false");
    // Nothing is committed mid-wizard.
    expect(joinPostCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /^continue$/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText("Cross-posting off")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));
    await waitFor(() => expect(joinPostCalls()).toHaveLength(1));
    expect(
      (joinPostCalls()[0].body as Record<string, unknown>).boostedFacebookCrosspost,
    ).toBe(false);
  });

  it("an untouched Step 6 sends the ON it shows: boostedFacebookCrosspost:true rides in the join POST", async () => {
    // A re-link writes the value only when it is sent, so a replica a backfill
    // set to false would otherwise show "Cross-posting on" and stay off.
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "PRO");
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await chooseFulfilment(user, "boosted");

    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByTestId("create-step-partner-call");
    expect(screen.getByRole("switch", { name: "Cross-post boosted Instagram posts to Facebook" }).getAttribute("aria-checked")).toBe("true");
    await user.click(screen.getByRole("button", { name: /^continue$/i }));
    await screen.findByRole("heading", { name: /review & finish/i });

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));
    await waitFor(() => expect(joinPostCalls()).toHaveLength(1));
    expect(
      (joinPostCalls()[0].body as Record<string, unknown>).boostedFacebookCrosspost,
    ).toBe(true);
  });

  it("recovers a lost successful boost response at the trial cap using the committed replica quote", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "PRO");
    const originalFetch = globalThis.fetch;
    let committed = false;
    let boostPosts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/campaigns/replica-1/boost" && method === "POST") {
        boostPosts++;
        if (boostPosts === 1) { committed = true; throw new Error("response lost after commit"); }
        expect(JSON.parse(String(init?.body))).toEqual({maxChargeCredits:0});
        return new Response(JSON.stringify({ok:true,alreadyBoosted:true,chargedCredits:0}));
      }
      if (url === "/api/campaigns/replica-1/boost" && method === "GET") {
        return new Response(JSON.stringify({available:true,eligible:true,boosted:committed,chargeCredits:0,recurringCredits:0,blockedReason:null}));
      }
      if (url === "/api/campaigns/boost-quote" && committed) {
        return new Response(JSON.stringify({available:true,eligible:true,boosted:false,chargeCredits:0,blockedReason:"TRIAL_BOOST_CAP"}));
      }
      return originalFetch(input, init);
    }));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await chooseFulfilment(user, "boosted");

    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByTestId("create-step-partner-call");
    await user.click(screen.getByRole("button", { name: /^continue$/i }));
    await screen.findByRole("heading", { name: /review & finish/i });

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await screen.findByText(/already boosted. No new charge/i);
    const retry = screen.getByRole("button", {name:/finish setup: included/i});
    expect(retry).toBeEnabled();
    await user.click(retry);
    await waitFor(() => expect(boostPosts).toBe(2));
  });
});

describe("JoinCampaignWizard · normal vs boosted choice (owner, 2026-08-14)", () => {
  // ⛳ INVERTED 2026-08-26. This used to assert Step 1 offered only Normal,
  // because a joined replica was JOINED_REPLICA at the charge. Owner, verbatim:
  // *"im telling you this is wrong you should be able to choose normal vs
  // boosted how else would it become boosted, you would have to upgrade it on
  // the page"*. A step titled "Choose your UGC Deal type" with one option was
  // not a choice.
  it("Step 1 offers BOTH normal and boosted on a joined UGC Deal", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "PRO");
    render(<JoinCampaignWizardPage />);
    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });

    expect(screen.queryByTestId("join-replica-rail-note")).toBeNull();
    expect(
      screen.getByRole("radio", { name: /boosted: posting and warm-up on real phones/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /normal: non-phone posting/i })).toBeInTheDocument();
  });

  it("Step 1 has no Back button (nothing to go back to)", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "PRO");
    render(<JoinCampaignWizardPage />);
    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });
    expect(screen.queryByRole("button", { name: /^back$/i })).not.toBeInTheDocument();
  });

  it("Finish never calls /boost — CASE A brand-sponsored", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await chooseFulfilment(user, "normal");
    await walkJoinToReview(user);

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1"),
    );
    expect(joinPostCalls()).toHaveLength(1);
    expect(calls.some((c) => c.url.endsWith("/boost"))).toBe(false);
  });

  it("Finish never calls /boost — CASE B standalone", async () => {
    setMaster("master-b");
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await chooseFulfilment(user, "normal");
    await screen.findByRole("heading", { name: /name & color/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-2"),
    );
    expect(calls.some((c) => c.url.endsWith("/boost"))).toBe(false);
  });

  it("choosing Normal finishes without any boost call at all", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await chooseFulfilment(user, "normal");
    await walkJoinToReview(user);

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1"),
    );
    expect(joinPostCalls()).toHaveLength(1);
    expect(calls.some((c) => c.url.endsWith("/boost"))).toBe(false);
  });

  it("Back returns from hashtags to Step 1 with Normal still selected", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"), undefined, "PRO");
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await chooseFulfilment(user, "normal");

    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /^back$/i }));

    await screen.findByRole("heading", { name: /choose your UGC Deal type/i });
    expect(screen.getByRole("radio", { name: /normal: non-phone posting/i })).toBeChecked();
    // Boosted is offered here now, and simply not the one that was picked.
    expect(
      screen.getByRole("radio", { name: /boosted: posting and warm-up on real phones/i }),
    ).not.toBeChecked();
  });

  it("Back is frozen while the finish (join commit + boost charge) request is in flight — cannot cross the charge boundary", async () => {
    let resolveJoin: ((r: Response) => void) | null = null;
    const pending = new Promise<Response>((resolve) => {
      resolveJoin = resolve;
    });
    setMaster("master-a");
    calls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, body });
        if (url.includes("/join") && method === "POST") return pending;
        if (method === "GET" && url.includes("/api/campaigns/joinable/")) {
          const preview = brandPreview();
          return { ok: preview.ok, status: preview.status, json: async () => preview.body } as Response;
        }
        if (url === "/api/credits/balance") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              metered: true,
              plan: "PRO",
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
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);
    await chooseFulfilment(user, "normal");
    await walkJoinToReview(user);

    await user.click(screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }));

    // Mid-flight: the join commit POST hasn't resolved yet — Back must be
    // disabled, never clickable, so a click here cannot race a second
    // Finish and risk a double commit/charge.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^back$/i })).toBeDisabled(),
    );

    resolveJoin!({
      ok: true,
      status: 201,
      json: async () => ({ message: "Joined", campaignId: "replica-1" }),
    } as Response);
    await waitFor(() => expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1"));
  });
});

// Owner, 2026-08-14: "if I refresh mid creating campaign it should store my
// answers and remember which step i was at" — "with all the answers loaded
// in", for the join wizard too. A real browser refresh re-mounts the page
// from scratch; seeding sessionStorage BEFORE render() (as the inline-connect
// round-trip tests above already do) is the faithful way to simulate that.
describe("JoinCampaignWizard · resume on refresh (owner, 2026-08-14)", () => {
  const KEY = (masterId: string) => `ripple-join-wizard-connect:${masterId}`;

  it("a value typed but not yet Continued past on the name & color step survives a refresh", async () => {
    setMaster("master-b");
    window.sessionStorage.setItem(
      KEY("master-b"),
      JSON.stringify({
        step: 2,
        edits: {},
        connectedPlatforms: [],
        fulfilment: "NORMAL",
        basicsDraft: { name: "Half Typed", color: "#10b981" },
      }),
    );
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /name & color/i });
    expect(screen.getByLabelText(/UGC deal name/i)).toHaveValue("Half Typed");
    expect(
      screen.getByRole("button", { name: /use color #10b981/i }),
    ).toBeInTheDocument();
  });

  it("a value typed but not yet Continued past on the hashtags step survives a refresh", async () => {
    setMaster("master-b");
    window.sessionStorage.setItem(
      KEY("master-b"),
      JSON.stringify({
        step: 3,
        edits: {},
        connectedPlatforms: [],
        fulfilment: "NORMAL",
        stepDraft: { defaultHashtags: "#unsaved" },
      }),
    );
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /default hashtags/i });
    // The master's seeded "#seed" would show without the restored draft.
    expect(screen.getByLabelText(/hashtags/i)).toHaveValue("#unsaved");
  });

  it("a value typed but not yet Continued past on the daily-limit step survives a refresh", async () => {
    setMaster("master-b");
    window.sessionStorage.setItem(
      KEY("master-b"),
      JSON.stringify({
        step: 4,
        edits: {},
        connectedPlatforms: [],
        fulfilment: "NORMAL",
        stepDraft: { dailyVideos: 9 },
      }),
    );
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /daily video limit/i });
    // The master's seeded 2 would show without the restored draft.
    expect(screen.getByText("9 videos per day")).toBeInTheDocument();
  });

  it("a personal note typed but not yet Finished survives a refresh, on Review", async () => {
    setMaster("master-b");
    window.sessionStorage.setItem(
      KEY("master-b"),
      JSON.stringify({
        step: 7,
        edits: {},
        connectedPlatforms: [],
        fulfilment: "NORMAL",
        notesDraft: "half a note",
      }),
    );
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByLabelText(/personal notes/i)).toHaveValue("half a note");
    // Finish still works and carries it — restoring didn't detach it from
    // the finish-commit path.
    await userEvent.setup().click(
      screen.getByRole("button", { name: /go to UGC deal|finish setup: included/i }),
    );
    await waitFor(() => expect(joinPostCalls()).toHaveLength(1));
    expect(joinPostCalls()[0].body?.notes).toBe("half a note");
  });

  it("the current-step draft is dropped once the user navigates away — Back from daily-limit to hashtags never shows a stale value", async () => {
    setMaster("master-b");
    window.sessionStorage.setItem(
      KEY("master-b"),
      JSON.stringify({
        step: 4,
        edits: { defaultHashtags: "#saved" },
        connectedPlatforms: [],
        fulfilment: "NORMAL",
        stepDraft: { dailyVideos: 9 },
      }),
    );
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("9 videos per day")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^back$/i }));
    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(screen.getByLabelText(/hashtags/i)).toHaveValue("#saved");
    const raw = JSON.parse(window.sessionStorage.getItem(KEY("master-b")) ?? "{}");
    expect(raw.stepDraft).toBeUndefined();
  });

  it("a restored step never lands on a step this campaign SKIPS — CASE A's name & color", async () => {
    // A stale/tampered snapshot claiming the brand-owned name & color step —
    // resolveVisibleStep must route it to the nearest VISIBLE step, never
    // render a screen this master doesn't show.
    setMaster("master-a");
    window.sessionStorage.setItem(
      KEY("master-a"),
      JSON.stringify({ step: 2, edits: {}, connectedPlatforms: [], fulfilment: "NORMAL" }),
    );
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    render(<JoinCampaignWizardPage />);

    expect(
      screen.queryByRole("heading", { name: /name & color/i }),
    ).not.toBeInTheDocument();
    // Resolves forward, onto hashtags (the next visible step for CASE A).
    await screen.findByRole("heading", { name: /default hashtags/i });
  });

  it("two campaigns in progress do not read each other's draft", async () => {
    window.sessionStorage.setItem(
      KEY("master-a"),
      JSON.stringify({
        step: 3,
        edits: {},
        connectedPlatforms: [],
        fulfilment: "BOOSTED",
        stepDraft: { defaultHashtags: "#master-a-typing" },
      }),
    );
    window.sessionStorage.setItem(
      KEY("master-b"),
      JSON.stringify({
        step: 4,
        edits: {},
        connectedPlatforms: [],
        fulfilment: "NORMAL",
        stepDraft: { dailyVideos: 9 },
      }),
    );
    setMaster("master-b");
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    render(<JoinCampaignWizardPage />);

    // Only master-b's snapshot applies — master-a's step/fulfilment/draft
    // never leak in, even though both sit in sessionStorage at once.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("9 videos per day")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    // master-a's own snapshot is untouched.
    const rawA = JSON.parse(window.sessionStorage.getItem(KEY("master-a")) ?? "{}");
    expect(rawA.fulfilment).toBe("BOOSTED");
    expect(rawA.stepDraft).toEqual({ defaultHashtags: "#master-a-typing" });
  });

  it("Cancel clears the persisted draft (basicsDraft/stepDraft/notesDraft included) — no ghost for the next visit", async () => {
    setMaster("master-b");
    window.sessionStorage.setItem(
      KEY("master-b"),
      JSON.stringify({
        step: 3,
        edits: {},
        connectedPlatforms: [],
        fulfilment: "NORMAL",
        stepDraft: { defaultHashtags: "#typing" },
      }),
    );
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /default hashtags/i });
    await userEvent.setup().click(
      screen.getByRole("button", { name: /back to UGC deals/i }),
    );
    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
    expect(window.sessionStorage.getItem(KEY("master-b"))).toBeNull();
  });
});
