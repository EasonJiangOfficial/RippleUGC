// @vitest-environment jsdom
/**
 * ⛳ THE PREMIUM RAIL IN THE PLANNER SLIDEOUT — the OTHER of the two compose
 * surfaces, and the one that reaches the server on TWO different verbs.
 *
 * The guided composer's wiring has its own file. This one exists because the
 * slideout finalizes through `POST /api/posts` for a brand-new post and through
 * `PATCH /api/posts/{id}` for a planner-pre-created blank draft — and
 * `PLANNER_OPTIMISTIC_DRAFTS` defaults ON, so the PATCH is the path most posts
 * actually take. A flag wired into only one of the two branches would look
 * correct in a screenshot and be inert for the majority of real posts, which is
 * precisely the trap `creatorRequireApproval` fell into and is documented for on
 * that same request body.
 *
 * What is pinned:
 *   1. the control renders on the COMPOSE form (both new and blank-draft) and
 *      NOT on a filled post — a filled row's rail is frozen server-side, so a
 *      control there would do nothing;
 *   2. it is OFF on open, on every entry, including a slideout instance reused
 *      for a second post;
 *   3. the DEFAULT submit carries NO `premiumRail` key on EITHER verb;
 *   4. an opt-in carries `premiumRail: true` on BOTH verbs;
 *   5. a hidden control (ineligible tier, unconfigured partner) cannot send it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { createFakeXHR } from "./helpers/fake-xhr";
import {
  PREMIUM_RAIL_CREDIT_COST,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "user-1", email: "u@example.com" } },
    status: "authenticated",
  }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const TOGGLE = "planner-premium-rail-toggle";

const IG_ACCOUNT = {
  id: "acc-ig-1",
  platform: "INSTAGRAM",
  username: "iggy",
  tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

const OWN_CAMPAIGN = {
  id: "camp-1",
  name: "Personal Brand",
  color: "#3b82f6",
  connectedAccounts: [IG_ACCOUNT],
  brandId: null,
  requiredPlatforms: [],
  // ⬅️ 2026-08-12: premium posting requires a BOOSTED campaign. This file is
  // about whether the toggle reaches BOTH verbs, not about the campaign gate
  // itself (that suite is premium-rail-control.test.tsx), so boosted by
  // default.
  fulfilment: "BOOSTED" as const,
};

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Personal Brand",
    campaignColor: "#3b82f6",
    campaignAccounts: [IG_ACCOUNT],
    campaigns: [OWN_CAMPAIGN],
    // Far future so the 9:00 AM prefill is always a valid schedule time.
    prefillDate: "2030-06-09",
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

/** A planner-pre-created draft: a real row with a video and NO TARGETS. */
function blankDraft(over: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "Morning routine w/ the new serum",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2030-06-10T12:00:00.000Z",
    createdAt: "2030-06-09T12:00:00.000Z",
    video: {
      id: "vid-1",
      filename: "serum.mp4",
      sizeBytes: "1048576",
      mimeType: "video/mp4",
    },
    videoUrl: null,
    campaign: {
      id: "camp-1",
      name: "Personal Brand",
      color: "#3b82f6",
      brandId: null,
    },
    creatorRequireApproval: false,
    targets: [],
    totalViews: 0,
    revenue: null,
    logs: [],
    ...over,
  };
}

/** A filled post — renders the existing-post view, not the compose form. */
function filledPost(over: Record<string, unknown> = {}) {
  return blankDraft({
    targets: [
      {
        id: "t-1",
        status: "SCHEDULED",
        publishedAt: null,
        viewCount: null,
        platformPostId: null,
        connectedAccount: IG_ACCOUNT,
        metrics: null,
      },
    ],
    ...over,
  });
}

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "MAX",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 50,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];

function stubServer(post: Record<string, unknown> | null, railGate: PremiumRailGate) {
  vi.stubGlobal("EventSource", FakeEventSource);
  // The upload PUT is an XHR, not a `fetch` — see helpers/fake-xhr.ts.
  vi.stubGlobal("XMLHttpRequest", createFakeXHR() as unknown as typeof XMLHttpRequest);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      let body: Record<string, unknown> | null = null;
      if (init?.body && typeof init.body === "string") {
        try {
          body = JSON.parse(init.body) as Record<string, unknown>;
        } catch {
          body = null;
        }
      }
      calls.push({ url, method, body });

      if (url.includes("/api/posts/premium-rail")) {
        return { ok: true, json: async () => railGate } as Response;
      }
      if (url.includes("/api/videos/presign")) {
        return {
          ok: true,
          json: async () => ({
            videoId: "vid-new",
            uploadUrl: "https://upload.invalid/put",
          }),
        } as Response;
      }
      if (url.includes("upload.invalid")) {
        return { ok: true, json: async () => ({}) } as Response;
      }
      if (post && url.includes("/api/posts/post-1")) {
        return { ok: true, json: async () => post } as Response;
      }
      if (url.includes("/api/posts")) {
        return { ok: true, json: async () => ({ id: "post-new" }) } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  calls = [];
  vi.unstubAllGlobals();
});

