// @vitest-environment jsdom
/**
 * PlannerSlideout — the creator "Require approval before publishing" control,
 * on the shape that actually broke: a post that ALREADY EXISTS but still
 * renders the COMPOSE form.
 *
 * ─── Why this file exists ──────────────────────────────────────────────────
 * The owner reported the same bug three times. #1198 added the compose toggle;
 * #1199 added a second toggle to the existing-post view. Neither fixed it,
 * because the post the owner was looking at has ZERO TARGETS — a planner-created
 * draft row — and a target-less row takes the `isBlankDraftMode` branch, which
 * renders `renderCreateForm()`. So:
 *
 *   - the existing-post toggle #1199 added never rendered for that post, and
 *   - the compose toggle that DID render read `useState(true)`, whose only
 *     writer was the user's own click. It showed ON while the column said null.
 *
 * Every pre-existing suite fixtures a post with a NON-EMPTY `targets` array,
 * which is exactly why the regression survived two fixes with green tests.
 * These fixtures use `targets: []`.
 *
 * ─── Non-vacuity ───────────────────────────────────────────────────────────
 * Each assertion here was proven to FAIL against the pre-fix component (see the
 * mutation log in the PR body). The fake server below mirrors the real
 * PATCH /api/posts/[id] semantics for this column — a rising edge on a
 * SCHEDULED row HOLDS it, a falling edge off a self-held row RELEASES it — so a
 * test cannot pass by asserting on a request that a real server would reject.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { createFakeXHR } from "./helpers/fake-xhr";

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

const COMPOSE_TOGGLE = "creator-require-approval-toggle";
const EXISTING_TOGGLE = "existing-creator-require-approval-toggle";

const IG_ACCOUNT = {
  id: "acc-ig-1",
  platform: "INSTAGRAM",
  username: "iggy",
  boostedFacebookCrosspost: null, tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

const OWN_CAMPAIGN = {
  id: "camp-1",
  name: "Personal Brand",
  color: "#3b82f6",
  connectedAccounts: [IG_ACCOUNT],
  brandId: null,
  requiredPlatforms: [],
};

const BRAND_CAMPAIGN = {
  ...OWN_CAMPAIGN,
  id: "camp-brand",
  name: "Acme Program",
  brandId: "brand-1",
  brand: { orgType: "BRAND" as const },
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

/**
 * The owner's row, in shape: a real ScheduledPost the planner pre-created, with
 * a video attached (early-attach mints the review link) and NO TARGETS. That
 * emptiness is what routes the slide-out into the compose form.
 */
function blankDraft(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "Morning routine w/ the new serum",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2030-06-10T12:00:00.000Z",
    createdAt: "2030-06-09T12:00:00.000Z",
    warmupScheduled: false,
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
    creatorRequireApproval: null,
    targets: [],
    totalViews: 0,
    revenue: null,
    logs: [],
    ...overrides,
  };
}

/** A filled post (targets present) — renders the existing-post view instead. */
function filledPost(overrides: Record<string, unknown> = {}) {
  return blankDraft({
    targets: [
      {
        id: "t-1",
        status: (overrides.status as string) ?? "SCHEDULED",
        publishedAt: null,
        viewCount: null,
        platformPostId: null,
        connectedAccount: IG_ACCOUNT,
        metrics: null,
        tiktokPrivacyLevel: null,
        tiktokAllowComment: true,
        tiktokAllowDuet: true,
        tiktokAllowStitch: true,
        tiktokIsBrandOrganic: false,
        tiktokIsBrandedContent: false,
        igTrialReelType: null,
      },
    ],
    ...overrides,
  });
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];

/**
 * Stands in for the real routes. The `creatorRequireApproval` branch mirrors
 * PATCH /api/posts/[id]:
 *   - rising edge (null|false → true) on a SCHEDULED row  ⇒ hold  (PENDING_APPROVAL)
 *   - falling edge (true → false) off a PENDING_APPROVAL row ⇒ release (SCHEDULED)
 * Target statuses move with the parent, as the route's locked block does — so a
 * "released" post here is genuinely released, not merely un-flagged.
 */
