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

const { toastMock, dnd, imp } = vi.hoisted(() => ({
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  dnd: { onDragEnd: null as null | ((e: DragEndEvent) => void) },
  imp: { readOnly: false },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: imp.readOnly, viewingName: null }),
}));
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
import { PLANNER_PHASE_CHANGED_EVENT, PLANNER_REFRESH_EVENT } from "@/lib/planner/refresh";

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
  imp.readOnly = false;
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const okJson = (body: unknown) =>
  ({ ok: true, status: 200, headers: new Headers(), json: async () => body }) as unknown as Response;

/**
 * GETs and PATCHes are answered from queues the test resolves by hand, so the
 * order the server answers in is the test's choice. An empty GET queue
 * answers with the fixture posts at once.
 */
function installManualFetch() {
  const gets: Array<ReturnType<typeof deferred<Response>>> = [];
  const patches: Array<ReturnType<typeof deferred<Response>>> = [];
  const postGets = { count: 0 };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "PATCH") {
      const d = deferred<Response>();
      patches.push(d);
      return d.promise;
    }
    if (url.includes("/api/campaigns")) return okJson(CAMPAIGNS);
    postGets.count += 1;
    if (postGets.count === 1) return okJson(POSTS.map((p) => ({ ...p })));
    const d = deferred<Response>();
    gets.push(d);
    return d.promise;
  }) as unknown as typeof fetch;
  return { gets, patches, postGets };
}

const withPhase = (id: string, creativePhase: string) =>
  POSTS.map((p) => (p.id === id ? { ...p, creativePhase } : { ...p }));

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

describe("PlannerBoard · review fixes (2026-11-14)", () => {
  it("M1: a refetch that answers with the OLD phase after the PATCH succeeds does not undo the move", async () => {
    const { gets, patches } = installManualFetch();
    render(<PlannerBoard onCardClick={() => {}} />);
    await screen.findByTestId("board-card-p-late");

    drop("p-late", "EDITING");
    await waitFor(() => expect(patches).toHaveLength(1));
    // A refetch starts while the PATCH is in flight.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(gets).toHaveLength(1));

    await act(async () => {
      patches[0].resolve(okJson({}));
    });
    // The GET read the row before the PATCH landed: it still says FILMING.
    await act(async () => {
      gets[0].resolve(okJson(POSTS.map((p) => ({ ...p }))));
    });

    expect(column("EDITING").contains(screen.getByTestId("board-card-p-late"))).toBe(true);
    expect(screen.getByTestId("board-count-FILMING").textContent).toBe("1");
  });

  it("M1: two quick moves of one card: the first move's settle does not drop the second move's guard", async () => {
    const { gets, patches } = installManualFetch();
    render(<PlannerBoard onCardClick={() => {}} />);
    await screen.findByTestId("board-card-p-late");

    drop("p-late", "EDITING");
    drop("p-late", "FEEDBACK");
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(column("FEEDBACK").contains(screen.getByTestId("board-card-p-late"))).toBe(true);

    await act(async () => {
      patches[0].resolve(okJson({}));
    });
    // A refetch after the first PATCH, before the second: the server says EDITING.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(gets).toHaveLength(1));
    await act(async () => {
      gets[0].resolve(okJson(withPhase("p-late", "EDITING")));
    });
    expect(column("FEEDBACK").contains(screen.getByTestId("board-card-p-late"))).toBe(true);

    await act(async () => {
      patches[1].resolve(okJson({}));
    });
    expect(column("FEEDBACK").contains(screen.getByTestId("board-card-p-late"))).toBe(true);
  });

  it("M2: a successful move tells the status strip; a refused one does not", async () => {
    const heard = vi.fn();
    window.addEventListener(PLANNER_PHASE_CHANGED_EVENT, heard);
    try {
      installFetch();
      const { unmount } = render(<PlannerBoard onCardClick={() => {}} />);
      await screen.findByTestId("board-card-p-late");
      drop("p-late", "EDITING");
      await waitFor(() => expect(heard).toHaveBeenCalledTimes(1));

      // The "Move to…" picker goes through the same path.
      const user = userEvent.setup();
      await user.click(
        within(screen.getByTestId("board-card-p-early")).getByRole("button", { name: /change creative phase/i }),
      );
      await user.click(await screen.findByRole("menuitem", { name: /posted/i }));
      await waitFor(() => expect(heard).toHaveBeenCalledTimes(2));
      unmount();

      heard.mockClear();
      installFetch({ patchStatus: 500 });
      render(<PlannerBoard onCardClick={() => {}} />);
      await screen.findByTestId("board-card-p-late");
      drop("p-late", "EDITING");
      await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
      expect(heard).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(PLANNER_PHASE_CHANGED_EVENT, heard);
    }
  });

  it("m1: under read-only View-as a card does not drag, its picker is disabled, and a drop sends nothing", async () => {
    imp.readOnly = true;
    const patches = installFetch();
    render(<PlannerBoard onCardClick={() => {}} />);
    const card = await screen.findByTestId("board-card-p-late");

    expect(card).toHaveAttribute("data-draggable", "false");
    const picker = within(card).getByRole("button", { name: /change creative phase/i });
    expect(picker).toBeDisabled();
    expect(picker.querySelector("span")?.className).toContain("opacity-40");

    drop("p-late", "EDITING");
    expect(column("FILMING").contains(screen.getByTestId("board-card-p-late"))).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(patches).toHaveLength(0);
  });

  it("m1: outside View-as the card is draggable and the picker is enabled", async () => {
    installFetch();
    render(<PlannerBoard onCardClick={() => {}} />);
    const card = await screen.findByTestId("board-card-p-late");
    expect(card).toHaveAttribute("data-draggable", "true");
    expect(within(card).getByRole("button", { name: /change creative phase/i })).toBeEnabled();
  });

  it("m5: with a refreshKey from the page it does NOT also listen to the refresh event (one fetch per event)", async () => {
    installFetch();
    const { rerender } = render(<PlannerBoard refreshKey={0} onCardClick={() => {}} />);
    await screen.findByTestId("board-card-p-late");
    const postReads = () =>
      (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => String(c[0]) === "/api/posts" && !(c[1] as RequestInit | undefined)?.method,
      ).length;
    expect(postReads()).toBe(1);

    // What the page does on the event: bump the key. The component must not
    // ALSO answer the event itself.
    act(() => {
      window.dispatchEvent(new CustomEvent(PLANNER_REFRESH_EVENT));
    });
    rerender(<PlannerBoard refreshKey={1} onCardClick={() => {}} />);
    await waitFor(() => expect(postReads()).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(postReads()).toBe(2);
  });

  it("m5: mounted without a refreshKey it still answers the refresh event itself", async () => {
    installFetch();
    render(<PlannerBoard onCardClick={() => {}} />);
    await screen.findByTestId("board-card-p-late");
    act(() => {
      window.dispatchEvent(new CustomEvent(PLANNER_REFRESH_EVENT));
    });
    await waitFor(() =>
      expect(
        (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]) === "/api/posts")
          .length,
      ).toBe(2),
    );
  });
});
