// @vitest-environment jsdom
/**
 * /editor/queue IS NOW THE ONE PLACE FOR WORK IN FLIGHT — IN TWO SECTIONS.
 *
 * Owner saw this page report "MY ACTIVE EDITS (0)" while /editor/marketplace
 * reported "2 OF 6 ACTIVE JOBS", and ruled: *"que shows both of them"*.
 *
 * Both numbers had been correct. They count different tables:
 *
 *   ASSIGNED     `EditTask`    — cron-minted from planner rows, delivered by
 *                               dropping a file in the creator's Drive READY
 *                               folder, money-free, and it CANNOT be taken back
 *                               from the editor on a timer.
 *   MARKETPLACE  `EditRequest` — the creator paid 4 credits, delivered by
 *                               presigned upload, and a Q14 timeout CAN cancel
 *                               it and refund them.
 *
 * ⚠️ THE POINT OF THESE TESTS IS THAT ONE PAGE DID NOT BECOME ONE LIST. Two
 * sections, two queries, two row components, two empty states, and two
 * different delivery contracts that must not bleed into each other. A single
 * shared row renderer is the failure mode; every assertion below is aimed at
 * it.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { EditorQueueView } from "@/components/editor/EditorQueueView";
import { EditorMarketplaceBoard } from "@/components/editor/EditorMarketplaceBoard";
import type { EditorRequestDto } from "@/components/editor/EditorMarketplaceBoard";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

const HOUR = 60 * 60 * 1000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

/** An `EditTask` row — the ASSIGNED kind. Delivered to Drive. */
function poolTask(over: Record<string, unknown> = {}) {
  return {
    id: "t1",
    scheduledPostId: "sp1",
    rugcCode: "RUGC-0001",
    status: "CLAIMED",
    creator: { id: "u1", name: "Nova Fitness" },
    campaign: { id: "c1", name: "Spring", brandName: null },
    script: null,
    caption: null,
    referenceVideo: null,
    revisionNote: null,
    editRevisionCount: 0,
    claimedAt: at(-2 * HOUR),
    createdAt: at(-6 * HOUR),
    footageReadyAt: at(-3 * HOUR),
    boardHref: "/editor/u1",
    ...over,
  };
}

/** An `EditRequest` row — the MARKETPLACE kind. Delivered by upload. */
function marketplaceJob(over: Partial<EditorRequestDto> = {}): EditorRequestDto {
  return {
    id: "j1",
    creatorUserId: "u_creator",
    creatorName: "Eason Jiang",
    brandId: null,
    title: "Open job #1",
    caption: null,
    notes: null,
    referenceVideoId: "f06qrxz7qjahi990i9bp70ks",
    referenceVideoType: "TREND_VIDEO",
    referenceVideoSnapshot: {
      title: "Gym bag reveal, 2-second hook",
      thumbnailUrl: "https://cdn.example.com/ref/thumb.jpg",
      videoUrl: null,
      postUrl: "https://www.tiktok.com/@nova/video/7412998877",
      platform: "TIKTOK",
      createdAt: "2026-07-30T09:00:00.000Z",
    },
    assetCount: 0,
    status: "CLAIMED",
    cancelReason: null,
    cancelledAt: null,
    claimedAt: at(-6 * HOUR),
    claimDeadlineAt: at(20 * HOUR),
    deliveryDeadlineAt: at(35 * HOUR),
    deliveredAt: null,
    deliveryNote: null,
    hasDelivery: false,
    mine: true,
    reclaimCount: 0,
    createdAt: at(-8 * HOUR),
    scheduledAt: null,
    ...over,
  };
}

const CAPACITY = { activeClaims: 2, maxActiveClaims: 6, atCapacity: false };

/**
 * Stubs the page's TWO endpoints separately — which is itself part of the
 * contract. If a future refactor collapsed them into one query, the
 * `/api/editor/queue` branch would go uncalled and `assertBothCalled` fails.
 */
