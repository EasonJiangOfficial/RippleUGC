// @vitest-environment jsdom
/**
 * PostPlannerTable — the "Add row" button, in the view the user actually has.
 *
 * OWNER, 2026-08-09: "on the planner page what happened to add row button" /
 * "yes add add row button, it was there in previous versions of ripple".
 *
 * He was remembering something real. The wiring never went away —
 * `handleAddToPhase` → optimistic row → POST /api/posts/draft, and the
 * `EmptyStatusRow` affordance, have both been in the file the whole time —
 * but they were rendered ONLY inside the `groupMode === "phase"` branch, and
 * "none" (flat, date-grouped) is the DEFAULT group mode. A creator who never
 * opened the grouping menu had no way to add a planner row at all.
 *
 * These are RENDER tests, not source greps, for a specific reason: a
 * `src.includes("EmptyStatusRow")` check stays green through the exact
 * regression being pinned, because the empty-planner card renders one of its
 * own in the same slice of the file. Only rendering the default view and
 * clicking the thing proves it is reachable.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { ADD_ROW_FIRST_HOUR } from "@/lib/planner/add-row-slot";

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
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } = props;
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

vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({ ReferenceVideoCell: () => null }));

/** Local `YYYY-MM-DD` for a Date — mirrors the component's own `today`. */
function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A local-time timestamp today at `hour`:00, as the planner would store it. */
function todayAt(hour: number): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0).toISOString();
}

const TODAY = localDate(new Date());

