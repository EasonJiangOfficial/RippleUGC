// @vitest-environment jsdom
/**
 * Course leader builder · drag-reorder of MODULES and LESSONS (owner
 * 2026-07-31: "allow me to rearange the course lessons and modules … like the
 * order of them").
 *
 * Two layers of coverage, mirroring app/community/roadmap/__tests__/page.test.tsx:
 *  1. The pure helpers (`computeReorder`, `byDisplayOrder`, `announcementsFor`),
 *     exported specifically so the "one PUT with the full order" contract and
 *     the tie-break rule are testable without simulating DOM drag mechanics.
 *  2. Real, rendered end-to-end drags via dnd-kit's KeyboardSensor (Space to
 *     pick up, Arrow keys to move, Space to drop) — which simultaneously proves
 *     keyboard accessibility and exercises the actual
 *     DndContext/SortableContext/useSortable wiring rather than a substitute.
 *     jsdom has no layout engine, so each sortable node's
 *     `getBoundingClientRect` is mocked to reflect its CURRENT DOM position.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import CourseBuilderPage, {
  computeReorder,
  byDisplayOrder,
  announcementsFor,
} from "@/app/community/course/page";

// ── Pure helpers ───────────────────────────────────────────────────────────

const row = (id: string, sortOrder: number) => ({ id, sortOrder });

describe("computeReorder", () => {
  it("moves the dragged row and renumbers sortOrder densely (0..n-1)", () => {
    const next = computeReorder([row("a", 0), row("b", 1), row("c", 2)], "a", "c");
    expect(next).not.toBeNull();
    expect(next!.map((x) => x.id)).toEqual(["b", "c", "a"]);
    expect(next!.map((x) => x.sortOrder)).toEqual([0, 1, 2]);
  });

  it("moving upward works the same way", () => {
    const next = computeReorder([row("a", 0), row("b", 1), row("c", 2)], "c", "a");
    expect(next!.map((x) => x.id)).toEqual(["c", "a", "b"]);
    expect(next!.map((x) => x.sortOrder)).toEqual([0, 1, 2]);
  });

  it("produces the dense numbering the SERVER writes, so nothing needs reconciling", () => {
    // The server assigns 0..n-1 by payload position. If these two disagreed,
    // the optimistic state would silently drift from the database.
    const next = computeReorder([row("a", 0), row("b", 5), row("c", 99)], "c", "a");
    expect(next!.map((x) => x.sortOrder)).toEqual([0, 1, 2]);
  });

  it("returns null for a no-op drag (dropped on itself, or an unknown id)", () => {
    const current = [row("a", 0), row("b", 1)];
    expect(computeReorder(current, "a", "a")).toBeNull();
    expect(computeReorder(current, "a", "missing")).toBeNull();
    expect(computeReorder(current, "missing", "a")).toBeNull();
  });

  it("does not mutate the input array", () => {
    const current = [row("a", 0), row("b", 1)];
    computeReorder(current, "a", "b");
    expect(current.map((x) => x.id)).toEqual(["a", "b"]);
  });
});

describe("byDisplayOrder — ties on sortOrder still yield a deterministic order", () => {
  it("orders by sortOrder first", () => {
    const sorted = [row("z", 2), row("a", 0), row("m", 1)].sort(byDisplayOrder);
    expect(sorted.map((x) => x.id)).toEqual(["a", "m", "z"]);
  });

  it("breaks a TIE by id, so every pre-feature row (all sortOrder 0) still has one order", () => {
    // `sortOrder Int @default(0)` means production is full of ties. Two
    // different arrival orders must sort to the SAME result.
    const a = [row("c3", 0), row("c1", 0), row("c2", 0)].sort(byDisplayOrder);
    const b = [row("c2", 0), row("c3", 0), row("c1", 0)].sort(byDisplayOrder);
    expect(a.map((x) => x.id)).toEqual(["c1", "c2", "c3"]);
    expect(b.map((x) => x.id)).toEqual(a.map((x) => x.id));
  });

  it("is a TOTAL order — sorting any permutation gives the identical result", () => {
    const rows = [row("b", 0), row("a", 0), row("d", 1), row("c", 1)];
    const permutations = [
      [rows[0], rows[1], rows[2], rows[3]],
      [rows[3], rows[2], rows[1], rows[0]],
      [rows[2], rows[0], rows[3], rows[1]],
    ];
    const results = permutations.map((p) => [...p].sort(byDisplayOrder).map((x) => x.id));
    expect(results[0]).toEqual(["a", "b", "c", "d"]);
    expect(new Set(results.map((r) => r.join(",")))).toEqual(new Set([results[0].join(",")]));
  });

  it("tolerates GAPS left by deletes (nothing assumes contiguity)", () => {
    const sorted = [row("c", 7), row("a", 0), row("b", 3)].sort(byDisplayOrder);
    expect(sorted.map((x) => x.id)).toEqual(["a", "b", "c"]);
  });
});

describe("announcementsFor", () => {
  const items = [
    { id: "m1", title: "After Deal Modules" },
    { id: "m2", title: "Getting Started" },
  ];

  it("speaks TITLES, never raw database ids", () => {
    const a = announcementsFor(items, "section");
    const started = a.onDragStart!({ active: { id: "m1" } } as never) as string;
    expect(started).toContain("After Deal Modules");
    expect(started).not.toContain("m1");
    expect(started).toMatch(/arrow keys/i);
  });

  it("names both rows when moving over a neighbour", () => {
    const a = announcementsFor(items, "section");
    const over = a.onDragOver!({ active: { id: "m1" }, over: { id: "m2" } } as never) as string;
    expect(over).toContain("After Deal Modules");
    expect(over).toContain("Getting Started");
  });

  it("falls back to the NOUN for an id no longer in the list (stale event)", () => {
    expect(
      announcementsFor(items, "section").onDragStart!({ active: { id: "gone" } } as never),
    ).toContain("section");
    expect(
      announcementsFor(items, "lesson").onDragStart!({ active: { id: "gone" } } as never),
    ).toContain("lesson");
  });
});

// ── Rendered component ─────────────────────────────────────────────────────

interface FixtureModule {
  id: string;
  title: string;
  summary: null;
  sortOrder: number;
  lessons: ReturnType<typeof makeLesson>[];
}

function makeLesson(id: string, title: string, sortOrder: number) {
  return {
    id,
    title,
    description: null,
    videoPath: null,
    pdfPath: null,
    textContent: "body",
    durationSec: null,
    resources: null,
    sortOrder,
    hasVideo: false,
    hasPdf: false,
    hasText: true,
    isEmpty: false,
    orgResources: [],
  };
}

function fetchRouter(opts: {
  modules: FixtureModule[];
  onModuleReorder?: () => { ok: boolean; status?: number; json: () => Promise<unknown> };
  onLessonReorder?: () => { ok: boolean; status?: number; json: () => Promise<unknown> };
  log?: { url: string; method: string; body: unknown }[];
}) {
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    opts.log?.push({ url: u, method, body });

    if (u.includes("/api/org/resources")) {
      return { ok: true, json: async () => ({ resources: [] }) };
    }
    if (u === "/api/community/courses" && method === "GET") {
      return {
        ok: true,
        json: async () => ({
          courses: [
            {
              id: "course-1",
              title: "UGM Course",
              summary: null,
              published: false,
              modules: opts.modules,
            },
          ],
        }),
      };
    }
    if (u === "/api/community/courses/modules/reorder" && method === "PUT") {
      return opts.onModuleReorder?.() ?? { ok: true, json: async () => ({ ok: true }) };
    }
    if (u === "/api/community/courses/lessons/reorder" && method === "PUT") {
      return opts.onLessonReorder?.() ?? { ok: true, json: async () => ({ ok: true }) };
    }
    return { ok: true, json: async () => ({}) };
  }) as unknown as typeof fetch;
}

/** REAL rows carry `data-dnd-row`; the `DragOverlay` preview deliberately does
 *  not (it carries only `data-dnd-id`, so it measures as the row it previews —
 *  see below). Reading order from `data-dnd-row` therefore gives the visible
 *  order without double-counting the in-flight preview. */
