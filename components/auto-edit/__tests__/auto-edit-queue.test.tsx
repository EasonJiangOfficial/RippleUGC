// @vitest-environment jsdom
/**
 * AutoEditQueue — the creator's editing queue, as a creator sees it.
 *
 * Owner, 2026-08-14: *"add a editing page too showing all things editing in
 * que"* / *"for the creator side, all the jobs htey sent out, the finished
 * ones, ect"* / *"blocks for them and when the creator clicks on it it should
 * show the vid, ref vid"*.
 *
 * What these pin, in the order they matter:
 *   1. THE EMPTY STATE, because most creators see it first. It must say what
 *      the page is for and offer the next step, never a bare "nothing here".
 *   2. Every state renders its own honest label, from the shared seven-state
 *      map — not a vocabulary invented here.
 *   3. Clicking a block opens the detail with BOTH videos.
 *   4. Actions exist only where they are real, and route through the props the
 *      page wires to the EXISTING endpoints.
 *   5. Under "view as" the mutations degrade to an explanation instead of
 *      buttons that the middleware would 403.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies remount
 * subtrees per render — the known flake source in this repo's other suites).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, layoutId, ...rest } = props;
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

/**
 * The shared video body is stubbed, NOT re-implemented: what matters here is
 * that the queue hands it the reference video's real identity and source, which
 * is exactly what a stub can assert and a real render would bury under three
 * self-fetching children.
 */
vi.mock("@/components/inspiration/VideoDetailBody", () => ({
  VideoDetailBody: (props: { id: string; source: string; title?: string | null }) => {
    const React = require("react");
    return React.createElement(
      "div",
      {
        "data-testid": "video-detail-body",
        "data-video-id": props.id,
        "data-source": props.source,
      },
      props.title ?? "",
    );
  },
}));

import { AutoEditQueue } from "@/components/auto-edit/AutoEditQueue";
import type { CreatorRequestDto } from "@/components/editing/edit-request-dto";

const SNAPSHOT = {
  title: "The reference cut",
  thumbnailUrl: "https://cdn.example.com/t.jpg",
  videoUrl: "https://cdn.example.com/v.mp4",
  postUrl: "https://instagram.com/p/abc",
  platform: "INSTAGRAM",
  createdAt: "2026-07-01T00:00:00.000Z",
};

function dto(over: Partial<CreatorRequestDto> = {}): CreatorRequestDto {
  return {
    id: "req_1",
    state: "AVAILABLE",
    title: "My job",
    caption: null,
    notes: null,
    campaignId: null,
    referenceVideoId: "ref_1",
    referenceVideoType: "TREND_VIDEO",
    referenceVideoSnapshot: SNAPSHOT,
    assets: [],
    creditsCharged: 4,
    refundedAt: null,
    claimDeadlineAt: "2026-08-20T00:00:00.000Z",
    deliveryDeadlineAt: null,
    claimedAt: null,
    deliveredAt: null,
    deliveryNote: null,
    hasDelivery: false,
    addedScheduledPostId: null,
    reclaimCount: 0,
    createdAt: "2026-08-01T00:00:00.000Z",
    batchGroupId: null,
    editor: null,
    autoEdit: false,
    scheduledPostId: null,
    ...over,
  } as CreatorRequestDto;
}

const CAMPAIGNS = [{ id: "camp_1", name: "Main campaign", color: null, brandId: null }];

const handlers = {
  onDownload: vi.fn(async () => {}),
  onAddToPlanner: vi.fn(async () => {}),
  onWithdraw: vi.fn(async () => {}),
  onRequestRevision: vi.fn(async () => {}),
  onStartSending: vi.fn(),
};

