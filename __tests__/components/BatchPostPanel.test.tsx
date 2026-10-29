// @vitest-environment jsdom
/**
 * BatchPostPanel — the surface, and the one thing only the component can get
 * wrong: **whether an unaffordable batch can start at all.**
 *
 * The run's rules are pinned without a DOM
 * (`__tests__/lib/planner/batch-post-run.test.ts`). What is asserted here is
 * the gate BEFORE the run: a batch the creator cannot afford must be refused up
 * front, with the real total on screen and — the part that actually matters —
 * **nothing created**. Not "created and rolled back", not "created as far as
 * the balance stretched". Nothing: no upload started, no `POST /api/posts`
 * sent.
 *
 * That is a stronger requirement here than in `BatchPlanPanel`, and the reason
 * is the whole distinction between the two flows. A batch-PLANNED row is
 * targetless and free — its premium mark is stored INTENT, charged later. These
 * posts are scheduled with targets through `CREATOR_API`, which IS in
 * `CHARGEABLE_SCHEDULE_ORIGINS`: the money moves inside each insert's
 * transaction. A batch allowed to run "as far as the balance stretches" would
 * take a creator's money for the first two videos and refuse the other
 * eighteen, having already published two.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { closeOptions, openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";

import { PREMIUM_RAIL_CREDIT_COST, type PremiumRailGate } from "@/lib/plan/premium-rail";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const uploadVideoFile = vi.hoisted(() =>
  vi.fn(async (_file: File) => ({ videoId: "vid-1" })),
);
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: (file: File) => uploadVideoFile(file),
  isUploadCancelled: () => false,
}));

const gateRef = vi.hoisted(() => ({ current: null as PremiumRailGate | null }));
vi.mock("@/components/posts/composer/use-premium-rail-gate", () => ({
  usePremiumRailGate: () => ({
    gate: gateRef.current,
    loading: false,
    failed: false,
    reload: async () => {},
  }),
}));

vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: ({ value }: { value: string }) => (
    <div data-testid="datetime-picker">{value}</div>
  ),
}));

// TikTok's control fetches `creator_info` and owns the privacy mirror the
// submit gate reads. Stubbed to a VALID set so these tests are about money and
// not about TikTok — the compliance gate has its own test below.
vi.mock("@/components/posts/TikTokPostSettings", async () => {
  const actual = await vi.importActual<
    typeof import("@/components/posts/TikTokPostSettings")
  >("@/components/posts/TikTokPostSettings");
  return { ...actual, TikTokPostSettings: () => null };
});

const toastCalls = vi.hoisted(() => ({
  error: [] as string[],
  warning: [] as string[],
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: (m: string) => toastCalls.error.push(m),
    warning: (m: string) => toastCalls.warning.push(m),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { BatchPostPanel } from "@/components/posts/composer/BatchPostPanel";
import { resetRequireApprovalDefault, setRequireApprovalDefault } from "@/components/posts/use-require-approval-default";

// ─── Fixtures ───────────────────────────────────────────────────────────────

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "PRO",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

/** One campaign, one Instagram account — no per-platform settings to complete. */
const CAMPAIGNS = [
  {
    id: "c1",
    name: "Glow",
    fulfilment: "BOOSTED" as const,
    connectedAccounts: [
      {
        id: "acc-1",
        platform: "INSTAGRAM",
        username: "glow.skin",
        tokenExpiresAt: null,
      },
    ],
  },
];

function videoFile(name: string): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type: "video/mp4" });
}

/** Every `fetch` the panel made, by URL. */
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  gateRef.current = null;
  toastCalls.error.length = 0;
  toastCalls.warning.length = 0;
  uploadVideoFile.mockClear();
  fetchMock = vi.fn(async () => ({
    ok: true,
    status: 201,
    json: async () => ({ id: "post-1" }),
  }));
  vi.stubGlobal("fetch", fetchMock);
});