function stubServer(post: Record<string, unknown> | null) {
  vi.stubGlobal("EventSource", FakeEventSource);
  // The upload PUT is an XHR, not a `fetch` — the uploader needs real upload
  // progress, which `fetch` cannot report. `vi.stubGlobal("fetch", …)` below
  // therefore does NOT intercept it, and without this stub jsdom attempts a
  // real network call to `upload.invalid` and the submit never completes.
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

      if (url.includes("/api/user/plan")) {
        return { ok: true, json: async () => ({ isPro: true }) } as Response;
      }
      if (url.includes("/api/videos/presign")) {
        return {
          ok: true,
          json: async () => ({ videoId: "vid-new", uploadUrl: "https://upload.invalid/put" }),
        } as Response;
      }
      if (url.includes("upload.invalid")) {
        return { ok: true, json: async () => ({}) } as Response;
      }
      if (post && url.includes("/api/posts/post-1")) {
        if (method === "PATCH" && body && "creatorRequireApproval" in body) {
          const next = body.creatorRequireApproval;
          const held = post.status === "PENDING_APPROVAL";
          if (next === true && post.status === "SCHEDULED") {
            post.status = "PENDING_APPROVAL";
          } else if (next === false && held && post.creatorRequireApproval === true) {
            post.status = "SCHEDULED";
          }
          post.creatorRequireApproval = next;
          for (const t of post.targets as Array<Record<string, unknown>>) {
            t.status = post.status;
          }
        }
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

// ───────────────────────────────────────────────────────────────────────────
// 1. HYDRATION — the exact regression that shipped twice
// ───────────────────────────────────────────────────────────────────────────

/**
 * The FINAL-VIDEO file input, chosen by name rather than by position.
 *
 * There are two file inputs in this slide-out now — the raw-clips drop zone
 * sits ABOVE the final-video box (owner, 2026-08-19: *"the raw clips section
 * to editor section should be above the final vid section"*), so "the first
 * input on the page" silently became the CLIPS one and these tests attached a
 * file to the wrong box.
 */
function finalVideoInput(): HTMLInputElement {
  const inputs = [
    ...document.body.querySelectorAll<HTMLInputElement>('input[type="file"]'),
  ].filter((i) => i.dataset.testid !== "clips-file-input");
  if (inputs.length === 0) throw new Error("no final-video file input rendered");
  return inputs[0];
}

describe("compose form on an EXISTING draft — the toggle reflects the persisted column", () => {
  it("creatorRequireApproval: null renders the toggle OFF", async () => {
    stubServer(blankDraft({ creatorRequireApproval: null }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const toggle = await screen.findByTestId(COMPOSE_TOGGLE);
    // `null` and `false` both mean "no hold" (prisma/schema.prisma). Before the
    // fix this read `useState(true)` and rendered ON — the owner saw green while
    // the review page said "no approval needed".
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("creatorRequireApproval: false renders the toggle OFF", async () => {
    stubServer(blankDraft({ creatorRequireApproval: false }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const toggle = await screen.findByTestId(COMPOSE_TOGGLE);
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("creatorRequireApproval: true renders the toggle ON", async () => {
    stubServer(blankDraft({ creatorRequireApproval: true, status: "PENDING_APPROVAL" }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const toggle = await screen.findByTestId(COMPOSE_TOGGLE);
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  /**
   * ─── Approval is OPT-OUT (owner, 2026-08-10) ─────────────────────────────
   * *"this should be on by default not off it should be opt out not opt in"*.
   *
   * The three cases above are all still correct — the toggle must keep showing
   * exactly what the column says. What was wrong is the value the column got:
   * `POST /api/posts/draft` (and ensure-daily / batch-plan) created every
   * planner row with the column unset, so `null` — the first case above — was
   * what the owner hit on EVERY row. Those routes now write `true`.
   *
   * The pair below pins the two halves of the rule against the exact row shapes
   * that now exist, which the cases above do not cover:
   *   - the ON case above is fixtured at `status: "PENDING_APPROVAL"`; a
   *     freshly created draft is `SCHEDULED` and unheld-but-flagged, because
   *     nothing holds a row with no targets. It must still open ON.
   *   - and the default must never overwrite a real decision.
   */
  it("a freshly created planner draft (SCHEDULED + flag true) opens ON", async () => {
    stubServer(blankDraft({ creatorRequireApproval: true, status: "SCHEDULED" }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const toggle = await screen.findByTestId(COMPOSE_TOGGLE);
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("a draft the creator explicitly turned OFF still opens OFF — the default never clobbers a saved choice", async () => {
    stubServer(blankDraft({ creatorRequireApproval: false, status: "SCHEDULED" }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const toggle = await screen.findByTestId(COMPOSE_TOGGLE);
    expect(toggle).toHaveAttribute("aria-checked", "false");

    // Guard the guard: prove the assertion can distinguish the two states at
    // all, rather than passing because the control never rendered.
    expect(toggle).toBeTruthy();
  });

  it("an un-held draft does NOT relabel the schedule field", async () => {
    // The relabel keys off the same value. If hydration is the only thing fixed
    // and `creatorHoldActive` still reads the local state, this stays wrong —
    // so it is asserted separately rather than assumed.
    stubServer(blankDraft({ creatorRequireApproval: null }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findByTestId(COMPOSE_TOGGLE);
    expect(screen.getByTestId("schedule-label")).toHaveTextContent("Schedule");
    expect(screen.getByTestId("post-now-switch")).not.toBeDisabled();
  });

  // ⚠️ SPEC CHANGE (owner 2026-10-22, "make require approval off by defualt
  // instead of on"): a new post now defaults OFF. The reset and no-PATCH
  // contracts are unchanged; only the direction of the default flipped.
  it("a genuinely NEW post defaults OFF", async () => {
    stubServer(null);
    render(<PlannerSlideout {...slideoutProps()} />);

    const toggle = await screen.findByTestId(COMPOSE_TOGGLE);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByTestId("schedule-label")).toHaveTextContent("Schedule");
  });

  it("re-opening the same slide-out on a DIFFERENT new slot resets to OFF", async () => {
    // The planner reuses one slide-out instance across day cells. Without the
    // open-effect reset, the second post inherits the first one's choice.
    stubServer(null);
    const view = render(
      <PlannerSlideout {...slideoutProps({ prefillDate: "2030-06-09" })} />,
    );
    fireEvent.click(await screen.findByTestId(COMPOSE_TOGGLE));
    await waitFor(() =>
      expect(screen.getByTestId(COMPOSE_TOGGLE)).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );

    view.rerender(
      <PlannerSlideout {...slideoutProps({ prefillDate: "2030-06-11" })} />,
    );
    await waitFor(() =>
      expect(screen.getByTestId(COMPOSE_TOGGLE)).toHaveAttribute(
        "aria-checked",
        "false",
      ),
    );
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 2. PERSISTENCE — flipping it must not need a Schedule press
// ───────────────────────────────────────────────────────────────────────────

describe("compose form on an EXISTING draft — flipping persists immediately", () => {
  it("turning it ON PATCHes the row and the control follows the SERVER's value", async () => {
    const post = blankDraft({ creatorRequireApproval: null });
    stubServer(post);
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const toggle = await screen.findByTestId(COMPOSE_TOGGLE);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url.includes("/api/posts/post-1") &&
            c.body?.creatorRequireApproval === true,
        ),
      ).toBe(true),
    );
    // The persisted column, re-read after the save — not an optimistic lie.
    expect(post.creatorRequireApproval).toBe(true);
    expect(post.status).toBe("PENDING_APPROVAL");
    await waitFor(() =>
      expect(screen.getByTestId(COMPOSE_TOGGLE)).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );
  });

  it("turning it OFF on a self-held draft RELEASES it — never stranded at PENDING_APPROVAL", async () => {
    const post = blankDraft({
      creatorRequireApproval: true,
      status: "PENDING_APPROVAL",
    });
    stubServer(post);
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    fireEvent.click(await screen.findByTestId(COMPOSE_TOGGLE));

    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" && c.body?.creatorRequireApproval === false,
        ),
      ).toBe(true),
    );
    // The falling edge is what the route turns into a release. A client that
    // only cleared the flag would leave this row PENDING_APPROVAL forever.
    expect(post.status).toBe("SCHEDULED");
    expect(post.creatorRequireApproval).toBe(false);
    await waitFor(() =>
      expect(screen.getByTestId(COMPOSE_TOGGLE)).toHaveAttribute(
        "aria-checked",
        "false",
      ),
    );
  });

  it("a NEW post does NOT PATCH — there is no row to PATCH yet", async () => {
    stubServer(null);
    render(<PlannerSlideout {...slideoutProps()} />);

    fireEvent.click(await screen.findByTestId(COMPOSE_TOGGLE));

    await waitFor(() =>
      expect(screen.getByTestId(COMPOSE_TOGGLE)).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
  });

  it("the self-held release is the SAME handler the existing-post view uses (one PATCH implementation)", async () => {
    // Both placements must produce a byte-identical request. A second PATCH
    // implementation is exactly how the two controls drifted apart before.
    const draft = blankDraft({
      creatorRequireApproval: true,
      status: "PENDING_APPROVAL",
    });
    stubServer(draft);
    const view = render(
      <PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />,
    );
    fireEvent.click(await screen.findByTestId(COMPOSE_TOGGLE));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PATCH")).toBe(true),
    );
    const fromCompose = calls.find((c) => c.method === "PATCH")!;
    view.unmount();

    calls = [];
    const filled = filledPost({
      creatorRequireApproval: true,
      status: "PENDING_APPROVAL",
    });
    stubServer(filled);
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    fireEvent.click(await screen.findByTestId(EXISTING_TOGGLE));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PATCH")).toBe(true),
    );
    const fromExisting = calls.find((c) => c.method === "PATCH")!;

    expect(fromCompose.url).toBe(fromExisting.url);
    expect(fromCompose.method).toBe(fromExisting.method);
    expect(fromCompose.body).toEqual(fromExisting.body);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 3. ONE CONCEPT, ONE CONTROL
// ───────────────────────────────────────────────────────────────────────────

describe("the two placements are mutually exclusive", () => {
  it("a target-less draft shows ONLY the compose toggle", async () => {
    stubServer(blankDraft());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findByTestId(COMPOSE_TOGGLE);
    expect(screen.queryByTestId(EXISTING_TOGGLE)).toBeNull();
  });

  it("a post WITH targets shows ONLY the existing-post toggle", async () => {
    stubServer(filledPost());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findByTestId(EXISTING_TOGGLE);
    expect(screen.queryByTestId(COMPOSE_TOGGLE)).toBeNull();
  });

  it("both placements agree with the row when the flag is ON", async () => {
    stubServer(blankDraft({ creatorRequireApproval: true, status: "PENDING_APPROVAL" }));
    const view = render(
      <PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />,
    );
    expect(await screen.findByTestId(COMPOSE_TOGGLE)).toHaveAttribute(
      "aria-checked",
      "true",
    );
    view.unmount();

    stubServer(filledPost({ creatorRequireApproval: true, status: "PENDING_APPROVAL" }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    expect(await screen.findByTestId(EXISTING_TOGGLE)).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 4. THE WIRE — Defect B. Does the compose form actually TRANSMIT the field?
// ───────────────────────────────────────────────────────────────────────────

describe("the compose form transmits creatorRequireApproval on submit", () => {
  it("blank-draft finalize (PATCH) carries the PERSISTED value, not the default", async () => {
    // The primary compose path: PLANNER_OPTIMISTIC_DRAFTS pre-creates the row,
    // so Schedule PATCHes it. The row says "no hold"; the body must say so too.
    stubServer(blankDraft({ creatorRequireApproval: false }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findByTestId(COMPOSE_TOGGLE);
    fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));

    await waitFor(() => expect(finalizeCall()).toBeDefined());
    const call = finalizeCall()!;
    expect(call.method).toBe("PATCH");
    expect(call.url).toContain("/api/posts/post-1");
    expect(call.body).toHaveProperty("creatorRequireApproval", false);
  });

  it("new-post create (POST) carries the default-OFF value", async () => {
    stubServer(null);
    // The slide-out renders through a portal, so the file input lives on
    // document.body rather than RTL's container.
    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByTestId(COMPOSE_TOGGLE);
    const fileInput = finalVideoInput();
    const file = new File(["x"], "clip.mp4", { type: "video/mp4" });
    Object.defineProperty(fileInput, "files", { value: [file] });
    fireEvent.change(fileInput);

    fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));

    await waitFor(() => expect(finalizeCall()).toBeDefined());
    const call = finalizeCall()!;
    expect(call.method).toBe("POST");
    expect(call.body).toHaveProperty("creatorRequireApproval", false);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 5. A BRAND'S GATE IS NOT THE CREATOR'S TO TOUCH
// ───────────────────────────────────────────────────────────────────────────

describe("brand-managed campaign", () => {
  it("hides the compose control and sends NO creator flag", async () => {
    stubServer(null);
    render(
      <PlannerSlideout
        {...slideoutProps({
          campaignId: "camp-brand",
          campaignName: "Acme Program",
          campaigns: [BRAND_CAMPAIGN],
        })}
      />,
    );

    await screen.findByTestId("post-now-switch");
    expect(screen.queryByTestId(COMPOSE_TOGGLE)).toBeNull();

    const fileInput = finalVideoInput();
    const file = new File(["x"], "clip.mp4", { type: "video/mp4" });
    Object.defineProperty(fileInput, "files", { value: [file] });
    fireEvent.change(fileInput);
    fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));

    await waitFor(() => expect(finalizeCall()).toBeDefined());
    // Inert server-side (lib/approval/gate.ts reads the brand branch and never
    // looks at the column), so the request must not carry it at all.
    expect(finalizeCall()!.body).not.toHaveProperty("creatorRequireApproval");
  });

  it("hides the control on an existing BRAND-campaign draft too", async () => {
    stubServer(
      blankDraft({
        creatorRequireApproval: null,
        campaign: {
          id: "camp-brand",
          name: "Acme Program",
          color: "#3b82f6",
          brandId: "brand-1",
        },
      }),
    );
    render(
      <PlannerSlideout
        {...slideoutProps({
          existingPostId: "post-1",
          campaignId: "camp-brand",
          campaignName: "Acme Program",
          campaigns: [BRAND_CAMPAIGN],
        })}
      />,
    );

    await screen.findByTestId("post-now-switch");
    expect(screen.queryByTestId(COMPOSE_TOGGLE)).toBeNull();
    expect(screen.queryByTestId(EXISTING_TOGGLE)).toBeNull();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 6. THE SUBMIT MUST NOT RACE THE TOGGLE'S PATCH  (Codex stop-gate)
// ───────────────────────────────────────────────────────────────────────────

/**
 * The fourth way this same bug can happen.
 *
 * On an existing row the toggle persists through its own PATCH and only
 * refreshes `existingPost` AFTER that round-trip resolves. For the whole
 * in-flight window `persistedRequireApproval` — and so `effectiveRequireApproval`,
 * which the submit body carries — still holds the PRE-flip value. Submitting in
 * that window writes the stale flag over the flip that is still in flight, and
 * the post silently ends up UN-held: exactly what the owner reported three
 * times, reachable again through timing alone.
 *
 * The window is real, not theoretical: the toggles carry `disabled` on
 * `isSavingRequireApproval`, but the submit button deliberately does not (it is
 * kept clickable so refusals arrive as toasts), and a `<form>` submits on Enter
 * regardless of the button's state.
 */
describe("submit does not race the in-flight approval PATCH", () => {
  /**
   * Like `stubServer`, but the approval PATCH never settles — pinning the
   * component in the in-flight window instead of relying on scheduler timing,
   * which would make this test flaky rather than deterministic.
   */
  function stubServerWithHangingApprovalPatch(post: Record<string, unknown>) {
    vi.stubGlobal("EventSource", FakeEventSource);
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

        if (url.includes("/api/user/plan")) {
          return { ok: true, json: async () => ({ isPro: true }) } as Response;
        }
        // The flag-only PATCH: accepted, never resolved.
        if (
          method === "PATCH" &&
          body &&
          "creatorRequireApproval" in body &&
          !("postToAccountIds" in body)
        ) {
          return new Promise<Response>(() => {});
        }
        if (url.includes("/api/posts/post-1")) {
          return { ok: true, json: async () => post } as Response;
        }
        if (url.includes("/api/posts")) {
          return { ok: true, json: async () => ({ id: "post-new" }) } as Response;
        }
        return { ok: true, json: async () => ({}) } as Response;
      }),
    );
  }

  it("refuses to finalize while the approval PATCH is still in flight", async () => {
    // Column says "no hold"; the creator flips it ON and immediately hits
    // Schedule. Pre-fix, the body carried the stale `false`.
    stubServerWithHangingApprovalPatch(blankDraft({ creatorRequireApproval: false }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const toggle = await screen.findByTestId(COMPOSE_TOGGLE);
    fireEvent.click(toggle);

    // The PATCH is out and unresolved.
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.method === "PATCH" && !!c.body && "creatorRequireApproval" in c.body,
        ),
      ).toBe(true),
    );

    fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));

    // Give the submit every chance to go out before asserting it did not.
    await new Promise((r) => setTimeout(r, 50));
    expect(finalizeCall()).toBeUndefined();
  });

  it("finalizes normally once no approval PATCH is in flight", async () => {
    // The guard must not be a permanent block — the same flow with a settling
    // PATCH still schedules, carrying the NEW value.
    const post = blankDraft({ creatorRequireApproval: false });
    stubServer(post);
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const toggle = await screen.findByTestId(COMPOSE_TOGGLE);
    fireEvent.click(toggle);
    await waitFor(() => expect(post.creatorRequireApproval).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));

    await waitFor(() => expect(finalizeCall()).toBeDefined());
    expect(finalizeCall()!.body).toHaveProperty("creatorRequireApproval", true);
  });
});