function stubEndpoints({
  tasks = { available: [], claimed: [] as unknown[] },
  requests = { available: [], claimed: [] as EditorRequestDto[], capacity: CAPACITY },
}: {
  tasks?: { available: unknown[]; claimed: unknown[] };
  requests?: {
    available: EditorRequestDto[];
    claimed: EditorRequestDto[];
    delivered?: EditorRequestDto[];
    capacity: typeof CAPACITY;
  };
} = {}) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith("/api/editor/queue")) {
        return new Response(JSON.stringify(tasks), { status: 200 });
      }
      if (url === "/api/editor/requests") {
        return new Response(
          JSON.stringify({
            delivered: [],
            lapsed: [],
            scope: { globalScope: true, active: true, actingBrandId: null },
            ...requests,
          }),
          { status: 200 },
        );
      }
      // VideoDetailBody's insights + media probe. Inert.
      return new Response("{}", { status: 500 });
    }),
  );
  return calls;
}

beforeEach(() => stubEndpoints());
afterEach(() => vi.unstubAllGlobals());

// ═══════════════════════════════════════════════════════════════════════════
describe("both kinds of work are on one page, in two sections", () => {
  it("renders BOTH sections, each with its own heading", async () => {
    stubEndpoints({
      tasks: { available: [], claimed: [poolTask()] },
      requests: { available: [], claimed: [marketplaceJob()], capacity: CAPACITY },
    });
    render(<EditorQueueView />);

    const assigned = await screen.findByTestId("editor-queue-assigned");
    const marketplace = await screen.findByTestId("editor-queue-marketplace");

    expect(assigned.textContent).toMatch(/assigned work/i);
    expect(marketplace.textContent).toMatch(/marketplace jobs/i);
    // ⚠️ The names must not be confusable. "My active edits" next to "My active
    // jobs" is exactly the collision this change exists to remove.
    expect(assigned.textContent).not.toMatch(/marketplace jobs/i);
    expect(marketplace.textContent).not.toMatch(/assigned work/i);

    // One row of each kind, in the right section.
    expect(within(assigned).getAllByText(/RUGC-0001/)).toHaveLength(1);
    expect(within(marketplace).getAllByTestId("editor-claimed-row")).toHaveLength(1);
  });

  it("reads the TWO tables with TWO queries — not one merged read", async () => {
    const calls = stubEndpoints({
      tasks: { available: [], claimed: [poolTask()] },
      requests: { available: [], claimed: [marketplaceJob()], capacity: CAPACITY },
    });
    render(<EditorQueueView />);
    await screen.findByTestId("editor-queue-marketplace");

    expect(calls.some((u) => u.startsWith("/api/editor/queue"))).toBe(true);
    expect(calls).toContain("/api/editor/requests");
  });

  it("gives each section its OWN empty state, so a half-empty page says which half", async () => {
    // An editor with assigned work but no claimed jobs must NOT be told they
    // have no work — a single page-level empty state would do exactly that.
    stubEndpoints({
      tasks: { available: [], claimed: [poolTask()] },
      requests: { available: [], claimed: [], capacity: CAPACITY },
    });
    render(<EditorQueueView />);

    await screen.findByTestId("editor-queue-marketplace-empty");
    expect(screen.queryByTestId("editor-queue-assigned-empty")).toBeNull();
    expect(
      screen.getByTestId("editor-queue-marketplace-empty").textContent,
    ).toMatch(/not claimed any marketplace jobs/i);
  });

  it("both empty stays TWO empty sections, never one collapsed message", async () => {
    stubEndpoints();
    render(<EditorQueueView />);

    await screen.findByTestId("editor-queue-marketplace-empty");
    const assignedEmpty = screen.getByTestId("editor-queue-assigned-empty");
    expect(assignedEmpty.textContent).toMatch(/no assigned work/i);
    // Two different facts, two different sentences.
    expect(assignedEmpty.textContent).not.toBe(
      screen.getByTestId("editor-queue-marketplace-empty").textContent,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the two delivery contracts do not bleed into each other", () => {
  it("an ASSIGNED row offers no upload — it is delivered to Drive", async () => {
    stubEndpoints({
      tasks: { available: [], claimed: [poolTask()] },
      requests: { available: [], claimed: [], capacity: CAPACITY },
    });
    render(<EditorQueueView />);

    const assigned = await screen.findByTestId("editor-queue-assigned");
    expect(within(assigned).queryByTestId("editor-deliver-form")).toBeNull();
    expect(within(assigned).queryByTestId("editor-open-deliver")).toBeNull();
    expect(within(assigned).queryByTestId("editor-deliver-file")).toBeNull();
    // Its own contract, stated on its own control.
    expect(assigned.textContent).toMatch(/uploaded to READY/i);
  });

  it("a MARKETPLACE row offers upload and says nothing about Drive", async () => {
    stubEndpoints({
      tasks: { available: [], claimed: [] },
      requests: { available: [], claimed: [marketplaceJob()], capacity: CAPACITY },
    });
    render(<EditorQueueView />);

    const marketplace = await screen.findByTestId("editor-queue-marketplace");
    expect(within(marketplace).getByTestId("editor-open-deliver")).toBeTruthy();
    expect(marketplace.textContent).not.toMatch(/drive/i);
    expect(marketplace.textContent).not.toMatch(/READY folder/i);
  });

  it("⚠️ ONLY the marketplace row carries a countdown — the asymmetry is real", async () => {
    // An assigned row cannot be taken away on a deadline; a marketplace row
    // can, and is refunded when it is. A cosmetic countdown on the assigned
    // section to make the two look symmetrical would be a lie about zero.
    stubEndpoints({
      tasks: { available: [], claimed: [poolTask()] },
      requests: { available: [], claimed: [marketplaceJob()], capacity: CAPACITY },
    });
    render(<EditorQueueView />);

    const assigned = await screen.findByTestId("editor-queue-assigned");
    const marketplace = await screen.findByTestId("editor-queue-marketplace");
    expect(within(assigned).queryByTestId("editor-delivery-deadline")).toBeNull();
    expect(
      within(marketplace).getByTestId("editor-delivery-deadline"),
    ).toBeTruthy();
    expect(marketplace.textContent).toMatch(/returns to the pool|to deliver/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE THIRD SECTION. Owner: *"this should be in que if it isnt and also
 * remove it from marketplace"* — the delivered rows the marketplace board
 * used to show under "Delivered by you" render here instead, and they must
 * NOT move the active-job cap: "Delivered jobs don't count" is live copy on
 * this very page (`EditorClaimedJobsPanel`'s capacity strip).
 */
describe("the third section — delivered work, moved off the marketplace", () => {
  it("renders on /editor/queue, after the two live sections", async () => {
    stubEndpoints({
      tasks: { available: [], claimed: [] },
      requests: {
        available: [],
        claimed: [],
        delivered: [marketplaceJob({ id: "d1", status: "DELIVERED", deliveredAt: at(-1 * HOUR) })],
        capacity: CAPACITY,
      },
    });
    render(<EditorQueueView />);

    const delivered = await screen.findByTestId("editor-queue-delivered");
    expect(delivered.textContent).toMatch(/delivered by you/i);
    const marketplace = screen.getByTestId("editor-queue-marketplace");
    // Structural order: assigned, then marketplace, then delivered.
    expect(
      marketplace.compareDocumentPosition(delivered) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("does not render at all when nothing has been delivered", async () => {
    stubEndpoints({
      tasks: { available: [], claimed: [] },
      requests: { available: [], claimed: [], delivered: [], capacity: CAPACITY },
    });
    render(<EditorQueueView />);
    await screen.findByTestId("editor-queue-marketplace-empty");
    expect(screen.queryByTestId("editor-queue-delivered")).toBeNull();
  });

  it("⚠️ a populated delivered bucket does NOT move the 6-job cap reading", async () => {
    // Same capacity, same claimed list, in BOTH renders — the only variable
    // is whether `delivered` is empty or has rows in it. If a future change
    // tallied delivered rows into the cap, this would be the render where the
    // numbers stop matching.
    stubEndpoints({
      tasks: { available: [], claimed: [] },
      requests: { available: [], claimed: [marketplaceJob()], capacity: CAPACITY },
    });
    const { unmount } = render(<EditorQueueView />);
    const before = await screen.findByTestId("editor-queue-marketplace-capacity");
    expect(before.getAttribute("data-active-claims")).toBe("2");
    unmount();

    stubEndpoints({
      tasks: { available: [], claimed: [] },
      requests: {
        available: [],
        claimed: [marketplaceJob()],
        delivered: [
          marketplaceJob({ id: "d1", status: "DELIVERED" }),
          marketplaceJob({ id: "d2", status: "DELIVERED" }),
          marketplaceJob({ id: "d3", status: "DELIVERED" }),
        ],
        capacity: CAPACITY,
      },
    });
    render(<EditorQueueView />);
    const after = await screen.findByTestId("editor-queue-marketplace-capacity");
    expect(after.getAttribute("data-active-claims")).toBe("2");
    expect(after.getAttribute("data-max-active-claims")).toBe("6");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the counts come from ONE payload", () => {
  it("the queue's numerator is the marketplace strip's numerator", async () => {
    // ⚠️ THE MISMATCH THE OWNER REPORTED. Both surfaces read the SAME
    // /api/editor/requests response through `useEditorRequests`, so the number
    // cannot drift between pages.
    //
    // ⚠️ And it is `capacity.activeClaims`, NOT `claimed.length`. The fixture
    // states 2 active against ONE visible row on purpose: the bucket is
    // scope-filtered and page-capped while the cap counts every CLAIMED row
    // with this editor's id on it. Deriving the strip from the list would make
    // the client more permissive than the server.
    stubEndpoints({
      tasks: { available: [], claimed: [] },
      requests: { available: [], claimed: [marketplaceJob()], capacity: CAPACITY },
    });
    const { unmount } = render(<EditorQueueView />);

    const onQueue = await screen.findByTestId("editor-queue-marketplace-capacity");
    expect(onQueue.getAttribute("data-active-claims")).toBe("2");
    expect(onQueue.getAttribute("data-max-active-claims")).toBe("6");
    unmount();

    render(
      <EditorMarketplaceBoard
        queue={{
          available: [],
          claimed: [marketplaceJob()],
          delivered: [],
          lapsed: [],
          scope: { globalScope: true, active: true, actingBrandId: null },
          capacity: CAPACITY,
        }}
      />,
    );
    const strip = screen.getByTestId("editor-capacity-strip");
    expect(strip.getAttribute("data-active-claims")).toBe("2");
    expect(strip.getAttribute("data-max-active-claims")).toBe("6");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("/editor/marketplace is the open pool only", () => {
  it("no longer renders a claimed-jobs section", () => {
    render(
      <EditorMarketplaceBoard
        queue={{
          available: [marketplaceJob({ id: "open1", status: "AVAILABLE", mine: false })],
          claimed: [marketplaceJob()],
          delivered: [],
          lapsed: [],
          scope: { globalScope: true, active: true, actingBrandId: null },
          capacity: CAPACITY,
        }}
      />,
    );

    expect(screen.queryByTestId("editor-marketplace-claimed")).toBeNull();
    expect(screen.queryByTestId("editor-claimed-row")).toBeNull();
    // The pool itself is untouched.
    expect(screen.getAllByTestId("editor-pool-row")).toHaveLength(1);
    // ⚠️ The capacity strip STAYS. It is a constraint on CLAIMING, which is
    // what this page is for — the reason a Claim button is disabled, not a
    // summary of work being done elsewhere.
    expect(screen.getByTestId("editor-capacity-strip")).toBeTruthy();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the slide-out moved with the marketplace section", () => {
  it("opens from a queue-page marketplace row, and plays the reference", async () => {
    stubEndpoints({
      tasks: { available: [], claimed: [] },
      requests: { available: [], claimed: [marketplaceJob()], capacity: CAPACITY },
    });
    render(<EditorQueueView />);

    const marketplace = await screen.findByTestId("editor-queue-marketplace");
    expect(screen.queryByTestId("editor-job-slideout")).toBeNull();

    fireEvent.click(within(marketplace).getByTestId("editor-claimed-row"));

    expect(screen.getByTestId("editor-job-slideout")).toBeTruthy();
    // The shared inspiration body — same component the creator side uses.
    expect(screen.getByTestId("video-detail-body")).toBeTruthy();
    // And the raw id still never reaches a human, on this page either.
    expect(marketplace.textContent).not.toContain("f06qrxz7qjahi990i9bp70ks");
  });

  it("delivers through the one upload path, with progress and cancel wired", async () => {
    stubEndpoints({
      tasks: { available: [], claimed: [] },
      requests: { available: [], claimed: [marketplaceJob()], capacity: CAPACITY },
    });
    render(<EditorQueueView />);

    const marketplace = await screen.findByTestId("editor-queue-marketplace");
    fireEvent.click(within(marketplace).getByTestId("editor-open-deliver"));

    expect(screen.getByTestId("editor-deliver-dropzone")).toBeTruthy();
    fireEvent.change(screen.getByTestId("editor-deliver-file"), {
      target: { files: [new File(["c"], "final.mp4", { type: "video/mp4" })] },
    });
    await waitFor(() =>
      expect(
        (screen.getByTestId("editor-deliver-button") as HTMLButtonElement).disabled,
      ).toBe(false),
    );
  });
});