function renderPanel(
  over: Partial<React.ComponentProps<typeof BatchPostPanel>> = {},
) {
  return render(
    <BatchPostPanel
      campaigns={CAMPAIGNS}
      onBack={vi.fn()}
      onScheduled={vi.fn()}
      onConnectAccounts={vi.fn()}
      allowance={null}
      {...over}
    />,
  );
}

/** Stage `n` files, continue to the schedule screen, and pick the account. */
async function stageAndArm(
  user: ReturnType<typeof userEvent.setup>,
  view: ReturnType<typeof render>,
  n: number,
) {
  const input = view.container.querySelector(
    '[data-testid="batch-file-input"]',
  ) as HTMLInputElement;
  await user.upload(
    input,
    Array.from({ length: n }, (_, i) => videoFile(`clip-${i + 1}.mp4`)),
  );
  await user.click(screen.getByRole("button", { name: /Continue/ }));
  // The one account is pre-selected on arrival (opt-out default,
  // 2026-08-10) — no click needed to "arm" it.
}

const runButton = () =>
  screen.getByRole("button", { name: /Schedule \d+ videos?/ });

/** Requests that would have CREATED something. */
const createCalls = () =>
  fetchMock.mock.calls.filter((c) => String(c[0]) === "/api/posts");

// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ the per-batch rail toggle is gone", () => {
  it("never renders a mark, a quote, or a client-side block", async () => {
    gateRef.current = gate({ balanceCredits: 2 });
    const user = userEvent.setup();
    const view = renderPanel();
    await stageAndArm(user, view, 5);
    expect(screen.queryByTestId("batch-post-premium-toggle")).toBeNull();
    expect(screen.queryByTestId("batch-post-premium-blocked")).toBeNull();
    expect(screen.queryByTestId("batch-post-premium-cost")).toBeNull();
    expect(runButton()).toBeEnabled();
  });

  it("a NORMAL campaign can still schedule without a leftover toggle", async () => {
    gateRef.current = gate({ balanceCredits: 1000 });
    const user = userEvent.setup();
    const view = renderPanel();
    await stageAndArm(user, view, 5);
    await user.click(runButton());
    await waitFor(() => expect(createCalls()).toHaveLength(5));
    expect(uploadVideoFile).toHaveBeenCalledTimes(5);
    // The runner never puts a leftover per-post flag on the wire. The
    // campaign owns the rail; POST /api/posts stamps from fulfilment.
    for (const call of createCalls()) {
      const body = JSON.parse(String((call[1] as RequestInit).body));
      expect(body).not.toHaveProperty("premiumRail");
    }
  });
});

describe("the gates the single-post path enforces are enforced here too", () => {
  it("⛳ no accounts ⇒ no run, because POST /api/posts requires at least one", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel();
    const input = view.container.querySelector(
      '[data-testid="batch-file-input"]',
    ) as HTMLInputElement;
    await user.upload(input, [videoFile("clip-1.mp4")]);
    await user.click(screen.getByRole("button", { name: /Continue/ }));
    // Opt-out default: the account starts selected. Deselect it — the "at
    // least one account" guard must still exist to exercise.
    await user.click(screen.getByRole("button", { name: /glow\.skin/ }));

    expect(runButton()).toBeDisabled();
    await user.click(runButton());
    expect(createCalls()).toHaveLength(0);
    // The account roster is on screen and pickable — the batch is one click
    // from being runnable, so the zero above is the gate and not an empty flow.
    expect(
      screen.getByRole("button", { name: /glow\.skin/ }),
    ).toBeInTheDocument();
  });

  it("⛳ arriving fresh pre-selects the only account — opt-out, not opt-in", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel();
    const input = view.container.querySelector(
      '[data-testid="batch-file-input"]',
    ) as HTMLInputElement;
    await user.upload(input, [videoFile("clip-1.mp4")]);
    await user.click(screen.getByRole("button", { name: /Continue/ }));

    expect(
      screen.getByRole("button", { name: /glow\.skin/ }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(runButton()).toBeEnabled();
  });

  it("⛳ the plan's daily cap is shown BEFORE the button, not explained after it", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel({ allowance: { limit: 40, remaining: 2 } });
    await stageAndArm(user, view, 5);

    const warning = await screen.findByTestId("batch-post-cap-warning");
    expect(warning.textContent).toMatch(/40 posts a day and 2 are left/);
    // Truncation is the SERVER's job (`canCreatePost` refuses per post) — the
    // warning never blocks, it just stops the refusals being a surprise.
    expect(runButton()).toBeEnabled();
  });
});

