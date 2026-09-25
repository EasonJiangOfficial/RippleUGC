// @vitest-environment jsdom
/**
 * /posts/create — the "it won't allow me to schedule/post it" crash (2026-08-09).
 *
 * A creator (`.rac`) reported rippleugc.com/posts/create showing nothing but
 * the "Something went wrong" card when they tried to schedule a post. The
 * chain, reproduced by the first two cases below EXACTLY as it happened in
 * production:
 *
 *   1. `NewVideoComposer` never blocks on an empty caption ("an empty caption
 *      is recoverable" — lib/planner/composer-steps.ts), and it seeded a
 *      YouTube destination's title with `caption.slice(0, 95)`. Blank caption
 *      ⇒ `title: ""`.
 *   2. Both write routes require `title: z.string().trim().min(1).max(100)`
 *      (YouTube itself refuses a title-less upload), so `PATCH /api/posts/[id]`
 *      answered 400 with a ZOD FLATTEN: `{ error: { youtubeSettings: [...] } }`
 *      — `error` is an OBJECT.
 *   3. The composer read that as `safeJson<{ error?: string }>` — a cast, so
 *      TypeScript checked nothing — and passed the object to `toast.error`.
 *   4. `components/ui/Toast.tsx` renders `{toast.message}` as a React child, so
 *      React threw "Objects are not valid as a React child" DURING RENDER, and
 *      because `ToastWrapper` is mounted by `AppLayout` (a sibling of the
 *      routed children, outside every `error.tsx`) that throw replaced the
 *      WHOLE APP.
 *
 * Both defects are fixed independently, and both are pinned here, because
 * either one alone still produces a broken experience:
 *   - the composer mirrors `isYouTubeSettingsValid` (as `PlannerSlideout`
 *     always has) and seeds a real title (lib/planner/youtube-title.ts), so
 *     the 400 never happens; and
 *   - no error envelope, from ANY route, can crash a page through a toast.
 *
 * The page's own children are real here — the composer, the toast provider and
 * the toast renderer are the code under test. Only framer-motion, the router
 * and the OAuth popup are stubbed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { z } from "zod";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, variants, layout, layoutId, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/posts/create",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: "creator-fixture", role: "CREATOR", teamMemberships: [] } }, status: "authenticated", update: vi.fn() }),
}));
vi.mock("@/lib/oauth-popup", () => ({
  openOAuthPopup: vi.fn(),
  launchOAuthWithPopupFallback: vi.fn(() => ({ mode: "popup", window: null })),
}));

import { ToastProvider } from "@/lib/toast-context";
import { ToastContainer } from "@/components/ui/Toast";
import AutoPosterPage from "@/app/posts/create/page";

/**
 * The `youtubeSettings` schema, copied VERBATIM from `patchSchema` in
 * app/api/posts/[id]/route.ts (which does not export it).
 *
 * Copying is deliberate: it makes this a CONTRACT test. If the route ever
 * relaxes `title` the copy diverges and this test keeps asserting the stricter
 * rule — which is the safe direction. If the route ever TIGHTENS something
 * else, the composer-side gate is what has to change, and the failure lands
 * here rather than on a creator.
 */
const routeYoutubeSettingsSchema = z.record(
  z.string(),
  z.object({
    title: z.string().trim().min(1).max(100),
    privacy: z.enum(["public", "unlisted", "private"]),
    categoryId: z.string().min(1).optional(),
    madeForKids: z.boolean(),
  }),
);

const CAMPAIGN = {
  id: "c1",
  name: "Acme",
  color: "#111",
  defaultHashtags: null,
  brand: null,
  connectedAccounts: [
    {
      id: "yt1",
      platform: "YOUTUBE",
      username: "acmetube",
      tokenExpiresAt: null,
      provider: null,
    },
  ],
  _count: { scheduledPosts: 0 },
};

let patchStatus = 200;
let patchBody: unknown = { id: "draft-1" };
const patchedBodies: Record<string, unknown>[] = [];

const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
  const u = String(url);
  const res = (body: unknown, status = 200) =>
    Promise.resolve({
      ok: status < 400,
      status,
      headers: { get: () => null },
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    });
  if (u.includes("/api/user/plan")) return res({ uploads: { today: 1, limit: 10 } });
  if (u.includes("/api/creator/onboarding-roadmap"))
    return res({ steps: [], trail: [], done: 4, total: 4, pct: 100, nextStep: null, focusMode: false });
  if (u.includes("/api/campaigns")) return res([CAMPAIGN]);
  if (u.includes("/api/accounts"))
    return res([{ id: "yt1", platform: "YOUTUBE", username: "acmetube", campaignId: "c1" }]);
  if (u.endsWith("/api/posts/draft")) return res({ id: "draft-1" });
  if (u.includes("/api/posts/draft-1")) {
    patchedBodies.push(JSON.parse(String(init?.body ?? "{}")));
    return res(patchBody, patchStatus);
  }
  if (u.includes("/api/posts")) return res([{ id: "p1" }]);
  return res({});
});