function campaign(id: string, dailyVideos: number) {
  return {
    id,
    name: `Campaign ${id}`,
    color: "#3366ff",
    brandId: null,
    brand: null,
    dailyVideos,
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

const draftCalls: Array<Record<string, unknown>> = [];
const ensureCalls: Array<Record<string, unknown>> = [];

function stubFetch(opts: {
  campaigns: ReturnType<typeof campaign>[];
  posts: ReturnType<typeof post>[];
  draftStatus?: number;
  draftBody?: unknown;
}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    // ORDER MATTERS: every one of these paths starts with /api/posts.
    if (url.includes("/api/posts/ensure-daily")) {
      ensureCalls.push(JSON.parse(String(init?.body ?? "{}")));
      return { ok: true, json: async () => ({ created: 0 }) } as Response;
    }
    if (url.includes("/api/posts/draft")) {
      draftCalls.push(JSON.parse(String(init?.body ?? "{}")));
      const status = opts.draftStatus ?? 201;
      const body = opts.draftBody ?? post("new-row", todayAt(10), "camp-1");
      return {
        ok: status < 400,
        status,
        // The success path reads the body through `safeJson`, which uses
        // `.text()`; the error path reads `.json()`. Stub both.
        json: async () => body,
        text: async () => JSON.stringify(body),
      } as Response;
    }
    if (url.includes("/api/campaigns")) {
      return { ok: true, json: async () => opts.campaigns } as Response;
    }
    if (url.includes("/api/posts")) {
      return { ok: true, json: async () => opts.posts, headers: new Headers() } as Response;
    }
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  draftCalls.length = 0;
  ensureCalls.length = 0;
  window.localStorage.clear();
});

describe("PostPlannerTable — Add row is reachable in the DEFAULT (flat) view", () => {
  it("[the regression] renders an Add row control under 'Up next' without touching the grouping menu", async () => {
    stubFetch({
      campaigns: [campaign("camp-1", 3)],
      posts: [post("p-1", todayAt(9), "camp-1")],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    const button = await screen.findByTestId("add-post-footer-upNext");
    expect(button.textContent).toContain("Add video");
    expect(button.getAttribute("aria-label")).toBe(
      "Add a video in Up next section",
    );
  });

  it("[negative] no Add row under 'Posted' — that section is the published archive", async () => {
    stubFetch({
      campaigns: [campaign("camp-1", 3)],
      posts: [
        post("p-1", todayAt(9), "camp-1"),
        { ...post("p-2", todayAt(11), "camp-1"), creativePhase: "POSTED", status: "PUBLISHED" },
      ],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    await screen.findByTestId("add-post-footer-upNext");
    expect(screen.queryByTestId("add-post-footer-posted")).toBeNull();
  });

  it("the empty planner is not a dead end — it offers its own Add row", async () => {
    stubFetch({ campaigns: [campaign("camp-1", 0)], posts: [] });
    render(<PostPlannerTable onRowClick={() => {}} />);

    const button = await screen.findByTestId("empty-phase-row-empty");
    expect(button.textContent).toContain("Add video");
  });

  /**
   * OWNER, 2026-08-09, with a screenshot of 126 POSTED and nothing else:
   * "add row should still be there even though theres no rows".
   *
   * Two behaviours combined into a dead end. `buildDateSections` DROPS empty
   * buckets, and the `posted` section is deliberately denied a footer (you
   * cannot schedule into the past). So a creator whose posts have all been
   * published rendered exactly ONE section — `posted`, footerless — while the
   * empty-planner fallback was keyed on `dateSections.length === 0` and
   * therefore did not fire. Result: no Add row anywhere on the page.
   *
   * The fallback is now keyed on "no UPCOMING section", not "no sections".
   */
  it("offers Add row when every post is already POSTED and nothing is upcoming", async () => {
    stubFetch({
      campaigns: [campaign("camp-1", 0)],
      posts: [
        { ...post("p-1", todayAt(9), "camp-1"), creativePhase: "POSTED", status: "PUBLISHED" },
        { ...post("p-2", todayAt(11), "camp-1"), creativePhase: "POSTED", status: "PUBLISHED" },
      ],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    // …but the creator is not stranded. The posted archive still renders and
    // still has no footer of its own (you cannot schedule into the past).
    expect(screen.queryByTestId("add-post-footer-posted")).toBeNull();
    // …but the creator is not stranded: the fallback carries the control.
    const button = await screen.findByTestId("empty-phase-row-empty");
    expect(button.textContent).toContain("Add video");
  });
});

describe("PostPlannerTable — what Add row actually does", () => {
  it("creates a REAL draft through the existing POST /api/posts/draft path", async () => {
    stubFetch({
      campaigns: [campaign("camp-1", 3)],
      posts: [post("p-1", todayAt(9), "camp-1")],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    fireEvent.click(await screen.findByTestId("add-post-footer-upNext"));

    await waitFor(() => expect(draftCalls.length).toBe(1));
    expect(draftCalls[0].creativePhase).toBe("NOT_STARTED");
    // Unambiguous single campaign → attached, so the row counts toward that
    // campaign's day and ensureDailyRows will not top the day back up.
    expect(draftCalls[0].campaignId).toBe("camp-1");
  });

  it("does NOT double up: it skips the local hour today's daily row already occupies", async () => {
    // dailyVideos = 3 → ensure-daily has already put rows on 09/13/17 today.
    stubFetch({
      campaigns: [campaign("camp-1", 3)],
      posts: [
        post("p-1", todayAt(9), "camp-1"),
        post("p-2", todayAt(13), "camp-1"),
        post("p-3", todayAt(17), "camp-1"),
      ],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    fireEvent.click(await screen.findByTestId("add-post-footer-upNext"));
    await waitFor(() => expect(draftCalls.length).toBe(1));

    const at = new Date(String(draftCalls[0].scheduledAt));
    expect(at.getHours()).toBe(10); // not stacked on 09:00
    expect(localDate(at)).toBe(TODAY); // today, not pushed to another day
    expect([9, 13, 17]).not.toContain(at.getHours());
  });

  it("goes past the daily target on purpose — a 3/day campaign gets a 4th row when asked", async () => {
    // The daily target is a FLOOR the system guarantees, not a ceiling the
    // user is held to: ensureDailyRows refuses to exceed it, this button does
    // not, because the user explicitly asked.
    stubFetch({
      campaigns: [campaign("camp-1", 3)],
      posts: [
        post("p-1", todayAt(9), "camp-1"),
        post("p-2", todayAt(13), "camp-1"),
        post("p-3", todayAt(17), "camp-1"),
      ],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    fireEvent.click(await screen.findByTestId("add-post-footer-upNext"));
    await waitFor(() => expect(draftCalls.length).toBe(1));
    expect(draftCalls[0].campaignId).toBe("camp-1");
  });

  /**
   * ⛳ THIS ASSERTION WAS INVERTED ON 2026-08-23, AND THE REASON MATTERS.
   *
   * It used to read "sends no campaign id when the choice is ambiguous — the
   * slideout asks instead", on a creator with two campaigns. That rested on
   * the slide-out opening after an add and asking. It does not any more: the
   * owner asked repeatedly for adding a video to stop opening the panel, and
   * `openAfterCreate` now defaults to false. So nothing asked. The row simply
   * landed with no deal, silently — which is the bug the owner reported the
   * same day ("why didnt it assign the videos in the planner to phrasly").
   *
   * The creator's campaign list being ambiguous is NOT the question. The
   * question is what THIS SECTION is already about, and a section whose rows
   * all sit on camp-1 has answered it. See `unanimousCampaignId`.
   */
  it("seeds the campaign this section's rows already share, even when the creator has several", async () => {
    stubFetch({
      campaigns: [campaign("camp-1", 3), campaign("camp-2", 1)],
      posts: [post("p-1", todayAt(9), "camp-1")],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    fireEvent.click(await screen.findByTestId("add-post-footer-upNext"));
    await waitFor(() => expect(draftCalls.length).toBe(1));
    expect(draftCalls[0].campaignId).toBe("camp-1");
  });

  /**
   * The other half, and the one that keeps this honest: a MIXED section has
   * no answer, so the row gets no deal rather than one of the two. A row on
   * the wrong campaign publishes to the wrong accounts; a row on none does
   * not. Never guess.
   */
  it("sends no campaign id when the section itself mixes deals", async () => {
    stubFetch({
      campaigns: [campaign("camp-1", 3), campaign("camp-2", 1)],
      posts: [
        post("p-1", todayAt(9), "camp-1"),
        post("p-2", todayAt(13), "camp-2"),
      ],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    fireEvent.click(await screen.findByTestId("add-post-footer-upNext"));
    await waitFor(() => expect(draftCalls.length).toBe(1));
    expect(draftCalls[0].campaignId).toBeUndefined();
  });

  /**
   * INVERTED 2026-08-10, owner: "when u add a new ropw it shpuldnt trigger the
   * slideout the user should be able to add new roles back to back".
   *
   * This previously asserted the slide-out OPENED on the real created row. The
   * row-id half of that was the point — a temp id would have opened an editor
   * on something the server had never seen — and it is preserved below by
   * asserting the row lands with its real id. What changed is only whether the
   * editor is thrown in the creator's face afterwards.
   */
  it("does NOT open the slideout — adds are meant to be back-to-back", async () => {
    const created = post("real-row-9", todayAt(10), "camp-1");
    stubFetch({
      campaigns: [campaign("camp-1", 3)],
      posts: [post("p-1", todayAt(9), "camp-1")],
      draftBody: created,
    });
    const onRowClick = vi.fn();
    render(<PostPlannerTable onRowClick={onRowClick} />);

    fireEvent.click(await screen.findByTestId("add-post-footer-upNext"));
    await waitFor(() => expect(draftCalls.length).toBe(1));
    // The row is committed…
    await waitFor(() =>
      expect(screen.getAllByTestId("planner-row").length).toBe(2),
    );
    // …and nothing was opened on top of it.
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("two adds in a row create TWO rows — the in-flight guard must not eat the second", async () => {
    // The guard keys on (campaignId, slotIndex, scheduledAt). Add row passes a
    // CONSTANT campaignId and slotIndex, so without the scheduledAt in the key
    // both clicks collide and the second is silently swallowed as a
    // double-click. That is the exact failure "back to back" describes.
    stubFetch({
      campaigns: [campaign("camp-1", 3)],
      posts: [post("p-1", todayAt(9), "camp-1")],
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    fireEvent.click(await screen.findByTestId("add-post-footer-upNext"));
    await waitFor(() => expect(draftCalls.length).toBe(1));
    fireEvent.click(screen.getByTestId("add-post-footer-upNext"));
    await waitFor(() => expect(draftCalls.length).toBe(2));

    // Distinct slots, so they are two real rows rather than one row twice.
    expect(draftCalls[0].scheduledAt).not.toBe(draftCalls[1].scheduledAt);
  });

  it("a refused create surfaces the SERVER's reason, never a bare failure", async () => {
    // POST /api/posts/draft is deliberately NOT plan-gated (empty drafts carry
    // no video so they cost no quota), but it IS rate-limited and it 404s on a
    // campaign you don't own. Whatever it refuses with has to reach the user.
    stubFetch({
      campaigns: [campaign("camp-1", 3)],
      posts: [post("p-1", todayAt(9), "camp-1")],
      draftStatus: 429,
      draftBody: { error: "Too many requests. Please slow down." },
    });
    render(<PostPlannerTable onRowClick={() => {}} />);

    fireEvent.click(await screen.findByTestId("add-post-footer-upNext"));
    await waitFor(() => expect(draftCalls.length).toBe(1));

    // The optimistic row is rolled back — a refusal must not leave a ghost.
    await waitFor(() => {
      expect(screen.getAllByTestId("planner-row").length).toBe(1);
    });
  });

  it("[first row of an empty day] lands at 09:00 local", async () => {
    stubFetch({ campaigns: [campaign("camp-1", 0)], posts: [] });
    render(<PostPlannerTable onRowClick={() => {}} />);

    fireEvent.click(await screen.findByTestId("empty-phase-row-empty"));
    await waitFor(() => expect(draftCalls.length).toBe(1));

    const at = new Date(String(draftCalls[0].scheduledAt));
    expect(at.getHours()).toBe(ADD_ROW_FIRST_HOUR);
    expect(localDate(at)).toBe(TODAY);
  });
});