describe("the happy path really schedules", () => {
  it("⛳ N staged videos become N calls to the REAL single-post route", async () => {
    gateRef.current = gate();
    const onScheduled = vi.fn();
    const user = userEvent.setup();
    const view = renderPanel({ onScheduled });
    await stageAndArm(user, view, 3);

    await user.click(runButton());

    await waitFor(() => expect(createCalls()).toHaveLength(3));
    for (const call of createCalls()) {
      const body = JSON.parse(String((call[1] as RequestInit).body));
      expect(body.accountIds).toEqual(["acc-1"]);
      expect(body.campaignId).toBe("c1");
    }
    await waitFor(() => expect(onScheduled).toHaveBeenCalled());
    expect(
      (await screen.findByTestId("batch-summary")).textContent,
    ).toMatch(/All 3 scheduled/);
  });

  it("⛳ one item failing does not stop the others, and lands in the failure list", async () => {
    gateRef.current = gate();
    let n = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url) !== "/api/posts") {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      n += 1;
      if (n === 2) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ error: "Internal server error" }),
        };
      }
      return { ok: true, status: 201, json: async () => ({ id: `post-${n}` }) };
    });

    const user = userEvent.setup();
    const view = renderPanel();
    await stageAndArm(user, view, 3);
    await user.click(runButton());

    expect(
      (await screen.findByTestId("batch-summary")).textContent,
    ).toMatch(/2 of 3 scheduled, 1 failed/);
    // A 5xx is transient, so a retry is offered — for exactly one item.
    expect(
      await screen.findByRole("button", { name: /Retry 1 failure/ }),
    ).toBeInTheDocument();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ⛳ THE APPROVAL HOLD, AND THE LINK THAT GOES WITH IT
//
// Owner, 2026-08-10: *"also make sure that the link shows and this option shows
// when someone uploads a batch of finished videos in the posting flow"*, and
// *"this should be on by default not off it should be opt out not opt in"*
// (⚠️ SUPERSEDED 2026-10-22: *"make require approval off by defualt instead of
// on"* — the hold is now opt-IN, so the held-link cases below switch it on
// first), and *"for the approval thing each public link should display with
// the files"*.
//
// The hold itself is `POST /api/posts`'s decision (lib/approval/gate.ts) — what
// is asserted here is the only part the panel owns: that the control EXISTS,
// that it starts OFF, that its answer reaches every video in the batch, and that
// the link comes back attached to the FILE the creator staged rather than to an
// id they would have to cross-reference.
// ═══════════════════════════════════════════════════════════════════════════

/** The parsed body of every `POST /api/posts` this batch sent. */
const createBodies = () =>
  createCalls().map((c) => JSON.parse(String((c[1] as RequestInit).body)));

const approvalToggle = () =>
  screen.getByTestId("batch-post-require-approval-toggle");

