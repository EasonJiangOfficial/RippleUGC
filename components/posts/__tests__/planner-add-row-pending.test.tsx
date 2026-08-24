// @vitest-environment jsdom
/**
 * PostPlannerTable — the "Add video" bar's PENDING feedback.
 *
 * Two defects, one key.
 *
 * `createDraftPost` registers its in-flight guard under a THREE-part key,
 * `${campaignId}:${slotIndex}:${scheduledAtIso}` — the timestamp is in there
 * on purpose, so two back-to-back adds get distinct keys and both land.
 * `addRowPending` looked the campaign up under a TWO-part key,
 * `${addRowCampaignId}:${QUICK_ADD_SLOT}`, which no entry in that set can
 * ever equal. The button therefore NEVER showed pending feedback, for any
 * creator — not "only when the ids happen to match".
 *
 * Second, the campaign half was wrong as well: the organize-section bars send
 * a PER-SECTION campaign (`unanimousCampaignId(section.posts)`), while the
 * lookup used `addRowCampaignId`, which is non-empty only for a creator with
 * exactly one deal. So on a creator with several deals every bar would have
 * been reading some other bar's state even once the key shape was fixed.
 *
 * These are RENDER tests: the button has to actually go `disabled` /
 * `aria-busy` while a real POST is outstanding, and the OTHER section's
 * button has to stay live.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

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

vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({
  ReferenceVideoCell: () => null,
}));

/** A local-time timestamp `days` from today at `hour`:00. */
function at(days: number, hour: number): string {
  const now = new Date();
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + days,
    hour,
    0,
    0,
    0,
  ).toISOString();
}

function campaign(id: string) {
  return {
    id,
    name: `Campaign ${id}`,
    color: "#3366ff",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
  };
}

function post(id: string, scheduledAt: string, campaignId: string | null) {
  return {
    id,
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: "",
    scheduledAt,
    campaignId,
    video: null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    script: null,
    ultraScriptDroppedAt: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
  };
}

/** Bodies of every POST /api/posts/draft the component fired. */
const draftCalls: Array<Record<string, unknown>> = [];
/** Resolve to let the outstanding draft POST finish. */
let releaseDraft: (() => void) | null = null;

function stubFetch(opts: {
  campaigns: ReturnType<typeof campaign>[];
  posts: ReturnType<typeof post>[];
}) {
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      // ORDER MATTERS: every one of these paths starts with /api/posts.
      if (url.includes("/api/posts/ensure-daily")) {
        return { ok: true, json: async () => ({ created: 0 }) } as Response;
      }
      if (url.includes("/api/posts/draft")) {
        draftCalls.push(JSON.parse(String(init?.body ?? "{}")));
        // HANG. The whole point of this suite is the window during which the
        // POST is outstanding, so the draft never settles until a test says so.
        await new Promise<void>((resolve) => {
          releaseDraft = resolve;
        });
        const body = post("new-row", at(0, 10), "camp-1");
        return {
          ok: true,
          status: 201,
          json: async () => body,
          text: async () => JSON.stringify(body),
        } as Response;
      }
      if (url.includes("/api/campaigns")) {
        return { ok: true, json: async () => opts.campaigns } as Response;
      }
      if (url.includes("/api/posts")) {
        return {
          ok: true,
          json: async () => opts.posts,
          headers: new Headers(),
        } as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    },
  );
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  draftCalls.length = 0;
  releaseDraft = null;
  window.localStorage.clear();
});

describe("PostPlannerTable — Add-video pending feedback", () => {
  /**
   * The two-part-vs-three-part key bug, in the simplest possible shape: ONE
   * deal, so `addRowCampaignId` is non-empty and the campaign half of the old
   * key was already correct. It still never lit, because the set holds
   * `camp-1:1000:<iso>` and the lookup asked for `camp-1:1000`.
   */
  it("[the regression] the clicked bar goes disabled while its draft POST is in flight", async () => {
    stubFetch({
      campaigns: [campaign("camp-1")],
      posts: [post("p-1", at(0, 9), "camp-1")],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    const button = await screen.findByTestId("add-post-footer-upNext");
    expect(button).not.toBeDisabled();

    fireEvent.click(button);

    await waitFor(() => expect(draftCalls).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getByTestId("add-post-footer-upNext")).toBeDisabled();
    });
    expect(
      screen.getByTestId("add-post-footer-upNext").getAttribute("aria-busy"),
    ).toBe("true");
  });

  /**
   * Several deals. Each section's bar sends its OWN campaign — so the pending
   * state has to follow the same campaign, not a single page-level one.
   * `addRowCampaignId` is "" on this creator, so a lookup keyed on it would
   * either light every bar at once or none of them.
   */
  it("pending is per-deal — a section on another deal stays clickable", async () => {
    stubFetch({
      campaigns: [campaign("camp-1"), campaign("camp-2")],
      posts: [
        // "Up next" is <= now + 48h; "later" is beyond now + 48h + 7d.
        post("p-1", at(0, 9), "camp-1"),
        post("p-2", at(20, 9), "camp-2"),
      ],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    const upNext = await screen.findByTestId("add-post-footer-upNext");
    const later = await screen.findByTestId("add-post-footer-later");

    fireEvent.click(upNext);
    await waitFor(() => expect(draftCalls).toHaveLength(1));
    // The bar sends the section's own deal — that is the id the pending state
    // must be keyed on.
    expect(draftCalls[0]?.campaignId).toBe("camp-1");

    await waitFor(() => {
      expect(screen.getByTestId("add-post-footer-upNext")).toBeDisabled();
    });
    // The other section is on camp-2 and has nothing in flight.
    expect(screen.getByTestId("add-post-footer-later")).not.toBeDisabled();
    expect(later).toBeTruthy();
  });

  it("the bar comes back once the draft lands", async () => {
    stubFetch({
      campaigns: [campaign("camp-1")],
      posts: [post("p-1", at(0, 9), "camp-1")],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    const button = await screen.findByTestId("add-post-footer-upNext");
    fireEvent.click(button);

    await waitFor(() => {
      expect(screen.getByTestId("add-post-footer-upNext")).toBeDisabled();
    });

    releaseDraft?.();

    await waitFor(() => {
      expect(screen.getByTestId("add-post-footer-upNext")).not.toBeDisabled();
    });
  });
});
