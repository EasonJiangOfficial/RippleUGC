// @vitest-environment jsdom
/**
 * THE LAST THREE HOURS OF A BOOSTED POST BELONG TO A PERSON, SO THE PLANNER'S
 * X ICON GOES DEAD.
 *
 * Owner: *"I shouldn't be able to delete a row from Postponer if the post is
 * boosted and already scheduled within three hours of the relative time. It
 * shouldn't be able to be canceled"*.
 *
 * ⛔ THE REFUSAL ITSELF IS THE SERVER'S, AND STAYS THERE.
 * `DELETE /api/posts/[id]` and the PATCH-cancel / PATCH-reschedule /
 * PATCH-unboost doors already answer 409 through `boostedFreezeResponse`
 * (covered by `app/api/posts/[id]/__tests__/delete-boosted-refund.test.ts` and
 * `sheet-handoff-exit-retraction.test.ts`). This file covers the OTHER half:
 * the planner deletes OPTIMISTICALLY — the row leaves local state before the
 * request is sent — so a frozen row used to vanish, come back 409, and snap
 * back with a toast. The creator met a refusal they could not predict.
 *
 * ⚠️ THE PREDICATE IS THE ROW'S OWN `premiumRail`, NEVER ITS CAMPAIGN'S
 * `fulfilment`. A Drive folder and a single post can each pick their rail
 * (`stampPremiumRail`), so a row on a BOOSTED campaign can still be a normal
 * post. The row below proves it: same boosted campaign, `premiumRail: false`,
 * still deletable inside the window.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import {
  BOOSTED_CHANGE_FREEZE_MS,
  BOOSTED_MIN_LEAD_MS,
  BOOSTED_FREEZE_LOCK_COPY,
  boostedFreezeLockReason,
} from "@/lib/scheduling/lead-time";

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

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({ ReferenceVideoCell: () => null }));

const MIN = 60 * 1000;
const CAMPAIGNS = [
  {
    id: "camp-boosted",
    name: "Boosted Deal",
    color: "#3366ff",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
    fulfilment: "BOOSTED",
  },
];

/** `awayMs` from NOW, so the boundary is exercised against the real clock. */
function makePost(
  id: string,
  description: string,
  awayMs: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description,
    scheduledAt: new Date(Date.now() + awayMs).toISOString(),
    campaignId: "camp-boosted",
    premiumRail: true,
    video: null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
    ...overrides,
  };
}