describe("⛳ the approval hold is offered on the batch, opt-IN", () => {
  it("renders the toggle, worded EXACTLY as the single-post surface, defaulted OFF", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel();
    await stageAndArm(user, view, 3);

    // The label is byte-identical to PlannerSlideout's, on purpose: two
    // surfaces that read differently are two features as far as a creator is
    // concerned.
    expect(
      screen.getByText("Require approval before publishing"),
    ).toBeInTheDocument();
    // ⛔ AND THE SUB-LABEL IS GONE, ON ALL THREE SURFACES. Owner, 2026-08-31,
    // from a screenshot: *"remove this subtext"*. Inverted rather than
    // deleted — a test that merely STOPS checking gives the sentence no
    // resistance, and this one was byte-identical across three files.
    expect(
      screen.queryByText(/Hold this post at Pending approval/),
    ).not.toBeInTheDocument();
    // ⛳ OFF BY DEFAULT. Opt-in (owner 2026-10-22).
    expect(approvalToggle()).toHaveAttribute("aria-checked", "false");
  });

  it("starts ON when the creator's \"Require approval by default\" is on, and links to it (owner 2026-10-23)", async () => {
    setRequireApprovalDefault(true);
    try {
      gateRef.current = gate();
      const user = userEvent.setup();
      const view = renderPanel();
      await stageAndArm(user, view, 2);
      await waitFor(() => expect(approvalToggle()).toHaveAttribute("aria-checked", "true"));
      expect(
        screen.getByRole("link", { name: "Change default in Settings" }),
      ).toHaveAttribute("href", "/settings#require-approval-default");
      await user.click(runButton());
      await waitFor(() => expect(createCalls()).toHaveLength(2));
      for (const body of createBodies()) expect(body.creatorRequireApproval).toBe(true);
    } finally {
      setRequireApprovalDefault(false);
    }
  });

  it("sends NO flag while the Settings default is still loading, so the server applies it", async () => {
    // An explicit `false` sent before /api/user/profile answers would override
    // a creator whose default is ON (POST /api/posts lets the request win).
    resetRequireApprovalDefault();
    try {
      gateRef.current = gate();
      const base = fetchMock.getMockImplementation() as (u: string, i?: RequestInit) => Promise<unknown>;
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
        String(url) === "/api/user/profile"
          ? new Promise(() => {})
          : base(url, init),
      );
      const user = userEvent.setup();
      const view = renderPanel();
      await stageAndArm(user, view, 2);
      await user.click(runButton());
      await waitFor(() => expect(createCalls()).toHaveLength(2));
      for (const body of createBodies()) {
        expect("creatorRequireApproval" in body).toBe(false);
      }
    } finally {
      resetRequireApprovalDefault();
    }
  });

  it("⛳ committing with it on sends the hold for EVERY video, not just the first", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel();
    await stageAndArm(user, view, 3);

    await user.click(approvalToggle());
    expect(approvalToggle()).toHaveAttribute("aria-checked", "true");
    await user.click(runButton());

    await waitFor(() => expect(createCalls()).toHaveLength(3));
    for (const body of createBodies()) {
      expect(body.creatorRequireApproval).toBe(true);
    }
  });

  it("⛳ leaving it at the default — or turning it back off — sends NO hold", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel();
    await stageAndArm(user, view, 2);

    expect(approvalToggle()).toHaveAttribute("aria-checked", "false");
    await user.click(approvalToggle());
    await user.click(approvalToggle());
    expect(approvalToggle()).toHaveAttribute("aria-checked", "false");
    await user.click(runButton());

    await waitFor(() => expect(createCalls()).toHaveLength(2));
    for (const body of createBodies()) {
      // `false` and absent are the same to the gate (`=== true`); what must
      // never appear is a `true` the creator switched off.
      expect(body.creatorRequireApproval).not.toBe(true);
    }
  });

  it("⛳ a brand-owned UGC Deal gets NO defeatable toggle, and no flag is sent", async () => {
    // The brand branch of `postNeedsApproval` wins outright and never reads the
    // creator's flag, so a toggle here would be a control the server overrides.
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel({
      campaigns: [{ ...CAMPAIGNS[0], brandId: "brand-1" }],
    });
    await stageAndArm(user, view, 2);

    expect(
      screen.queryByTestId("batch-post-require-approval-toggle"),
    ).toBeNull();
    expect(
      (await screen.findByTestId("batch-post-approval-brand-managed"))
        .textContent,
    ).toMatch(/brand decides/i);

    await user.click(runButton());
    await waitFor(() => expect(createCalls()).toHaveLength(2));
    for (const body of createBodies()) {
      expect("creatorRequireApproval" in body).toBe(false);
    }
  });
});