function renderQueue(
  requests: CreatorRequestDto[],
  over: { canMutate?: boolean } = {},
) {
  return render(
    <AutoEditQueue
      requests={requests}
      campaigns={CAMPAIGNS}
      busyIds={new Set()}
      onDownload={handlers.onDownload}
      onAddToPlanner={handlers.onAddToPlanner}
      onWithdraw={handlers.onWithdraw}
      onRequestRevision={handlers.onRequestRevision}
      onStartSending={handlers.onStartSending}
      canMutate={over.canMutate ?? true}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ url: "https://signed.example.com/cut.mp4" }),
    })),
  );
});

// ═══════════════════════════════════════════════════════════════════════════

describe("the empty state", () => {
  it("says what the page is for and offers the next step", async () => {
    renderQueue([]);
    const empty = screen.getByTestId("queue-empty-state");

    // Never a bare "nothing here" — it has to explain the page.
    expect(empty.textContent).toMatch(/every video you hand to a Ripple editor/i);
    expect(empty.textContent).toMatch(/reference video/i);

    // And the next step is a real, working affordance.
    await userEvent.click(screen.getByTestId("queue-empty-cta"));
    expect(handlers.onStartSending).toHaveBeenCalledTimes(1);
  });

  it("uses straight punctuation only (the guard-test rule, on user-visible copy)", () => {
    renderQueue([]);
    expect(screen.getByTestId("queue-empty-state").textContent ?? "").not.toMatch(/[—–]/);
  });
});