beforeEach(() => {
  vi.clearAllMocks();
  patchedBodies.length = 0;
  patchStatus = 200;
  patchBody = { id: "draft-1" };
  vi.stubGlobal("fetch", fetchMock);
});

async function flush(times = 6) {
  await act(async () => {
    for (let i = 0; i < times; i++) await Promise.resolve();
  });
}

/** The <h2> of the composer step currently on screen. */
function stepHeading(): string {
  return screen.getByRole("heading", { level: 2 }).textContent?.trim() ?? "";
}

/**
 * Press Continue until the step whose <h2> reads `title` is on screen.
 *
 * ⚠️ DELIBERATELY NOT A FIXED NUMBER OF CLICKS — RE-POINTED, not weakened
 * (V2 epic catch-up, 2026-08-10). Both walks below arrived from production
 * clicking Continue exactly twice for reference → caption → platforms. The
 * epic inserts an `assets` step between them, so those clicks stopped a step
 * short and every case failed hunting for controls that had not rendered yet.
 * `stepsForPath`'s docblock is explicit that callers must never hard-code the
 * flow length.
 *
 * Stops early when Continue is disabled, so a step that legitimately BLOCKS
 * still fails the assertion instead of spinning — the blocked-YouTube case in
 * this file depends on that.
 */
async function advanceToStep(title: string) {
  for (let i = 0; i < 8 && stepHeading() !== title; i++) {
    const btn = screen.getByRole("button", { name: "Continue" });
    if (btn.hasAttribute("disabled")) break;
    fireEvent.click(btn);
    await flush();
  }
  expect(stepHeading()).toBe(title);
}

/**
 * Walk the real Plan flow to the schedule step with the YouTube account
 * selected. `caption` of "" leaves the caption step untouched — which the
 * composer allows, and which is the whole point of the first case.
 */
async function walkToScheduleStep(caption: string) {
  render(
    <ToastProvider>
      <ToastContainer />
      <AutoPosterPage />
    </ToastProvider>,
  );
  await flush();

  fireEvent.click(screen.getByText("Plan"));
  await flush();
  // The count screen (owner, 2026-08-20) — ONE screen, not two. The epic's
  // separate one-or-batch question and production's count screen merged into
  // this single card, so the walk answers it once.
  fireEvent.click(screen.getByText("Just one"));
  await flush();
  // reference (optional, never blocks) → caption
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await flush();
  if (caption) {
    fireEvent.change(screen.getByLabelText("Caption"), { target: { value: caption } });
    await flush();
  }
  await advanceToStep("Where should it post?");
  // The one account is pre-selected on arrival (opt-out default,
  // 2026-08-10) — no click needed to pick it.
  await flush();
  await advanceToStep("When should it go out?");
}

/**
 * Walk only as far as the PLATFORMS step. Split out of `walkToScheduleStep`
 * when PR #1276 moved the YouTube/TikTok gate onto `canAdvance("platforms")`:
 * with an untitled YouTube account selected the schedule step is now
 * UNREACHABLE, so a helper that insists on getting there cannot express the
 * blocked case at all.
 *
 * ⚠️ The account is now pre-selected on arrival too (opt-out default,
 * 2026-08-10) — this helper no longer "leaves it unselected"; the caller that
 * wants the blocked-YouTube case gets it for free, with no click required.
 */
async function walkToPlatformsStep(caption: string) {
  render(
    <ToastProvider>
      <ToastContainer />
      <AutoPosterPage />
    </ToastProvider>,
  );
  await flush();

  fireEvent.click(screen.getByText("Plan"));
  await flush();
  // The count screen (owner, 2026-08-20) — ONE screen, not two. The epic's
  // separate one-or-batch question and production's count screen merged into
  // this single card, so the walk answers it once.
  fireEvent.click(screen.getByText("Just one"));
  await flush();
  // reference → caption. Optional, never blocks.
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await flush();
  if (caption) {
    fireEvent.change(screen.getByLabelText("Caption"), { target: { value: caption } });
    await flush();
  }
  // caption → platforms
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await flush();
}

