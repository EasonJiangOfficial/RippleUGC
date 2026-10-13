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
 * ⚠️ THIS FILE PINNED THE OPPOSITE UNTIL 2026-08-30. Its first case was "the
 * per-post rail toggle is gone / never renders on the compose form", which was
 * the owner's 2026-08-15 ruling ("a boosted campaign only boost-posts"). The
 * owner SUPERSEDED that on 2026-08-29, four times: *"for boosted camapigns they
 * should be able to post normally with api or boosted, with boosted posting
 * being defualt on toggle, nomral campagins can only post normally"*. The
 * assertions below moved with the ruling; nothing here was weakened, and the
 * two stamp cases are unchanged because the DEFAULT is still boosted.
 *
 * What is pinned:
 *   1. the toggle renders on the compose form of a BOOSTED deal;
 *   2. the DEFAULT submit still carries `premiumRail: true` on BOTH verbs —
 *      the queued-post guarantee, and the reason the server's absent-choice
 *      default is `?? true`;
 *   3. an explicit NORMAL pick carries `premiumRail: false` on BOTH verbs.
 *      Omitting the key instead would read as "never chose" and put the post
 *      straight back on the boosted rail, charged.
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

vi.mock("@/components/posts/PostEditRequestSection", () => ({
  PostEditRequestSection: ({ canRaiseRequest }: { canRaiseRequest: boolean }) => (
    <section aria-label="Editing request history">
      {canRaiseRequest && <button>Send this to an editor</button>}
    </section>
  ),
}));

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const TOGGLE = "post-rail-toggle";

const IG_ACCOUNT = {
  id: "acc-ig-1",
  platform: "INSTAGRAM",
  username: "iggy",
  boostedFacebookCrosspost: null, tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

/**
 * ⛳ THE BOOSTED RAIL'S ACCOUNT. Added 2026-08-31, when the account list
 * started following the toggle: a boosted deal now holds TWO sets of accounts
 * and each rail lists only its own (`accountMatchesRail`). A fixture with only
 * an API account describes a boosted deal whose boosted rail is EMPTY — a real
 * and separately handled screen, but not the one these tests are about. The
 * partner handle is what makes this a boosted deal that can actually
 * boost-post, which is the premise every assertion here rests on.
 */
const PARTNER_ACCOUNT = {
  id: "acc-partner-1",
  platform: "INSTAGRAM",
  username: "iggy.partner",
  boostedFacebookCrosspost: null, tokenExpiresAt: null,
  provider: "PARTNER",
};

const OWN_CAMPAIGN = {
  id: "camp-1",
  name: "Personal Brand",
  color: "#3b82f6",
  connectedAccounts: [IG_ACCOUNT, PARTNER_ACCOUNT],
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
    campaignAccounts: [IG_ACCOUNT, PARTNER_ACCOUNT],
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

describe("scheduled finished-video editor handoff", () => {
  it.each([false, true])("keeps history but hides new editor requests on rail %s", async premiumRail => {
    stubServer(filledPost({ premiumRail }), gate());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    expect(await screen.findByRole("region", { name: "Editing request history" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send this to an editor" })).toBeNull();
  });
});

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

/**
 * Move the rail control to NORMAL.
 *
 * ⛳ A SEGMENTED RADIO GROUP SINCE 2026-08-31. Owner, verbatim: *"This is not
 * the type of toggle I want... It should just be like both of them are there
 * and then you switch between them"*. So the move is "click the NORMAL
 * segment", not "click the switch", and the armed rail is the native `checked`
 * of a radio rather than `aria-checked` on a `role="switch"`. Same assertion,
 * different control.
 */
const railRadio = (rail: "BOOSTED" | "NORMAL") =>
  screen.getByTestId(`${TOGGLE}-${rail}`) as HTMLInputElement;

async function chooseNormalRail() {
  await screen.findByTestId(TOGGLE);
  expect(railRadio("BOOSTED").checked).toBe(true);
  fireEvent.click(railRadio("NORMAL"));
  await waitFor(() => expect(railRadio("NORMAL").checked).toBe(true));
}

describe("the per-post rail toggle", () => {
  it("hides Post now initially on Boosted", async () => {
    stubServer(null, gate());
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByTestId(TOGGLE);
    expect(screen.queryByTestId("post-now-toggle")).toBeNull();
  });

  it("clears Native immediate intent when switching to Boosted and does not restore it on switchback", async () => {
    stubServer(null, gate());
    render(<PlannerSlideout {...slideoutProps()} />);
    await chooseNormalRail();
    const approval = screen.queryByTestId("creator-require-approval-toggle");
    if (approval?.getAttribute("aria-checked") === "true") fireEvent.click(approval);
    fireEvent.click(screen.getByTestId("post-now-switch"));
    expect(screen.getByTestId("post-now-switch")).toHaveAttribute("aria-checked", "true");
    fireEvent.click(railRadio("BOOSTED"));
    expect(screen.queryByTestId("post-now-toggle")).toBeNull();
    expect(screen.getByText("Select date & time")).toBeTruthy();
    expect(finalizeCall()).toBeUndefined();
    fireEvent.click(railRadio("NORMAL"));
    expect(screen.getByTestId("post-now-switch")).toHaveAttribute("aria-checked", "false");
  });

  it("renders on the compose form of a boosted deal", async () => {
    stubServer(null, gate());
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByRole("button", { name: /schedule post/i });
    expect(await screen.findByTestId(TOGGLE)).toBeTruthy();
  });

  it("a BOOSTED campaign stamps premiumRail: true on POST", async () => {
    stubServer(null, gate());
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByRole("button", { name: /schedule post/i });
    attachAndSubmit();
    await waitFor(() => expect(finalizeCall()).toBeTruthy());
    expect(finalizeCall()?.body?.premiumRail).toBe(true);
    expect(finalizeCall()?.body?.postNow).toBe(false);
    expect(new Date(String(finalizeCall()?.body?.scheduledAt)).getTime()).toBeGreaterThan(Date.now() + 3 * 60 * 60 * 1000);
  });

  it("a BOOSTED blank draft stamps premiumRail: true on PATCH", async () => {
    stubServer(blankDraft(), gate());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    await screen.findByRole("button", { name: /schedule post/i });
    // The fixture already has a video, so there is no file input to attach.
    fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));
    await waitFor(() => expect(finalizeCall()).toBeTruthy());
    expect(finalizeCall()?.method).toBe("PATCH");
    expect(finalizeCall()?.body?.premiumRail).toBe(true);
  });

  // ⚠️ AN EXPLICIT `false`, NOT AN OMITTED KEY, ON BOTH VERBS. The server
  // resolves an ABSENT choice with `?? true` (`stampPremiumRail`), so a
  // composer that expressed "normal" by sending nothing would be charged for
  // the boosted rail it just opted out of.
  it("an explicit NORMAL pick sends premiumRail: false on POST", async () => {
    stubServer(null, gate());
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByRole("button", { name: /schedule post/i });
    await chooseNormalRail();
    attachAndSubmit();
    await waitFor(() => expect(finalizeCall()).toBeTruthy());
    expect(finalizeCall()?.body?.premiumRail).toBe(false);
  });

  it("an explicit NORMAL pick sends premiumRail: false on PATCH", async () => {
    stubServer(blankDraft(), gate());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    await screen.findByRole("button", { name: /schedule post/i });
    await chooseNormalRail();
    fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));
    await waitFor(() => expect(finalizeCall()).toBeTruthy());
    expect(finalizeCall()?.method).toBe("PATCH");
    expect(finalizeCall()?.body?.premiumRail).toBe(false);
  });
});