const moduleOrder = () =>
  Array.from(document.querySelectorAll('[data-dnd-row="module"]')).map(
    (el) => el.getAttribute("data-dnd-id")!,
  );
const lessonOrder = () =>
  Array.from(document.querySelectorAll('[data-dnd-row="lesson"]')).map(
    (el) => el.getAttribute("data-dnd-id")!,
  );

/** jsdom has no layout engine, so every real `getBoundingClientRect` is
 *  all-zeros and dnd-kit's keyboard coordinate math (which compares rect.top)
 *  collapses. Mock it to reflect each node's CURRENT position among its own
 *  siblings, recomputed on every call so it stays correct as dnd-kit re-renders
 *  mid-drag.
 *
 *  This MUST also cover the `DragOverlay` preview: dnd-kit derives the keyboard
 *  sensor's `collisionRect` from the overlay node when one is rendered, so an
 *  unmocked (all-zero) overlay silently breaks every drag — the sensor compares
 *  a zero rect against real ones and picks the wrong neighbour, or none. The
 *  preview shares its row's `data-dnd-id`, so looking the id up in whichever
 *  list contains it gives the overlay exactly the rect of the row it previews. */
function installRectMock(rowHeight = 60) {
  const original = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const id = this.getAttribute?.("data-dnd-id");
    if (id == null) return original.call(this);
    const lessons = lessonOrder();
    const siblings = lessons.includes(id) ? lessons : moduleOrder();
    const top = Math.max(0, siblings.indexOf(id)) * rowHeight;
    return {
      width: 300,
      height: rowHeight,
      top,
      left: 0,
      right: 300,
      bottom: top + rowHeight,
      x: 0,
      y: top,
      toJSON() {
        return {};
      },
    } as DOMRect;
  };
  return () => {
    Element.prototype.getBoundingClientRect = original;
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** dnd-kit's KeyboardSensor updates its drag context via React state; each
 *  keydown's effect must flush before the NEXT is fired, or the sensor reads
 *  stale context. A real user's keypresses are naturally spaced out. */
async function tick(ms = 10) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Space (pick up) → ArrowDown ×n → Space (drop): the real dnd-kit keyboard
 *  drag, no pointer involved. */
async function keyboardDragDown(handle: HTMLElement, steps = 1) {
  handle.focus();
  fireEvent.keyDown(handle, { code: "Space" });
  await tick();
  for (let i = 0; i < steps; i++) {
    fireEvent.keyDown(handle, { code: "ArrowDown" });
    await tick();
  }
  fireEvent.keyDown(handle, { code: "Space" });
  await tick();
}

const FIXTURE: FixtureModule[] = [
  {
    id: "m1",
    title: "After Deal Modules",
    summary: null,
    sortOrder: 0,
    lessons: [
      makeLesson("l1", "Optimizing UGC Workflow", 0),
      makeLesson("l2", "How to Ideate", 1),
      makeLesson("l3", "How To Warmup Your Accounts", 2),
    ],
  },
  {
    id: "m2",
    title: "Getting Started",
    summary: null,
    sortOrder: 1,
    lessons: [makeLesson("l9", "Intro", 0)],
  },
];

describe("CourseBuilderPage · keyboard drag-reorder (real dnd-kit KeyboardSensor)", () => {
  it("reorders LESSONS within a module and issues ONE PUT with the full new order", async () => {
    const restoreRects = installRectMock();
    try {
      const log: { url: string; method: string; body: unknown }[] = [];
      vi.stubGlobal("fetch", fetchRouter({ modules: FIXTURE, log }));

      render(<CourseBuilderPage />);
      await waitFor(() => expect(screen.getByText("Optimizing UGC Workflow")).toBeInTheDocument());
      expect(lessonOrder()).toEqual(["l1", "l2", "l3", "l9"]);

      await keyboardDragDown(
        screen.getByRole("button", { name: 'Reorder lesson "Optimizing UGC Workflow"' }),
      );

      await waitFor(() => {
        const calls = log.filter((c) => c.url === "/api/community/courses/lessons/reorder");
        expect(calls.length).toBe(1);
      });
      const call = log.find((c) => c.url === "/api/community/courses/lessons/reorder")!;
      const body = call.body as { moduleId: string; lessonIds: string[] };
      expect(body.moduleId).toBe("m1");
      // The COMPLETE order for that module, exactly once each.
      expect(body.lessonIds).toEqual(["l2", "l1", "l3"]);
      // The other module's lesson is not in the payload — the write is scoped.
      expect(body.lessonIds).not.toContain("l9");
      // And the UI shows the new order.
      expect(lessonOrder()).toEqual(["l2", "l1", "l3", "l9"]);
    } finally {
      restoreRects();
    }
  });

  it("reorders MODULES within a course and issues ONE PUT with the full new order", async () => {
    const restoreRects = installRectMock();
    try {
      const log: { url: string; method: string; body: unknown }[] = [];
      vi.stubGlobal("fetch", fetchRouter({ modules: FIXTURE, log }));

      render(<CourseBuilderPage />);
      await waitFor(() => expect(screen.getByText("After Deal Modules")).toBeInTheDocument());
      expect(moduleOrder()).toEqual(["m1", "m2"]);

      await keyboardDragDown(
        screen.getByRole("button", { name: 'Reorder section "After Deal Modules"' }),
      );

      await waitFor(() => {
        const calls = log.filter((c) => c.url === "/api/community/courses/modules/reorder");
        expect(calls.length).toBe(1);
      });
      const body = log.find((c) => c.url === "/api/community/courses/modules/reorder")!.body as {
        courseId: string;
        moduleIds: string[];
      };
      expect(body.courseId).toBe("course-1");
      expect(body.moduleIds).toEqual(["m2", "m1"]);
      expect(moduleOrder()).toEqual(["m2", "m1"]);
    } finally {
      restoreRects();
    }
  });

  it("a lesson drag NEVER issues a module reorder", async () => {
    const restoreRects = installRectMock();
    try {
      const log: { url: string; method: string; body: unknown }[] = [];
      vi.stubGlobal("fetch", fetchRouter({ modules: FIXTURE, log }));

      render(<CourseBuilderPage />);
      await waitFor(() => expect(screen.getByText("How to Ideate")).toBeInTheDocument());

      await keyboardDragDown(screen.getByRole("button", { name: 'Reorder lesson "How to Ideate"' }));

      await waitFor(() =>
        expect(log.some((c) => c.url === "/api/community/courses/lessons/reorder")).toBe(true),
      );
      // The nested DndContexts are what guarantee this: a lesson drag is
      // invisible to the module context above it, which is also why a lesson
      // can never be dropped into a different module.
      expect(log.some((c) => c.url === "/api/community/courses/modules/reorder")).toBe(false);
    } finally {
      restoreRects();
    }
  });
});

describe("CourseBuilderPage · optimistic update ROLLS BACK on a failed save", () => {
  it("lessons: a 409 snaps the order back and surfaces the error", async () => {
    const restoreRects = installRectMock();
    try {
      vi.stubGlobal(
        "fetch",
        fetchRouter({
          modules: FIXTURE,
          onLessonReorder: () => ({
            ok: false,
            status: 409,
            json: async () => ({
              error:
                "Send the complete lesson order — every lesson exactly once. Reload and try again.",
              code: "incomplete_order",
            }),
          }),
        }),
      );

      render(<CourseBuilderPage />);
      await waitFor(() => expect(screen.getByText("Optimizing UGC Workflow")).toBeInTheDocument());
      expect(lessonOrder()).toEqual(["l1", "l2", "l3", "l9"]);

      await keyboardDragDown(
        screen.getByRole("button", { name: 'Reorder lesson "Optimizing UGC Workflow"' }),
      );

      await waitFor(() =>
        expect(screen.getByText(/Send the complete lesson order/)).toBeInTheDocument(),
      );
      // Visibly snapped back — never a silent lie.
      expect(lessonOrder()).toEqual(["l1", "l2", "l3", "l9"]);
    } finally {
      restoreRects();
    }
  });

  it("lessons: a stale_order 409 (the concurrent-reorder race) also rolls back", async () => {
    // Two leaders dragging the same module at once surfaces as `stale_order`
    // specifically. The client doesn't branch on `code` — it treats every
    // non-ok response identically — but that must be PROVEN for this named
    // reason rather than assumed by analogy: the loser of the race must not be
    // left looking at an order the database never accepted.
    const restoreRects = installRectMock();
    try {
      vi.stubGlobal(
        "fetch",
        fetchRouter({
          modules: FIXTURE,
          onLessonReorder: () => ({
            ok: false,
            status: 409,
            json: async () => ({ error: "Reload and try again.", code: "stale_order" }),
          }),
        }),
      );

      render(<CourseBuilderPage />);
      await waitFor(() => expect(screen.getByText("How to Ideate")).toBeInTheDocument());

      await keyboardDragDown(screen.getByRole("button", { name: 'Reorder lesson "How to Ideate"' }));

      await waitFor(() => expect(screen.getByText(/Reload and try again/)).toBeInTheDocument());
      expect(lessonOrder()).toEqual(["l1", "l2", "l3", "l9"]);
    } finally {
      restoreRects();
    }
  });

  it("modules: a failed save snaps the section order back and surfaces the error", async () => {
    const restoreRects = installRectMock();
    try {
      vi.stubGlobal(
        "fetch",
        fetchRouter({
          modules: FIXTURE,
          onModuleReorder: () => ({
            ok: false,
            status: 409,
            json: async () => ({
              error:
                "Send the complete section order — every section exactly once. Reload and try again.",
              code: "incomplete_order",
            }),
          }),
        }),
      );

      render(<CourseBuilderPage />);
      await waitFor(() => expect(screen.getByText("After Deal Modules")).toBeInTheDocument());
      expect(moduleOrder()).toEqual(["m1", "m2"]);

      await keyboardDragDown(
        screen.getByRole("button", { name: 'Reorder section "After Deal Modules"' }),
      );

      await waitFor(() =>
        expect(screen.getByText(/Send the complete section order/)).toBeInTheDocument(),
      );
      expect(moduleOrder()).toEqual(["m1", "m2"]);
    } finally {
      restoreRects();
    }
  });

  it("the error is dismissible, so a failed drag doesn't wedge the surface", async () => {
    const restoreRects = installRectMock();
    try {
      vi.stubGlobal(
        "fetch",
        fetchRouter({
          modules: FIXTURE,
          onLessonReorder: () => ({
            ok: false,
            status: 409,
            json: async () => ({ error: "Reload and try again." }),
          }),
        }),
      );

      render(<CourseBuilderPage />);
      await waitFor(() => expect(screen.getByText("How to Ideate")).toBeInTheDocument());
      await keyboardDragDown(screen.getByRole("button", { name: 'Reorder lesson "How to Ideate"' }));
      await waitFor(() => expect(screen.getByText(/Reload and try again/)).toBeInTheDocument());

      fireEvent.click(screen.getByRole("button", { name: "Dismiss reorder error" }));
      await waitFor(() => expect(screen.queryByText(/Reload and try again/)).toBeNull());
    } finally {
      restoreRects();
    }
  });
});

describe("CourseBuilderPage · drag affordances", () => {
  it("renders a dedicated, labelled handle for every module and lesson", async () => {
    vi.stubGlobal("fetch", fetchRouter({ modules: FIXTURE }));
    render(<CourseBuilderPage />);
    await waitFor(() => expect(screen.getByText("After Deal Modules")).toBeInTheDocument());

    // A real handle per row — NOT a draggable whole row, which would fight the
    // pencil and trash buttons already living there.
    expect(
      screen.getByRole("button", { name: 'Reorder section "After Deal Modules"' }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: 'Reorder section "Getting Started"' })).toBeTruthy();
    for (const title of ["Optimizing UGC Workflow", "How to Ideate", "Intro"]) {
      expect(screen.getByRole("button", { name: `Reorder lesson "${title}"` })).toBeTruthy();
    }
  });

  it("keeps the edit and delete controls as separate, non-drag targets", async () => {
    vi.stubGlobal("fetch", fetchRouter({ modules: FIXTURE }));
    render(<CourseBuilderPage />);
    await waitFor(() => expect(screen.getByText("After Deal Modules")).toBeInTheDocument());

    // The handle is its own element; the row's existing affordances survive.
    expect(screen.getAllByRole("button", { name: "Delete lesson" }).length).toBe(4);
    expect(screen.getAllByRole("button", { name: "Edit lesson" }).length).toBe(4);
    expect(screen.getAllByRole("button", { name: "Delete section" }).length).toBe(2);
  });

  it("the handle is a real 44px touch target and opts out of browser touch scrolling", async () => {
    vi.stubGlobal("fetch", fetchRouter({ modules: FIXTURE }));
    render(<CourseBuilderPage />);
    await waitFor(() => expect(screen.getByText("Intro")).toBeInTheDocument());

    const handle = screen.getByRole("button", { name: 'Reorder lesson "Intro"' });
    // p-2.5 around a 16px icon ≈ 44×44; the matching -m-2.5 keeps the visible
    // row from growing. `touch-none` stops the page scrolling instead of
    // starting the drag on touch.
    expect(handle.className).toContain("p-2.5");
    expect(handle.className).toContain("-m-2.5");
    expect(handle.className).toContain("touch-none");
  });
});