describe("/posts/create · scheduling to YouTube with no caption", () => {
  // ⚠️ INVERTED 2026-08-09, NOT WEAKENED. This case originally walked all the way
  // to the SCHEDULE step and asserted that pressing "Schedule it" blocked at
  // submit time. PR #1276 then moved the gate to `canAdvance("platforms")` — the
  // step that actually OWNS the Advanced-settings control — so the composer now
  // refuses EARLIER and the schedule step is unreachable with an untitled
  // YouTube account. That is strictly better: the old block pointed a creator at
  // a control two steps behind them, which is the bug #1276 fixed.
  //
  // The invariant this case exists to protect is UNCHANGED and still asserted:
  // nothing reaches the server, the creator is told WHICH account and WHAT to do,
  // and the composer is still standing rather than replaced by an error card.
  it("blocks IN the composer instead of sending a title the server must reject", async () => {
    await walkToPlatformsStep("");
    // Already selected on arrival — no click needed to trigger the gate.

    // The gate is on the step that owns the control: Continue will not advance.
    const advance = screen.getByRole("button", { name: "Continue" });
    fireEvent.click(advance);
    await flush();

    // Nothing went to the server — the round-trip that used to 400 is gone.
    expect(patchedBodies).toHaveLength(0);
    // …and the creator is told which account and what to do about it.
    expect(
      screen.getByText(/YouTube @acmetube: add a title under Advanced settings\./),
    ).toBeInTheDocument();
    // The composer is still standing. This is the assertion that would have
    // caught the incident: the page used to be replaced entirely.
    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
    // And it never reached the step whose button says "Schedule it".
    expect(screen.queryByRole("button", { name: /Schedule it/i })).toBeNull();
  });

  it("sends a title the route's OWN schema accepts once there is a caption", async () => {
    await walkToScheduleStep("GRWM before the gym\nsecond paragraph #fyp");

    fireEvent.click(screen.getByRole("button", { name: /Schedule it/i }));
    await flush();

    // ⛳ THE FINISH PATCH, PICKED BY THE FIELD IT OWNS — not `[0]` (2026-08-31).
    // The composer autosaves the caption step as it is typed now
    // (`usePlannerServerDraft`, owner: *"it should save on there if they
    // exit"*), so the caption walk above legitimately PATCHes the draft before
    // "Schedule it" is ever pressed. Those saves carry `description`/`hashtags`
    // and nothing else. Exactly ONE request may carry `youtubeSettings`, and it
    // is the one this case is about — a stricter test than the count was.
    const finishBodies = patchedBodies.filter((b) => "youtubeSettings" in b);
    expect(finishBodies).toHaveLength(1);
    const sent = finishBodies[0].youtubeSettings;
    expect(routeYoutubeSettingsSchema.safeParse(sent).success).toBe(true);
    // The ENTIRE caption, with newlines flattened to single spaces — owner
    // directive 2026-08-10, reversing the first-line rule this test used to
    // pin. A YouTube title is still single-line, so the flattening is what
    // keeps the second paragraph from arriving as a literal newline; it is
    // NOT a reversion to the old first-95-characters slice.
    expect((sent as Record<string, { title: string }>).yt1.title).toBe(
      "GRWM before the gym second paragraph #fyp",
    );
  });
});

describe("/posts/create · a rejected save must not white-screen the app", () => {
  it("renders a zod fieldErrors envelope as readable text, and keeps the page", async () => {
    patchStatus = 400;
    patchBody = {
      // The literal body PATCH /api/posts/[id] returns for a rejected caption:
      // `{ error: parsed.error.flatten().fieldErrors }`.
      error: { description: ["String must contain at most 2200 character(s)"] },
    };

    await walkToScheduleStep("a caption");
    fireEvent.click(screen.getByRole("button", { name: /Schedule it/i }));
    await flush();

    expect(
      screen.getByText("String must contain at most 2200 character(s)"),
    ).toBeInTheDocument();
    // The Auto Poster survived — the crash replaced this entire subtree.
    expect(screen.getByRole("heading", { name: "Auto Poster" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Schedule it/i })).toBeInTheDocument();
  });

  it("falls back to a human sentence when the envelope says nothing legible", async () => {
    patchStatus = 500;
    patchBody = {};

    await walkToScheduleStep("a caption");
    fireEvent.click(screen.getByRole("button", { name: /Schedule it/i }));
    await flush();

    expect(screen.getByText("Couldn't schedule the post.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Auto Poster" })).toBeInTheDocument();
  });
});

describe("/posts/create · campaigns payload with no connectedAccounts", () => {
  it("renders the composer instead of throwing on `.map` of undefined", async () => {
    // `/api/campaigns` includes the relation today; the composer branch read it
    // with `c.connectedAccounts.map(...)` while the slide-out branch twenty
    // lines below read the SAME field as `(c.connectedAccounts ?? [])`. That
    // drift is what makes one of them the next outage.
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      const res = (body: unknown) =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: () => Promise.resolve(body),
          text: () => Promise.resolve(JSON.stringify(body)),
        });
      if (u.includes("/api/user/plan")) return res({ uploads: null });
      if (u.includes("/api/creator/onboarding-roadmap"))
        return res({ steps: [], trail: [], done: 4, total: 4, pct: 100, nextStep: null, focusMode: false });
      if (u.includes("/api/campaigns"))
        return res([{ ...CAMPAIGN, connectedAccounts: undefined }]);
      if (u.includes("/api/accounts")) return res([{ id: "yt1" }]);
      if (u.includes("/api/posts")) return res([{ id: "p1" }]);
      return res({});
    });

    render(
      <ToastProvider>
        <ToastContainer />
        <AutoPosterPage />
      </ToastProvider>,
    );
    await flush();

    expect(screen.getByText("What are you making?")).toBeInTheDocument();
    expect(screen.queryByTestId("section-error-composer")).toBeNull();
  });
});