describe("⛳ each public link displays with ITS file", () => {
  /** `POST /api/posts` answers with an id; the link route answers with a URL. */
  function respondWithLinks() {
    let created = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/posts") {
        created += 1;
        return { ok: true, status: 201, json: async () => ({ id: `post-${created}` }) };
      }
      const mint = /^\/api\/posts\/(.+)\/review-link$/.exec(u);
      if (mint && init?.method === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            reviewLink: {
              state: "ACTIVE",
              url: `https://rippleugc.com/review/${mint[1]}`,
              expiresAt: new Date(Date.now() + 7 * 864e5).toISOString(),
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
  }

  /** The results row that carries `filename`. */
  const rowFor = (filename: string) =>
    screen.getByText(filename).closest("li") as HTMLElement;

  it("⛳ three held videos ⇒ three rows, each with its OWN link beside its filename", async () => {
    gateRef.current = gate();
    respondWithLinks();
    const user = userEvent.setup();
    const view = renderPanel();
    await stageAndArm(user, view, 3);

    await user.click(approvalToggle());
    await user.click(runButton());
    await screen.findByTestId("batch-summary");

    const urls: string[] = [];
    for (const name of ["clip-1.mp4", "clip-2.mp4", "clip-3.mp4"]) {
      const row = rowFor(name);
      // The link is INSIDE the row that names the file — that adjacency is the
      // requirement, not "three links somewhere on the screen".
      const anchor = await waitFor(() => {
        const a = row.querySelector('[data-testid="review-link-url"]');
        if (!a) throw new Error(`no review link on ${name}`);
        return a as HTMLAnchorElement;
      });
      urls.push(anchor.getAttribute("href") ?? "");
    }
    // Distinct: one link per video, never one batch link repeated.
    expect(new Set(urls).size).toBe(3);
  });

  it("⛳ a link the server won't hand over shows the HONEST state, never a dead field", async () => {
    // The post EXISTS and was minted a link (POST /api/posts awaits
    // syncReviewLinkForPostSafe before answering) — we just don't have the URL.
    // So the row must not claim there is no link, and its copy must still work.
    gateRef.current = gate();
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u === "/api/posts") {
        return { ok: true, status: 201, json: async () => ({ id: "post-1" }) };
      }
      if (u.endsWith("/review-link")) {
        return { ok: false, status: 429, json: async () => ({ error: "Too many requests" }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    const user = userEvent.setup();
    const view = renderPanel();
    await stageAndArm(user, view, 1);

    await user.click(approvalToggle());
    await user.click(runButton());
    await screen.findByTestId("batch-summary");

    const row = rowFor("clip-1.mp4");
    expect(row.querySelector('[data-testid="review-link-url"]')).toBeNull();
    // The affordance is still there and still says "Review link" — the copy
    // button mints on the click. What must never appear is "no review link".
    expect(row.textContent).toMatch(/Review link/);
    expect(row.textContent).not.toMatch(/No review link/i);
    expect(
      row.querySelector('[data-testid="review-link-copy"]'),
    ).not.toBeNull();
  });

  it("⛳ with the hold switched OFF there is no link block at all", async () => {
    gateRef.current = gate();
    respondWithLinks();
    const user = userEvent.setup();
    const view = renderPanel();
    await stageAndArm(user, view, 2);

    // OFF is the default now — nothing to click.
    expect(approvalToggle()).toHaveAttribute("aria-checked", "false");
    await user.click(runButton());
    await screen.findByTestId("batch-summary");

    await waitFor(() => expect(createCalls()).toHaveLength(2));
    expect(
      rowFor("clip-1.mp4").querySelector('[data-testid="review-link-share"]'),
    ).toBeNull();
    // And no mint was attempted — the endpoint WRITES, so an unheld batch must
    // not touch it.
    expect(
      fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/review-link")),
    ).toHaveLength(0);
  });

  it("⛳ a brand deal whose approval is OFF shows no link row (owner 2026-10-23, \"do A\")", async () => {
    // Any brandId puts approval "in play" client-side, but the brand decides:
    // the server refuses the link with 409. The row must show nothing, never a
    // "Review link" copy that can only 409 again.
    gateRef.current = gate();
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u === "/api/posts") {
        return { ok: true, status: 201, json: async () => ({ id: "post-1" }) };
      }
      if (u.endsWith("/review-link")) {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: "Turn on Require approval to get a review link for this post." }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    const user = userEvent.setup();
    const view = renderPanel({
      campaigns: [{ ...CAMPAIGNS[0], brandId: "brand-1" }],
    });
    await stageAndArm(user, view, 1);
    await user.click(runButton());
    await screen.findByTestId("batch-summary");
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/review-link")),
      ).toHaveLength(1),
    );
    const row = rowFor("clip-1.mp4");
    expect(row.querySelector('[data-testid="review-link-share"]')).toBeNull();
    expect(row.textContent).not.toMatch(/Review link/);
  });

  it("⛳ a batch above 30 rows PACES the refetch — every row still gets its link", async () => {
    // Codex finding: `POST /api/posts/[id]/review-link` is rate-limited to
    // 30/min. A batch holds up to 50 rows, and the refetch used to fire one
    // request per planned row with no pacing at all — every row past the
    // 30th got a 429 and silently kept its not-yet-minted state. The fake
    // server below enforces that SAME 30-per-window budget (refusing call 31
    // unless the client has already paced itself with a wait), so this test
    // fails against the unpaced loop and passes once the refetch respects
    // the budget on the client.
    gateRef.current = gate();
    const ROWS = 35;
    let created = 0;
    let mintCalls = 0;
    let sleepCalls = 0;
    const reviewLinkSleep = vi.fn(async () => {
      sleepCalls += 1;
    });
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/posts") {
        created += 1;
        return { ok: true, status: 201, json: async () => ({ id: `post-${created}` }) };
      }
      const mint = /^\/api\/posts\/(.+)\/review-link$/.exec(u);
      if (mint && init?.method === "POST") {
        mintCalls += 1;
        if (mintCalls > 30 && sleepCalls === 0) {
          return { ok: false, status: 429, json: async () => ({ error: "Too many requests" }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            reviewLink: {
              state: "ACTIVE",
              url: `https://rippleugc.com/review/${mint[1]}`,
              expiresAt: new Date(Date.now() + 7 * 864e5).toISOString(),
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    const user = userEvent.setup();
    const view = renderPanel({ reviewLinkSleep });
    await stageAndArm(user, view, ROWS);

    await user.click(approvalToggle());
    await user.click(runButton());
    await screen.findByTestId("batch-summary");

    for (let i = 1; i <= ROWS; i += 1) {
      const row = rowFor(`clip-${i}.mp4`);
      await waitFor(() => {
        if (!row.querySelector('[data-testid="review-link-url"]')) {
          throw new Error(`row ${i} never got its review link`);
        }
      });
    }
    expect(mintCalls).toBe(ROWS);
    expect(sleepCalls).toBeGreaterThanOrEqual(1);
  }, 15_000);
});

// ═══════════════════════════════════════════════════════════════════════════
// ⛳ THE UGC DEAL, PER VIDEO
//
// Owner, 2026-08-10: *"campaign should be adjustable per video for batch upload
// with both plan and posting flows"*.
//
// The mechanism under test is the DEFAULT-BY-ABSENCE one: a row that never
// chose is not stored at all, so a batch-level change reaches it and cannot
// reach a row that did choose. That is the same "an explicit decision beats a
// default" rule the platform-selection work established.
// ═══════════════════════════════════════════════════════════════════════════

const TWO_DEALS = [
  CAMPAIGNS[0],
  {
    id: "c2",
    name: "Lumen",
    defaultHashtags: "#lumen #glow",
    connectedAccounts: CAMPAIGNS[0].connectedAccounts,
  },
];

/** Stage `n` files and land on the schedule screen with a deal picked. */
async function stageWithDeals(
  user: ReturnType<typeof userEvent.setup>,
  view: ReturnType<typeof render>,
  n: number,
  deal: string,
) {
  const input = view.container.querySelector(
    '[data-testid="batch-file-input"]',
  ) as HTMLInputElement;
  await user.upload(
    input,
    Array.from({ length: n }, (_, i) => videoFile(`clip-${i + 1}.mp4`)),
  );
  await user.click(screen.getByRole("button", { name: /Continue/ }));
  await pickOption(screen.getByLabelText("UGC Deal"), DEAL_NAMES[deal]);
}

const rowDeal = (filename: string) =>
  screen.getByLabelText(`UGC Deal for ${filename}`);

/** The dropdown rows show deal NAMES (DealOptionRow), so picks go by name. */
/**
 * A deal row is a DealOptionRow: its logo tile shows the deal's initial when
 * there is no logo, so the option's accessible name is "G Glow" (textContent "GGlow"). Anchored so
 * "Same as the batch: Glow" never matches.
 */
const DEAL_NAMES: Record<string, RegExp> = { c1: /^\S?\s?Glow$/, c2: /^\S?\s?Lumen$/ };

describe("⛳ the UGC Deal is adjustable per video", () => {
  it("a row that never chose FOLLOWS the batch deal, before and after it changes", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel({ campaigns: TWO_DEALS });
    await stageWithDeals(user, view, 2, "c1");

    // Nobody overrode anything → the batch's deal reaches both rows…
    await pickOption(screen.getByLabelText("UGC Deal"), DEAL_NAMES.c2);
    await user.click(runButton());

    await waitFor(() => expect(createCalls()).toHaveLength(2));
    for (const body of createBodies()) expect(body.campaignId).toBe("c2");
  });

  it("⛳ an overridden row KEEPS its deal when the batch default moves", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel({ campaigns: TWO_DEALS });
    await stageWithDeals(user, view, 2, "c1");

    // clip-2 is pinned to Lumen…
    await pickOption(rowDeal("clip-2.mp4"), DEAL_NAMES.c2);
    // …and the batch then moves to Lumen and back, which must not touch it.
    await pickOption(screen.getByLabelText("UGC Deal"), DEAL_NAMES.c2);
    await pickOption(screen.getByLabelText("UGC Deal"), DEAL_NAMES.c1);
    expect(selectedText(rowDeal("clip-2.mp4"))).toMatch(DEAL_NAMES.c2);

    await user.click(runButton());
    await waitFor(() => expect(createCalls()).toHaveLength(2));
    const [first, second] = createBodies();
    expect(first.campaignId).toBe("c1");
    expect(second.campaignId).toBe("c2");
  });

  it('⛳ an explicit "No UGC Deal" row does NOT inherit the batch deal', async () => {
    // ═══ THE APPROVAL HOLD RIDES ON THIS ═════════════════════════════════
    // `postNeedsApproval` (lib/approval/gate.ts) has two branches and the
    // BRAND one wins outright: a post that carries a brand-owned campaign is
    // gated by `campaign.requireApproval`, and the creator's own
    // `creatorRequireApproval` is never read. So a row the creator moved OFF
    // the deal that silently keeps the batch's id is not a cosmetic slip —
    // it is read through the wrong branch of the gate, against a flag the
    // creator does not control.
    //
    // "No UGC Deal" is a CHOICE, and it is not the same as never having
    // chosen: an absent row follows the batch, this one must not.
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel({ campaigns: TWO_DEALS });
    await stageWithDeals(user, view, 2, "c1");

    await pickOption(rowDeal("clip-1.mp4"), "No UGC Deal");
    expect(selectedText(rowDeal("clip-1.mp4"))).toBe("No UGC Deal");

    await user.click(runButton());
    await waitFor(() => expect(createCalls()).toHaveLength(2));
    const [first, second] = createBodies();
    // No deal at all → the route stores `campaignId: null` → the gate takes
    // its CREATOR branch and reads `creatorRequireApproval`.
    expect(first.campaignId).toBeUndefined();
    // …and the row that never chose still follows the batch.
    expect(second.campaignId).toBe("c1");
  });

  it("⛳ hashtags follow the ROW's deal, so deal A's tags never post under deal B", async () => {
    // The hashtag box is empty, so each row falls back to ITS OWN deal's
    // defaults. With one shared string, clip-2 would have carried Glow's.
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel({
      campaigns: [
        { ...CAMPAIGNS[0], defaultHashtags: "#glow" },
        TWO_DEALS[1],
      ],
    });
    await stageWithDeals(user, view, 2, "c1");
    await pickOption(rowDeal("clip-2.mp4"), DEAL_NAMES.c2);

    await user.click(runButton());
    await waitFor(() => expect(createCalls()).toHaveLength(2));
    const [first, second] = createBodies();
    expect(first.hashtags).toBe("#glow");
    expect(second.hashtags).toBe("#lumen #glow");
  });

  it("⛳ typed hashtags still win for the whole batch", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel({
      campaigns: [{ ...CAMPAIGNS[0], defaultHashtags: "#glow" }, TWO_DEALS[1]],
    });
    await stageWithDeals(user, view, 2, "c1");
    await pickOption(rowDeal("clip-2.mp4"), DEAL_NAMES.c2);
    await user.type(
      screen.getByLabelText("Hashtags for the batch"),
      "#mine",
    );

    await user.click(runButton());
    await waitFor(() => expect(createCalls()).toHaveLength(2));
    for (const body of createBodies()) expect(body.hashtags).toBe("#mine");
  });

  it("⛳ ACCOUNTS STAY SHARED — the deal varies, the destinations do not", async () => {
    // Pinned deliberately: `POST /api/posts` scopes accounts to the USER, never
    // to the campaign, so a per-row deal does NOT re-scope where a video goes.
    // If that ever changes, this is the test that has to change with it.
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel({ campaigns: TWO_DEALS });
    await stageWithDeals(user, view, 2, "c1");
    await pickOption(rowDeal("clip-2.mp4"), DEAL_NAMES.c2);

    await user.click(runButton());
    await waitFor(() => expect(createCalls()).toHaveLength(2));
    for (const body of createBodies()) {
      expect(body.accountIds).toEqual(["acc-1"]);
    }
    // And the copy does not promise something the UI no longer does.
    expect(
      screen.queryByText(/One set of accounts for the whole batch\./),
    ).toBeNull();
  });

  it("the concept is called a UGC Deal on this screen, not a Campaign", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    const view = renderPanel({ campaigns: TWO_DEALS });
    await stageWithDeals(user, view, 1, "c1");

    expect(screen.getByLabelText("UGC Deal")).toBeInTheDocument();
    // Once on the batch select and once on the row's — both had to be renamed.
    // The options only mount while a dropdown is open (owner 2026-10-29: the
    // native <select> became the app's dropdown), so open each one in turn.
    for (const label of ["UGC Deal", "UGC Deal for clip-1.mp4"]) {
      const names = openOptions(screen.getByLabelText(label)).map((o) => o.textContent);
      expect(names).toContain("No UGC Deal");
      closeOptions();
    }
    expect(screen.queryByText("No campaign")).toBeNull();
  });
});


// Spec change 2026-10-21 (owner: "disable the credits system except for
// editing"): posting is free on every plan and every deal, so the batch never
// quotes, gates on, or explains a posting cost. Replaces the "batch credit
// cost disclosure" cases.
it("never quotes or gates on a posting cost, even for an old boosted deal", async () => {
  const user = userEvent.setup();
  const view = renderPanel();
  await stageAndArm(user, view, 2);
  expect(runButton()).not.toBeDisabled();
  expect(runButton()).toHaveTextContent(/^Schedule 2 videos$/);
  expect(screen.queryByTestId("batch-post-cost")).toBeNull();
  expect(document.body.textContent).not.toMatch(/credit|boosted|warmup/i);
});