describe("the blocks", () => {
  it("renders one block per job with its own honest label", () => {
    renderQueue([
      dto({ id: "a", state: "AVAILABLE" }),
      dto({ id: "b", state: "CLAIMED" }),
      dto({ id: "c", state: "DELIVERED", hasDelivery: true }),
      dto({ id: "d", state: "TIMED_OUT_UNCLAIMED" }),
      dto({ id: "e", state: "TIMED_OUT_UNDELIVERED" }),
      dto({ id: "f", state: "WITHDRAWN" }),
      dto({ id: "g", state: "CANCELLED" }),
    ]);

    const blocks = screen.getAllByTestId("queue-block");
    expect(blocks).toHaveLength(7);

    // The seven labels come from CREATOR_REQUEST_STATE_META, which the planner
    // slideout and the deliveries tab also render — one wording, three places.
    const text = blocks.map((b) => b.textContent ?? "").join(" | ");
    expect(text).toMatch(/Waiting for an editor/i);
    expect(text).toMatch(/Editor working/i);
    expect(text).toMatch(/Delivered/i);
    expect(text).toMatch(/Refunded: nobody claimed it/i);
    expect(text).toMatch(/Refunded: editor didn't deliver/i);
    expect(text).toMatch(/Withdrawn/i);
    expect(text).toMatch(/Cancelled/i);
  });

  it("marks what needs the creator, and sorts it to the front", () => {
    renderQueue([
      dto({ id: "closed", state: "WITHDRAWN" }),
      dto({ id: "flight", state: "CLAIMED" }),
      dto({ id: "needs", state: "DELIVERED", hasDelivery: true }),
    ]);

    const blocks = screen.getAllByTestId("queue-block");
    expect(blocks[0]!.getAttribute("data-attention")).toBe("NEEDS_YOU");
    // The attention signal is carried by WORDS as well as by the edge, so it
    // does not depend on colour.
    expect(blocks[0]!.textContent).toMatch(/Needs you/i);
    expect(blocks.map((b) => b.getAttribute("data-attention"))).toEqual([
      "NEEDS_YOU",
      "IN_FLIGHT",
      "CLOSED",
    ]);
  });

  it("summarises the queue at a glance", () => {
    renderQueue([
      dto({ id: "needs", state: "DELIVERED", hasDelivery: true }),
      dto({ id: "flight", state: "CLAIMED" }),
      dto({ id: "closed", state: "WITHDRAWN" }),
    ]);
    const summary = screen.getByTestId("queue-summary").textContent ?? "";
    expect(summary).toMatch(/1 needs you/i);
    expect(summary).toMatch(/1 with an editor/i);
    expect(summary).toMatch(/3 total/i);
  });

  it("flags a job that is holding a planner row, and only when it really is", () => {
    renderQueue([
      // Live auto-edit ON a planner row: it IS holding that post.
      dto({ id: "holding", state: "CLAIMED", autoEdit: true, scheduledPostId: "post_1" }),
      // Auto-edit but cancelled: the gate released, so this holds nothing.
      dto({ id: "released", state: "WITHDRAWN", autoEdit: true, scheduledPostId: "post_2" }),
      // Live, but standalone: there is no post to hold.
      dto({ id: "standalone", state: "CLAIMED", autoEdit: true, scheduledPostId: null }),
      // On a planner row but the toggle was never on.
      dto({ id: "plain", state: "CLAIMED", autoEdit: false, scheduledPostId: "post_3" }),
    ]);

    const flags = screen
      .getAllByTestId("queue-block")
      .map((b) => b.getAttribute("data-on-planner"));
    // Exactly one of the four qualifies, and the visible mark agrees with the
    // data attribute.
    expect(flags.filter((f) => f === "true")).toHaveLength(1);
    expect(screen.getAllByTestId("queue-block-on-planner")).toHaveLength(1);
  });
});

describe("the detail", () => {
  it("opens on click and shows the delivered cut AND the reference it was based on", async () => {
    renderQueue([
      dto({
        id: "req_1",
        state: "DELIVERED",
        hasDelivery: true,
        deliveredAt: "2026-08-05T00:00:00.000Z",
        deliveryNote: "Trimmed the intro.",
      }),
    ]);

    await userEvent.click(screen.getByTestId("queue-block"));

    const detail = await screen.findByTestId("queue-detail");

    // The finished cut, played through the EXISTING delivery endpoint.
    const video = await screen.findByTestId("queue-delivered-video");
    expect(video.getAttribute("src")).toBe("https://signed.example.com/cut.mp4");
    expect(fetch).toHaveBeenCalledWith("/api/editing/requests/req_1/delivery");

    // The reference video, through the ONE shared video body.
    const ref = within(detail).getByTestId("video-detail-body");
    expect(ref.getAttribute("data-video-id")).toBe("ref_1");
    expect(ref.getAttribute("data-source")).toBe("TREND_VIDEO");

    // And the editor's own words about the cut.
    expect(detail.textContent).toMatch(/Trimmed the intro\./);
  });

  it("says so honestly when the reference video is gone, instead of rendering an empty player", async () => {
    renderQueue([dto({ id: "req_1", referenceVideoSnapshot: null })]);
    await userEvent.click(screen.getByTestId("queue-block"));
    expect(await screen.findByTestId("queue-reference-unavailable")).toBeTruthy();
    expect(screen.queryByTestId("video-detail-body")).toBeNull();
  });

  it("offers download and add-to-planner on a delivered job, through the page's handlers", async () => {
    renderQueue([dto({ id: "req_1", state: "DELIVERED", hasDelivery: true })]);
    await userEvent.click(screen.getByTestId("queue-block"));

    await userEvent.click(await screen.findByTestId("queue-download"));
    expect(handlers.onDownload).toHaveBeenCalledWith("req_1");

    await userEvent.click(screen.getByTestId("queue-add-to-planner"));
    expect(handlers.onAddToPlanner).toHaveBeenCalledWith("req_1", "camp_1");
  });

  it("does not offer to add a cut that is already on the planner", async () => {
    renderQueue([
      dto({ id: "req_1", state: "DELIVERED", hasDelivery: true, addedScheduledPostId: "post_9" }),
    ]);
    await userEvent.click(screen.getByTestId("queue-block"));
    expect(await screen.findByTestId("queue-already-added")).toBeTruthy();
    expect(screen.queryByTestId("queue-add-to-planner")).toBeNull();
  });

  it("offers withdraw ONLY while nobody has claimed it, matching the endpoint", async () => {
    const { unmount } = renderQueue([dto({ id: "req_1", state: "AVAILABLE" })]);
    await userEvent.click(screen.getByTestId("queue-block"));
    await userEvent.click(await screen.findByTestId("queue-withdraw"));
    expect(handlers.onWithdraw).toHaveBeenCalledWith("req_1");
    unmount();

    // Once an editor is working, withdrawing would cancel paid-for labour —
    // the route refuses it, so the button is not offered.
    renderQueue([dto({ id: "req_2", state: "CLAIMED" })]);
    await userEvent.click(screen.getByTestId("queue-block"));
    await screen.findByTestId("queue-detail");
    expect(screen.queryByTestId("queue-withdraw")).toBeNull();
  });
});

describe("the remake loop", () => {
  const deliveredDto = (over: Partial<CreatorRequestDto> = {}) =>
    dto({ id: "req_1", state: "DELIVERED", hasDelivery: true, ...over });

  it("sends feedback back through the page's handler", async () => {
    renderQueue([deliveredDto()]);
    await userEvent.click(screen.getByTestId("queue-block"));

    await userEvent.click(await screen.findByTestId("queue-open-remake"));
    await userEvent.type(
      screen.getByTestId("queue-remake-note"),
      "Cut the last 3 seconds.",
    );
    await userEvent.click(screen.getByTestId("queue-submit-remake"));

    expect(handlers.onRequestRevision).toHaveBeenCalledWith(
      "req_1",
      "Cut the last 3 seconds.",
    );
  });

  it("will not send an empty note", async () => {
    renderQueue([deliveredDto()]);
    await userEvent.click(screen.getByTestId("queue-block"));
    await userEvent.click(await screen.findByTestId("queue-open-remake"));

    // Blank, and whitespace-only, are both inert.
    expect(screen.getByTestId("queue-submit-remake")).toBeDisabled();
    await userEvent.type(screen.getByTestId("queue-remake-note"), "   ");
    expect(screen.getByTestId("queue-submit-remake")).toBeDisabled();
    expect(handlers.onRequestRevision).not.toHaveBeenCalled();
  });

  it("says revisions are free and never implies a cap", async () => {
    renderQueue([
      deliveredDto({
        revisions: [
          { id: "r3", revisionNumber: 3, note: "Third", createdAt: "2026-08-09T00:00:00.000Z" },
        ],
        revisionCount: 3,
      }),
    ]);
    await userEvent.click(screen.getByTestId("queue-block"));
    await userEvent.click(await screen.findByTestId("queue-open-remake"));

    const form = screen.getByTestId("queue-remake-form");
    expect(form.textContent).toMatch(/free/i);
    expect(form.textContent).toMatch(/no limit/i);
    // Nothing anywhere in the detail may read as "N of M" or "last round".
    const detail = screen.getByTestId("queue-detail").textContent ?? "";
    expect(detail).not.toMatch(/\bof 3 revisions\b|final round|last revision|revisions? left/i);
  });

  it("is still offered on a cut already added to the planner", async () => {
    // A creator who filed a cut and then watched it back is exactly the person
    // who wants another round; the endpoint only cares that it is DELIVERED.
    renderQueue([deliveredDto({ addedScheduledPostId: "post_9" })]);
    await userEvent.click(screen.getByTestId("queue-block"));
    expect(await screen.findByTestId("queue-open-remake")).toBeTruthy();
  });

  it("is not offered on a job with no delivered cut", async () => {
    renderQueue([dto({ id: "req_1", state: "CLAIMED" })]);
    await userEvent.click(screen.getByTestId("queue-block"));
    await screen.findByTestId("queue-detail");
    expect(screen.queryByTestId("queue-open-remake")).toBeNull();
  });
});

describe("the revision history", () => {
  function withRounds(n: number, sent: number = n): CreatorRequestDto {
    // Newest first, exactly as the server orders it.
    const revisions = Array.from({ length: sent }, (_, i) => {
      const num = n - i;
      return {
        id: `r${num}`,
        revisionNumber: num,
        note: `Round ${num} notes`,
        createdAt: `2026-08-${String(Math.min(num, 28)).padStart(2, "0")}T00:00:00.000Z`,
      };
    });
    return dto({
      id: "req_1",
      state: "DELIVERED",
      hasDelivery: true,
      revisions,
      revisionCount: n,
    });
  }

  it("shows nothing at all when there have been no rounds", async () => {
    renderQueue([dto({ id: "req_1", state: "DELIVERED", hasDelivery: true })]);
    await userEvent.click(screen.getByTestId("queue-block"));
    await screen.findByTestId("queue-detail");
    expect(screen.queryByTestId("queue-revision-history")).toBeNull();
  });

  it("renders a 20-round history sanely: newest first, older folded away", async () => {
    // The owner's ruling is unlimited, so this is the case that must not
    // degrade. 20 rounds happened; the server sent the 10 most recent.
    renderQueue([withRounds(20, 10)]);
    await userEvent.click(screen.getByTestId("queue-block"));

    const history = await screen.findByTestId("queue-revision-history");
    // The true total, not the number that fitted in the payload.
    expect(history.textContent).toMatch(/Changes you asked for \(20\)/);

    // The newest round leads.
    const firstRound = within(history).getAllByText(/Round \d+ /)[0]!;
    expect(firstRound.textContent).toMatch(/Round 20 /);

    // The rest collapse into a native disclosure rather than a wall of text.
    const older = within(history).getByTestId("queue-revision-older");
    expect(older.tagName).toBe("DETAILS");
    expect(older.textContent).toMatch(/Show 7 earlier rounds/);

    // And the gap between "sent" and "happened" is stated, never hidden.
    expect(
      within(history).getByTestId("queue-revision-truncated").textContent,
    ).toMatch(/Showing the 10 most recent of 20/);
  });

  it("does not fold anything away when there are only a few rounds", async () => {
    renderQueue([withRounds(2)]);
    await userEvent.click(screen.getByTestId("queue-block"));

    const history = await screen.findByTestId("queue-revision-history");
    expect(within(history).queryByTestId("queue-revision-older")).toBeNull();
    expect(within(history).queryByTestId("queue-revision-truncated")).toBeNull();
    expect(history.textContent).toMatch(/Changes you asked for \(2\)/);
  });
});

describe("under 'view as' impersonation", () => {
  it("explains why the mutations are unavailable instead of rendering 403 buttons", async () => {
    renderQueue([dto({ id: "req_1", state: "AVAILABLE" })], { canMutate: false });
    await userEvent.click(screen.getByTestId("queue-block"));

    await screen.findByTestId("queue-detail");
    expect(screen.queryByTestId("queue-withdraw")).toBeNull();
    expect(screen.getByTestId("queue-withdraw-readonly").textContent).toMatch(
      /viewing this account/i,
    );
  });

  it("still allows the read-only download of a delivered cut", async () => {
    renderQueue([dto({ id: "req_1", state: "DELIVERED", hasDelivery: true })], {
      canMutate: false,
    });
    await userEvent.click(screen.getByTestId("queue-block"));

    // GET is permitted under impersonation; the non-GET add is not.
    expect(await screen.findByTestId("queue-download")).toBeTruthy();
    expect(screen.queryByTestId("queue-add-to-planner")).toBeNull();
    expect(screen.getByTestId("queue-add-readonly").textContent).toMatch(
      /viewing this account/i,
    );
  });

  it("explains why a remake cannot be asked for, rather than offering the form", async () => {
    renderQueue([dto({ id: "req_1", state: "DELIVERED", hasDelivery: true })], {
      canMutate: false,
    });
    await userEvent.click(screen.getByTestId("queue-block"));

    await screen.findByTestId("queue-detail");
    expect(screen.queryByTestId("queue-open-remake")).toBeNull();
    expect(screen.getByTestId("queue-remake-readonly").textContent).toMatch(
      /viewing this account/i,
    );
  });
});