const POSTS = [
  // Just INSIDE the window: locked.
  makePost("p-inside", "Boosted inside the window", BOOSTED_CHANGE_FREEZE_MS - 30 * MIN),
  // Just OUTSIDE it: still the creator's to delete.
  makePost("p-outside", "Boosted outside the window", BOOSTED_CHANGE_FREEZE_MS + 30 * MIN),
  // A NORMAL post inside the window is untouched — nobody is holding a phone.
  makePost("p-normal", "Normal inside the window", 30 * MIN, { premiumRail: false }),
  // K20: a held post the approval-deadline sweep took off the partner's
  // schedule (every target CANCELLED). The partner does not have it.
  makePost("p-off", "Boosted taken off the schedule", 2 * 60 * MIN, {
    status: "PENDING_APPROVAL",
    publishTransport: "SWELLO",
    targets: ["INSTAGRAM", "TIKTOK", "YOUTUBE"].map((platform) => ({ status: "CANCELLED", viewCount: null, connectedAccount: { platform } })),
  }),
];

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/campaigns")) {
      return { ok: true, json: async () => CAMPAIGNS } as Response;
    }
    if (url.includes("/api/posts")) {
      return { ok: true, json: async () => POSTS } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function deleteButtonFor(label: string): Promise<HTMLButtonElement | null> {
  render(<PostPlannerTable onRowClick={vi.fn()} />);
  await waitFor(() => {
    expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
  });
  const row = screen.getByText(label).closest('[data-testid="planner-row"]');
  expect(row).not.toBeNull();
  return row!.querySelector<HTMLButtonElement>('button[aria-label="Delete this post"]');
}

describe("planner row delete — the boosted change freeze", () => {
  it("disables the X on a boosted row INSIDE 3 hours, and says why", async () => {
    const btn = await deleteButtonFor("Boosted inside the window");
    expect(btn).not.toBeNull();
    expect(btn!.disabled).toBe(true);
    expect(btn!.getAttribute("title")).toBe(BOOSTED_FREEZE_LOCK_COPY);
  });

  it("leaves the X live on a boosted row OUTSIDE 3 hours", async () => {
    const btn = await deleteButtonFor("Boosted outside the window");
    expect(btn).not.toBeNull();
    expect(btn!.disabled).toBe(false);
    expect(btn!.getAttribute("title")).toBeNull();
  });

  it("leaves the X live on a partner post with nothing still scheduled, and never says the partner has it", async () => {
    const btn = await deleteButtonFor("Boosted taken off the schedule");
    expect(btn).not.toBeNull();
    expect(btn!.disabled).toBe(false);
    expect(btn!.getAttribute("title")).toBeNull();
    expect(document.body.textContent).not.toContain("Our partner already has it");
  });

  it("leaves a NORMAL post inside 3 hours fully deletable", async () => {
    const btn = await deleteButtonFor("Normal inside the window");
    expect(btn).not.toBeNull();
    expect(btn!.disabled).toBe(false);
  });
});

describe("the BOOSTED badge and the delete lock tell the same story", () => {
  // ⛳ WHY THIS PAIR IS TESTED TOGETHER. The badge used to read the DEAL
  // (`campaignBoostedFor`) while the lock reads the ROW (`premiumRail`), so a
  // normal post on a boosted deal showed a BOOSTED pill beside a live X.
  // Side by side those read as the lock being broken; the badge was the liar.
  // Both now resolve from the row, so the two can no longer contradict.
  async function rowFor(label: string) {
    render(<PostPlannerTable onRowClick={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
    });
    const row = screen.getByText(label).closest('[data-testid="planner-row"]');
    expect(row).not.toBeNull();
    return {
      mark: row!.querySelector('[data-testid="boosted-mark"]'),
      del: row!.querySelector<HTMLButtonElement>('button[aria-label="Delete this post"]'),
    };
  }

  it("a row with no badge is deletable, even inside 3 hours", async () => {
    const { mark, del } = await rowFor("Normal inside the window");
    expect(mark).toBeNull();
    expect(del!.disabled).toBe(false);
  });

  // Spec change 2026-10-21: boosted posting ended, so no row wears the
  // boosted badge any more; an old partner row inside the window keeps its lock.
  it("an old partner row inside 3 hours has no live delete and no badge", async () => {
    const { mark, del } = await rowFor("Boosted inside the window");
    expect(mark).toBeNull();
    expect(del!.disabled).toBe(true);
  });
});

describe("boostedFreezeLockReason", () => {
  const now = new Date("2026-06-20T12:00:00.000Z");
  const at = (awayMs: number) =>
    new Date(now.getTime() + awayMs).toISOString();

  it("is the SAME three hours the scheduler already refuses", () => {
    // One number, one place. A second literal is how these two drift apart.
    expect(BOOSTED_CHANGE_FREEZE_MS).toBe(BOOSTED_MIN_LEAD_MS);
    expect(BOOSTED_CHANGE_FREEZE_MS).toBe(3 * 60 * 60 * 1000);
  });

  it("locks strictly inside the window and not at the edge", () => {
    const p = (awayMs: number) => ({ premiumRail: true, scheduledAt: at(awayMs) });
    // Exactly T-3h is still OPEN — the creator may act right up to the edge.
    expect(boostedFreezeLockReason(p(BOOSTED_CHANGE_FREEZE_MS), now)).toBeNull();
    expect(boostedFreezeLockReason(p(BOOSTED_CHANGE_FREEZE_MS + 1), now)).toBeNull();
    expect(boostedFreezeLockReason(p(BOOSTED_CHANGE_FREEZE_MS - 1), now)).toBe(
      BOOSTED_FREEZE_LOCK_COPY,
    );
    expect(boostedFreezeLockReason(p(MIN), now)).toBe(BOOSTED_FREEZE_LOCK_COPY);
  });

  it("releases an overdue post's clock gate so the server can verify the partner state", () => {
    expect(
      boostedFreezeLockReason({ premiumRail: true, scheduledAt: at(-60 * MIN) }, now),
    ).toBeNull();
  });

  it("never locks a partner post with no target still scheduled; fails closed without statuses", () => {
    const off = (statuses: Array<string | undefined>, publishTransport: string | null = "SWELLO") =>
      boostedFreezeLockReason({ premiumRail: true, scheduledAt: at(MIN), publishTransport, targets: statuses.map((status) => ({ status })) }, now);
    expect(off(["CANCELLED", "CANCELLED", "FAILED"])).toBeNull();
    expect(off(["FAILED"], "SWELLO_PENDING")).toBeNull();
    // Still scheduled at the partner, a status unknown, no targets, or not a partner post: locked.
    expect(off(["CANCELLED", "SCHEDULED"])).toBe(BOOSTED_FREEZE_LOCK_COPY);
    expect(off(["CANCELLED", "PENDING_APPROVAL"])).toBe(BOOSTED_FREEZE_LOCK_COPY);
    expect(off(["CANCELLED", undefined])).toBe(BOOSTED_FREEZE_LOCK_COPY);
    expect(off([])).toBe(BOOSTED_FREEZE_LOCK_COPY);
    expect(off(["CANCELLED"], null)).toBe(BOOSTED_FREEZE_LOCK_COPY);
  });

  it("never locks a normal post, however close", () => {
    expect(
      boostedFreezeLockReason({ premiumRail: false, scheduledAt: at(MIN) }, now),
    ).toBeNull();
    expect(boostedFreezeLockReason({ scheduledAt: at(MIN) }, now)).toBeNull();
  });

  it("never locks a row with no time, and survives a junk one", () => {
    expect(boostedFreezeLockReason({ premiumRail: true, scheduledAt: null }, now)).toBeNull();
    expect(boostedFreezeLockReason({ premiumRail: true }, now)).toBeNull();
    expect(boostedFreezeLockReason({ premiumRail: true, scheduledAt: "nope" }, now)).toBeNull();
  });

  it("accepts a Date as well as the wire's ISO string", () => {
    expect(
      boostedFreezeLockReason(
        { premiumRail: true, scheduledAt: new Date(now.getTime() + MIN) },
        now,
      ),
    ).toBe(BOOSTED_FREEZE_LOCK_COPY);
  });

  it("says the true thing, in plain words, with no em dash", () => {
    // The repo forbids em dashes in user-visible copy (a colon does the job),
    // and the sentence must name the PERSON holding the post, not the rule.
    expect(BOOSTED_FREEZE_LOCK_COPY).not.toMatch(/—/);
    expect(BOOSTED_FREEZE_LOCK_COPY).toMatch(/partner/i);
    expect(BOOSTED_FREEZE_LOCK_COPY).not.toMatch(/postponer/i);
  });
});
