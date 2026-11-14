// @vitest-environment jsdom
/**
 * PlannerBoard — the planner's kanban view (owner, 2026-11-14: "Add a board
 * view into the planner"). Fetch is mocked; dnd-kit's DndContext is wrapped so
 * a test can fire the real onDragEnd with a column as the drop target (jsdom
 * has no layout, so a pointer drag cannot be simulated).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DragEndEvent } from "@dnd-kit/core";

const { toastMock, dnd } = vi.hoisted(() => ({
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  dnd: { onDragEnd: null as null | ((e: DragEndEvent) => void) },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  const React = await import("react");
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      dnd.onDragEnd = props.onDragEnd ?? null;
      return React.createElement(actual.DndContext, props);
    },
  };
});
vi.mock("framer-motion", () => {
  const React = require("react");
  // Cached per tag: a fresh component type per render would remount the menu
  // mid-click and swallow it.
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

import { PlannerBoard } from "@/components/posts/PlannerBoard";

const CAMPAIGNS = [
  { id: "camp-1", name: "Glow Serum Launch", color: "#e8590c", logoUrl: null },
];

const POSTS = [
  {
    id: "p-late",
    status: "DRAFT",
    creativePhase: "FILMING",
    campaignId: "camp-1",
    scheduledAt: "2026-11-18T15:00:00.000Z",
    description: "Second filming post",
    video: null,
    targets: [{ connectedAccount: { platform: "TIKTOK", username: "me" } }],
  },
  {
    id: "p-early",
    status: "PENDING_APPROVAL",
    creativePhase: "FILMING",
    campaignId: "camp-1",
    scheduledAt: "2026-11-17T15:00:00.000Z",
    description: "First filming post",
    video: null,
    targets: [],
  },
  {
    id: "p-live",
    status: "PUBLISHED",
    creativePhase: "POSTED",
    campaignId: null,
    scheduledAt: "2026-11-10T09:00:00.000Z",
    description: "Already live",
    video: null,
    targets: [],
  },
];

type Patch = { url: string; body: unknown };

function installFetch({
  hidden = "0",
  patchStatus = 200,
}: { hidden?: string; patchStatus?: number } = {}) {
  const patches: Patch[] = [];
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    ({
      ok: status < 400,
      status,
      headers: new Headers(headers),
      json: async () => body,
    }) as unknown as Response;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "PATCH") {
      patches.push({ url, body: JSON.parse(String(init.body)) });
      return json(patchStatus < 400 ? {} : { error: "Nope" }, patchStatus);
    }
    if (url.includes("/api/campaigns")) return json(CAMPAIGNS);
    if (url.includes("/api/posts")) {
      return json(POSTS.map((p) => ({ ...p })), 200, { "X-Ripple-Planner-Hidden": hidden });
    }
    return json({});
  }) as unknown as typeof fetch;
  return patches;
}

function column(phase: string) {
  return screen.getByTestId(`board-column-${phase}`);
}

function drop(postId: string, phase: string) {
  act(() => {
    dnd.onDragEnd?.({
      active: { id: postId },
      over: { id: `board-col-${phase}`, data: { current: { phase } } },
    } as unknown as DragEndEvent);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  dnd.onDragEnd = null;
});

describe("PlannerBoard", () => {
  it("draws all six columns in phase order with their counts, cards sorted by scheduledAt", async () => {
    installFetch();
    render(<PlannerBoard onCardClick={() => {}} />);
    await screen.findByTestId("board-card-p-late");

    const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(["Not started", "Filming", "Editing", "Feedback", "Publish error", "Posted"]);
    expect(screen.getByTestId("board-count-FILMING").textContent).toBe("2");
    expect(screen.getByTestId("board-count-POSTED").textContent).toBe("1");
    expect(screen.getByTestId("board-count-EDITING").textContent).toBe("0");
    expect(within(column("EDITING")).getByText("No videos")).toBeTruthy();

    const filmingIds = within(column("FILMING"))
      .getAllByTestId(/^board-card-/)
      .map((el) => el.dataset.testid);
    expect(filmingIds).toEqual(["board-card-p-early", "board-card-p-late"]);
  });

  it("a card shows the deal tag with the deal name, in its phase column, with its status hint", async () => {
    installFetch();
    render(<PlannerBoard onCardClick={() => {}} />);
    const card = await screen.findByTestId("board-card-p-early");
    expect(column("FILMING").contains(card)).toBe(true);
    expect(within(card).getByTestId("deal-tag-camp-1").textContent).toContain("Glow Serum Launch");
    expect(within(card).getByTestId("board-hint-p-early").textContent).toBe("Needs approval");
    expect(screen.getByTestId("board-hint-p-live").textContent).toBe("Live");
    expect(within(screen.getByTestId("board-card-p-live")).getByTestId("deal-tag-none")).toBeTruthy();
  });

  it("a drop PATCHes {creativePhase} optimistically", async () => {
    const patches = installFetch();
    render(<PlannerBoard onCardClick={() => {}} />);
    await screen.findByTestId("board-card-p-late");

    drop("p-late", "EDITING");
    expect(column("EDITING").contains(screen.getByTestId("board-card-p-late"))).toBe(true);
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ url: "/api/posts/p-late", body: { creativePhase: "EDITING" } });
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("a drop that the server refuses (500) rolls the card back and toasts", async () => {
    installFetch({ patchStatus: 500 });
    render(<PlannerBoard onCardClick={() => {}} />);
    await screen.findByTestId("board-card-p-late");

    drop("p-late", "EDITING");
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Nope"));
    expect(column("FILMING").contains(screen.getByTestId("board-card-p-late"))).toBe(true);
    expect(screen.getByTestId("board-count-EDITING").textContent).toBe("0");
  });

  it("the StatusPicker ('Move to…') path PATCHes the new phase", async () => {
    const patches = installFetch();
    const user = userEvent.setup();
    render(<PlannerBoard onCardClick={() => {}} />);
    const card = await screen.findByTestId("board-card-p-late");

    await user.click(within(card).getByRole("button", { name: /change creative phase/i }));
    await user.click(await screen.findByRole("menuitem", { name: /feedback/i }));

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ url: "/api/posts/p-late", body: { creativePhase: "FEEDBACK" } });
    expect(column("FEEDBACK").contains(screen.getByTestId("board-card-p-late"))).toBe(true);
  });

  it("clicking a card, or Enter on its title, calls onCardClick with the table's derivation", async () => {
    installFetch();
    const onCardClick = vi.fn();
    const user = userEvent.setup();
    render(<PlannerBoard onCardClick={onCardClick} />);
    const card = await screen.findByTestId("board-card-p-late");

    const d = new Date("2026-11-18T15:00:00.000Z");
    const pad = (n: number) => String(n).padStart(2, "0");
    const localDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

    await user.click(card);
    expect(onCardClick).toHaveBeenLastCalledWith("camp-1", localDate, "p-late");

    onCardClick.mockClear();
    within(card).getByRole("button", { name: "Second filming post" }).focus();
    await user.keyboard("{Enter}");
    expect(onCardClick).toHaveBeenCalledTimes(1);
    expect(onCardClick).toHaveBeenLastCalledWith("camp-1", localDate, "p-late");

    // A post with no deal passes "" as the campaign id, as the table does.
    await user.click(screen.getByTestId("board-card-p-live"));
    expect(onCardClick.mock.calls.at(-1)?.[0]).toBe("");
  });

  it("says when the server window hid posts, and stays quiet when it did not", async () => {
    installFetch({ hidden: "37" });
    const { unmount } = render(<PlannerBoard onCardClick={() => {}} />);
    expect((await screen.findByTestId("planner-board-hidden")).textContent).toBe(
      "Showing the newest 500 posts.",
    );
    unmount();

    installFetch({ hidden: "0" });
    render(<PlannerBoard onCardClick={() => {}} />);
    await screen.findByTestId("board-card-p-late");
    expect(screen.queryByTestId("planner-board-hidden")).toBeNull();
  });

  it("a failed first load shows Retry, and Retry loads the board", async () => {
    global.fetch = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })) as unknown as typeof fetch;
    const user = userEvent.setup();
    render(<PlannerBoard onCardClick={() => {}} />);
    await screen.findByTestId("planner-board-error");

    installFetch();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByTestId("board-card-p-late");
  });
});