/** The compose-form PATCH/POST that finalizes the post (never an autosave). */
function finalizeCall(): Call | undefined {
  return calls.find(
    (c) =>
      (c.method === "PATCH" || c.method === "POST") &&
      c.url.includes("/api/posts") &&
      !!c.body &&
      ("postToAccountIds" in c.body || "accountIds" in c.body),
  );
}

/** Attach a video through the portal-mounted file input, then press Schedule. */
function attachAndSubmit() {
  const fileInput = document.body.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  const file = new File(["x"], "clip.mp4", { type: "video/mp4" });
  Object.defineProperty(fileInput, "files", { value: [file] });
  fireEvent.change(fileInput);
  fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));
}

describe("where the control lives", () => {
  it("renders on the NEW-post compose form", async () => {
    stubServer(null, gate());
    render(<PlannerSlideout {...slideoutProps()} />);
    expect(await screen.findByTestId(TOGGLE)).toBeTruthy();
  });

  it("renders on a BLANK-DRAFT compose form — the primary compose path", async () => {
    stubServer(blankDraft(), gate());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    expect(await screen.findByTestId(TOGGLE)).toBeTruthy();
  });

  it("does NOT render on a FILLED post — its rail is frozen server-side", async () => {
    // `PATCH /api/posts/[id]` ignores the flag once the row has a publishJobId
    // or a handoff marker, so a control there would be a switch that does
    // nothing. Absence is the honest answer.
    stubServer(filledPost(), gate());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    await screen.findByTestId("existing-creator-require-approval-toggle");
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
  });

  it("does NOT render on a HELD draft — the server freezes the rail there", async () => {
    // A PENDING_APPROVAL row carries publishJobId = NULL and publishHandoff =
    // NULL, so `PATCH /api/posts/[id]`'s status lock is what ignores the flag;
    // the brand /approve routes from the column and does not re-charge. A
    // control the server ignores is a switch that does nothing.
    stubServer(blankDraft({ status: "PENDING_APPROVAL", creatorRequireApproval: true }), gate());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    await screen.findByTestId("creator-require-approval-toggle");
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
  });

  // ⛳ POLARITY FLIPPED 2026-08-15 (owner: "for boosted campaigns boosted
  // posting should be selected on default and should allow the user to switch
  // to normal posting if they wanted"). `OWN_CAMPAIGN` is BOOSTED, so ON is
  // now the correct opening state HERE. The absolute "stays free unless asked"
  // guarantee has not gone anywhere — it moved to the NORMAL case below, which
  // is where it still holds unconditionally.
  it("is ON on open — the campaign is BOOSTED", async () => {
    stubServer(null, gate());
    render(<PlannerSlideout {...slideoutProps()} />);
    // The default is applied once the GATE lands (deciding before it would
    // evaluate affordability against `null`), so this waits rather than
    // asserting on first paint.
    await waitFor(() =>
      expect(screen.getByTestId(TOGGLE)).toHaveAttribute("aria-checked", "true"),
    );
  });

  it("⛔ is OFF on open on a NORMAL campaign — the paid rail stays opt-in", async () => {
    stubServer(null, gate());
    render(
      <PlannerSlideout
        {...slideoutProps({
          campaigns: [{ ...OWN_CAMPAIGN, fulfilment: "NORMAL" as const }],
        })}
      />,
    );
    expect(await screen.findByTestId(TOGGLE)).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("⛔ is OFF on open when the creator cannot AFFORD it, boosted or not", async () => {
    // The hole a naive "boosted ⇒ on" default opens: `PremiumRailControl` only
    // locks a blocked toggle while it is OFF, so a defaulted-ON creator who is
    // short on credits could not be locked and would eat a 402 at submit.
    stubServer(null, gate({ balanceCredits: 0 }));
    render(<PlannerSlideout {...slideoutProps()} />);
    expect(await screen.findByTestId(TOGGLE)).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("re-opening on a DIFFERENT slot does not inherit the last post's choice", async () => {
    // The planner reuses one instance across day cells. An inherited CHOICE —
    // in either direction — would decide a new post's rail from an unrelated
    // one. Post 1 is switched to normal; post 2 must come back to this
    // campaign's default rather than staying where post 1 was left.
    stubServer(null, gate());
    const view = render(<PlannerSlideout {...slideoutProps()} />);
    await waitFor(() =>
      expect(screen.getByTestId(TOGGLE)).toHaveAttribute("aria-checked", "true"),
    );
    fireEvent.click(screen.getByTestId(TOGGLE));
    await waitFor(() =>
      expect(screen.getByTestId(TOGGLE)).toHaveAttribute("aria-checked", "false"),
    );

    view.rerender(<PlannerSlideout {...slideoutProps({ prefillDate: "2030-07-14" })} />);
    await waitFor(() =>
      expect(screen.getByTestId(TOGGLE)).toHaveAttribute("aria-checked", "true"),
    );
  });
});

describe("⛳ WHAT REACHES THE SERVER — both verbs", () => {
  it("new post (POST): switched to normal ⇒ NO premiumRail key", async () => {
    stubServer(null, gate());
    render(<PlannerSlideout {...slideoutProps()} />);
    // Boosted campaign ⇒ starts ON; switching it off must produce the exact
    // same free-rail request an un-migrated client sends: no key at all.
    // Wait for the default to LAND before clicking — clicking first would turn
    // it on from the pre-gate false and the default would then confirm it,
    // which tests the opposite of what this asserts.
    await waitFor(() =>
      expect(screen.getByTestId(TOGGLE)).toHaveAttribute("aria-checked", "true"),
    );
    fireEvent.click(screen.getByTestId(TOGGLE));
    attachAndSubmit();

    await waitFor(() => expect(finalizeCall()).toBeDefined());
    expect(finalizeCall()!.method).toBe("POST");
    expect(finalizeCall()!.body).not.toHaveProperty("premiumRail");
  });

  it("new post (POST): the boosted default ⇒ premiumRail: true", async () => {
    stubServer(null, gate());
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByTestId(TOGGLE);
    attachAndSubmit();

    await waitFor(() => expect(finalizeCall()).toBeDefined());
    expect(finalizeCall()!.body).toHaveProperty("premiumRail", true);
  });

  it("blank draft (PATCH): the boosted default ⇒ premiumRail: true", async () => {
    // The verb most posts take. Wiring only the POST above would leave this
    // green-looking and inert.
    stubServer(blankDraft(), gate());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    // Wait for the default to have SETTLED, not merely for the control to
    // exist: loading the draft re-decides this slot's rail, so submitting on
    // the first paint would race that decision.
    await waitFor(() =>
      expect(screen.getByTestId(TOGGLE)).toHaveAttribute("aria-checked", "true"),
    );
    fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));

    await waitFor(() => expect(finalizeCall()).toBeDefined());
    expect(finalizeCall()!.method).toBe("PATCH");
    expect(finalizeCall()!.url).toContain("/api/posts/post-1");
    expect(finalizeCall()!.body).toHaveProperty("premiumRail", true);
  });

  it("blank draft (PATCH): switched to normal ⇒ NO premiumRail key, so the column is untouched", async () => {
    stubServer(blankDraft(), gate());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    await waitFor(() =>
      expect(screen.getByTestId(TOGGLE)).toHaveAttribute("aria-checked", "true"),
    );
    fireEvent.click(screen.getByTestId(TOGGLE));
    fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));

    await waitFor(() => expect(finalizeCall()).toBeDefined());
    expect(finalizeCall()!.body).not.toHaveProperty("premiumRail");
  });
});

describe("a hidden control cannot send the flag", () => {
  it("unconfigured partner: no control, and no key in the body", async () => {
    // The state of every environment today.
    stubServer(null, gate({ railAvailable: false }));
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByTestId("post-now-switch");
    expect(screen.queryByTestId(TOGGLE)).toBeNull();

    attachAndSubmit();
    await waitFor(() => expect(finalizeCall()).toBeDefined());
    expect(finalizeCall()!.body).not.toHaveProperty("premiumRail");
  });

  it("ineligible tier: no control", async () => {
    stubServer(null, gate({ plan: "LITE", planEligible: false, creditMetered: false }));
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByTestId("post-now-switch");
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
  });

  it("GUARDS THE GUARD — the same flow DOES render it on a good gate", async () => {
    stubServer(null, gate());
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByTestId("post-now-switch");
    expect(await screen.findByTestId(TOGGLE)).toBeTruthy();
  });
});
