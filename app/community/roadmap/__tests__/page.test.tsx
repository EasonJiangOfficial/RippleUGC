// @vitest-environment jsdom
/**
 * Roadmap leader builder · drag-reorder (dnd-kit) + multi-lesson linking
 * (owner 2026-07-24).
 *
 * Two layers of coverage:
 *  1. The pure reorder math (`computeStepReorder` / `reorderPayload`),
 *     exported specifically so the "one PUT with the full order, week
 *     re-parented only on a genuine cross-week drop" contract is directly
 *     testable without simulating real DOM drag mechanics.
 *  2. A real, rendered end-to-end drag via dnd-kit's KeyboardSensor
 *     (Space to pick up, Arrow keys to move, Space to drop) — jsdom has no
 *     layout engine, so every sortable row's `getBoundingClientRect` is
 *     mocked to reflect its CURRENT DOM position (a standard technique for
 *     testing dnd-kit under jsdom); this exercises the actual
 *     DndContext/SortableContext/useSortable/KeyboardSensor wiring, not a
 *     hand-rolled substitute.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import RoadmapBuilderPage, { computeStepReorder, reorderPayload, announcementsFor } from "../page";
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from "@/__tests__/helpers/select-field";

// ── Pure reorder math ──────────────────────────────────────────────────────

interface MiniStep {
  id: string;
  week: number;
  sortOrder: number;
}

function step(id: string, week: number, sortOrder: number): MiniStep {
  return { id, week, sortOrder };
}

describe("computeStepReorder", () => {
  it("a pure within-week reorder never changes `week`, and renumbers sortOrder densely", () => {
    const current = [step("a", 1, 0), step("b", 1, 1), step("c", 1, 2)];
    const result = computeStepReorder(current as never, "a", "c");
    expect(result).not.toBeNull();
    expect(result!.ordered.map((s) => s.id)).toEqual(["b", "c", "a"]);
    expect(result!.ordered.map((s) => (s as unknown as MiniStep).sortOrder)).toEqual([0, 1, 2]);
    expect(result!.changedWeek).toBeNull();
  });

  it("dropping a step among another week's group re-parents it to that week (cross-week drag)", () => {
    const current = [step("a", 1, 0), step("b", 1, 1), step("c", 2, 0), step("d", 2, 1)];
    // Drag "a" (week 1) to land on "d" (week 2) — it should adopt week 2 from
    // its new preceding neighbor "c".
    const result = computeStepReorder(current as never, "a", "d");
    expect(result).not.toBeNull();
    // arrayMove(current, 0, 3) lands "a" AFTER "d" (dnd-kit's own splice-based
    // semantics) — either way it now sits among week 2's group.
    expect(result!.ordered.map((s) => s.id)).toEqual(["b", "c", "d", "a"]);
    const moved = result!.ordered.find((s) => s.id === "a")!;
    expect(moved.week).toBe(2);
    expect(result!.changedWeek).toEqual({ id: "a", week: 2 });
  });

  it("dropping at the very top of the list adopts the FOLLOWING neighbor's week", () => {
    const current = [step("a", 2, 0), step("b", 1, 0), step("c", 1, 1)];
    // "a" is week 2 but rendered first only because of the fixture order;
    // dragging "c" to the very top should adopt whatever week is now next to it.
    const result = computeStepReorder(current as never, "c", "a");
    expect(result).not.toBeNull();
    const moved = result!.ordered.find((s) => s.id === "c")!;
    // "c" lands before "a" (week 2) with nothing preceding it, so it takes
    // the FOLLOWING neighbor's week.
    expect(result!.ordered[0].id).toBe("c");
    expect(moved.week).toBe(2);
  });

  it("returns null for a no-op drag (dropped on itself, or an unknown id)", () => {
    const current = [step("a", 1, 0), step("b", 1, 1)];
    expect(computeStepReorder(current as never, "a", "a")).toBeNull();
    expect(computeStepReorder(current as never, "a", "missing")).toBeNull();
  });
});

describe("reorderPayload", () => {
  it("includes every step exactly once, `week` present ONLY on the changed step", () => {
    const ordered = [step("b", 1, 0), step("c", 2, 1), step("a", 2, 2)];
    const payload = reorderPayload(ordered as never, { id: "a", week: 2 });
    expect(payload).toEqual([
      { id: "b" },
      { id: "c" },
      { id: "a", week: 2 },
    ]);
  });

  it("omits `week` entirely for a pure within-week reorder (changedWeek null)", () => {
    const ordered = [step("b", 1, 0), step("a", 1, 1)];
    const payload = reorderPayload(ordered as never, null);
    expect(payload).toEqual([{ id: "b" }, { id: "a" }]);
  });
});

describe("announcementsFor", () => {
  const steps = [
    { ...step("s1", 1, 0), title: "Post your first video" },
    { ...step("s2", 1, 1), title: "Watch onboarding" },
  ];

  it("speaks step TITLES, never raw ids", () => {
    const a = announcementsFor(steps as never);
    const start = a.onDragStart!({ active: { id: "s1" } } as never);
    expect(start).toContain("Post your first video");
    expect(start).not.toMatch(/\bs1\b/);

    const over = a.onDragOver!({ active: { id: "s1" }, over: { id: "s2" } } as never);
    expect(over).toContain("Post your first video");
    expect(over).toContain("Watch onboarding");
    expect(over).not.toMatch(/\bs1\b|\bs2\b/);

    const end = a.onDragEnd!({ active: { id: "s1" }, over: { id: "s2" } } as never);
    expect(end).toContain("Post your first video");
    expect(end).toContain("Watch onboarding");

    const cancel = a.onDragCancel!({ active: { id: "s1" } } as never);
    expect(cancel).toContain("Post your first video");
  });

  it("falls back gracefully for an id no longer in the list (stale event)", () => {
    const a = announcementsFor(steps as never);
    expect(a.onDragStart!({ active: { id: "gone" } } as never)).toContain("step");
  });
});

// ── Rendered component: drag-reorder + multi-lesson picker ─────────────────

function makeStep(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "step-1",
    kind: "TODO",
    title: "Untitled",
    description: null,
    week: 1,
    sortOrder: 0,
    dueDayOffset: 2,
    startDayOffset: null,
    notifyTeamOnComplete: false,
    fields: [],
    ...overrides,
  };
}

function fetchRouter(opts: {
  steps: ReturnType<typeof makeStep>[];
  lessons?: { id: string; title: string; hasVideo: boolean; hasPdf: boolean; hasText: boolean; isEmpty: boolean }[];
  onReorder?: (body: { steps: { id: string; week?: number }[] }) => { ok: boolean; status?: number; json: () => Promise<unknown> };
  onPatch?: (id: string, body: unknown) => void;
  log?: { url: string; method: string; body: unknown }[];
}) {
  const lessons = opts.lessons ?? [];
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    opts.log?.push({ url: u, method, body });

    if (String(u).includes("/api/org/resources?all=1")) {
      return { ok: true, json: async () => ({ resources: [] }) };
    }
    if (u === "/api/community/roadmap" && method === "GET") {
      return { ok: true, json: async () => ({ roadmap: { title: "R", published: true }, steps: opts.steps, weeks: [] }) };
    }
    if (u === "/api/community/courses") {
      return {
        ok: true,
        json: async () => ({
          courses: [{ title: "Course", modules: [{ id: "m1", title: "Module 1", lessons }] }],
        }),
      };
    }
    if (u === "/api/community/roadmap/progress") {
      return { ok: true, json: async () => ({ progress: null }) };
    }
    if (u === "/api/community/roadmap/steps/reorder" && method === "PUT") {
      if (opts.onReorder) return opts.onReorder(body);
      return {
        ok: true,
        json: async () => ({
          steps: (body.steps as { id: string; week?: number }[]).map((s, i) => ({
            id: s.id,
            week: s.week ?? opts.steps.find((x) => x.id === s.id)?.week ?? 1,
            sortOrder: i,
          })),
        }),
      };
    }
    if (u.startsWith("/api/community/roadmap/steps/") && method === "PATCH") {
      const id = u.split("/").pop()!;
      opts.onPatch?.(id, body);
      return { ok: true, json: async () => ({ step: { id } }) };
    }
    if (u === "/api/community/roadmap/steps" && method === "POST") {
      return { ok: true, json: async () => ({ step: { id: "new-step" } }) };
    }
    return { ok: true, json: async () => ({}) };
  }) as unknown as typeof fetch;
}

/** Rows (the sortable `<li>`) carry `data-dnd-id={step.id}` — extracting
 *  these in DOM order gives the CURRENT visible order directly, with no
 *  text matching needed. Scoped to `li` specifically because `StepDragPreview`
 *  (rendered inside `DragOverlay` while dragging) ALSO carries the same
 *  `data-dnd-id` on its own `div`, so an unscoped query would double-count
 *  the active id while a drag is in flight. */
function domOrder(): string[] {
  return Array.from(document.querySelectorAll("li[data-dnd-id]")).map(
    (el) => el.getAttribute("data-dnd-id")!,
  );
}

/** jsdom has no layout engine — every element's real `getBoundingClientRect`
 *  is all-zeros, which breaks dnd-kit's keyboard coordinate math (it filters
 *  neighbors by comparing rect.top values). Mock it to reflect each sortable
 *  row's CURRENT position in `domOrder()`, recomputed on every call so it
 *  stays correct as dnd-kit re-renders mid-drag. The `DragOverlay`'s own
 *  `StepDragPreview` carries the SAME `data-dnd-id` as the row it previews,
 *  so it transparently gets the same measured rect as that row (its real
 *  position doesn't matter for the sensor math dnd-kit needs to move focus). */
function installRectMock(rowHeight = 60) {
  const original = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const id = this.getAttribute?.("data-dnd-id");
    if (id == null) return original.call(this);
    const order = domOrder();
    const index = order.indexOf(id);
    const top = index * rowHeight;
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
 *  keydown's effect must flush before the NEXT keydown is fired (dnd-kit
 *  reads `context.current.active`/`over`, populated by an effect) — firing
 *  three keydowns back-to-back with no tick in between makes the sensor see
 *  stale context. A real user's keypresses are naturally spaced out; this
 *  just gives React the same chance to commit between them. */
async function tick(ms = 10) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("RoadmapBuilderPage · keyboard drag-reorder (real dnd-kit KeyboardSensor)", () => {
  it("Space to pick up, ArrowDown to move, Space to drop issues ONE PUT with the full new order", async () => {
    const restoreRects = installRectMock();
    try {
      const steps = [
        makeStep({ id: "s1", title: "Alpha", sortOrder: 0 }),
        makeStep({ id: "s2", title: "Bravo", sortOrder: 1 }),
        makeStep({ id: "s3", title: "Charlie", sortOrder: 2 }),
      ];
      const log: { url: string; method: string; body: unknown }[] = [];
      vi.stubGlobal("fetch", fetchRouter({ steps, log }));

      render(<RoadmapBuilderPage />);
      await waitFor(() => expect(screen.getByText("Alpha")).toBeInTheDocument());
      expect(domOrder()).toEqual(["s1", "s2", "s3"]);

      const handle = screen.getByRole("button", { name: 'Reorder "Alpha"' });
      handle.focus();
      fireEvent.keyDown(handle, { code: "Space" }); // pick up
      await tick();
      fireEvent.keyDown(handle, { code: "ArrowDown" }); // move past "Bravo"
      await tick();
      fireEvent.keyDown(handle, { code: "Space" }); // drop
      await tick();

      await waitFor(() => {
        const reorderCalls = log.filter((c) => c.url === "/api/community/roadmap/steps/reorder");
        expect(reorderCalls.length).toBe(1);
      });
      const reorderCall = log.find((c) => c.url === "/api/community/roadmap/steps/reorder")!;
      const payload = reorderCall.body as { steps: { id: string; week?: number }[] };
      expect(payload.steps.map((s) => s.id)).toEqual(["s2", "s1", "s3"]);
      // A pure within-week move — no item carries `week`.
      expect(payload.steps.every((s) => s.week === undefined)).toBe(true);
    } finally {
      restoreRects();
    }
  });

  // Gap closed: the within-week test above only ever exercises `changedWeek
  // === null`. WEEKS are the roadmap's primary organizer (H1 docblock) and
  // `computeStepReorder`'s re-parenting rule is exactly the cross-week case —
  // this drives it through the REAL KeyboardSensor (not the pure function
  // directly) so the whole wiring (sensors → collision detection →
  // `handleDragEnd` → `reorderPayload` → the PUT body) is proven end to end.
  it("keyboard-dragging a step ACROSS a week boundary sends the correct week + order in ONE PUT", async () => {
    const restoreRects = installRectMock();
    try {
      const steps = [
        makeStep({ id: "s1", title: "Alpha", week: 1, sortOrder: 0 }),
        makeStep({ id: "s2", title: "Bravo", week: 1, sortOrder: 1 }),
        makeStep({ id: "s3", title: "Charlie", week: 2, sortOrder: 0 }),
      ];
      const log: { url: string; method: string; body: unknown }[] = [];
      vi.stubGlobal("fetch", fetchRouter({ steps, log }));

      render(<RoadmapBuilderPage />);
      await waitFor(() => expect(screen.getByText("Alpha")).toBeInTheDocument());
      expect(domOrder()).toEqual(["s1", "s2", "s3"]);
      // Confirm the two weeks actually render as distinct sections before the drag.
      expect(screen.getByText("Week 1")).toBeInTheDocument();
      expect(screen.getByText("Week 2")).toBeInTheDocument();

      const handle = screen.getByRole("button", { name: 'Reorder "Bravo"' });
      handle.focus();
      fireEvent.keyDown(handle, { code: "Space" }); // pick up "Bravo" (week 1)
      await tick();
      fireEvent.keyDown(handle, { code: "ArrowDown" }); // move past "Charlie" (week 2) — crosses the boundary
      await tick();
      fireEvent.keyDown(handle, { code: "Space" }); // drop
      await tick();

      await waitFor(() => {
        const reorderCalls = log.filter((c) => c.url === "/api/community/roadmap/steps/reorder");
        expect(reorderCalls.length).toBe(1);
      });
      const reorderCall = log.find((c) => c.url === "/api/community/roadmap/steps/reorder")!;
      const payload = reorderCall.body as { steps: { id: string; week?: number }[] };
      expect(payload.steps.map((s) => s.id)).toEqual(["s1", "s3", "s2"]);
      // Only the step that actually crossed the boundary carries `week` — it
      // adopts "Charlie"'s week (2), the neighbor it now sits after. The
      // other two entries carry no `week` at all (server leaves them alone).
      expect(payload.steps.find((s) => s.id === "s2")).toEqual({ id: "s2", week: 2 });
      expect(payload.steps.find((s) => s.id === "s1")).toEqual({ id: "s1" });
      expect(payload.steps.find((s) => s.id === "s3")).toEqual({ id: "s3" });
    } finally {
      restoreRects();
    }
  });

  it("rolls back the optimistic reorder and shows an error on a 409 incomplete_order", async () => {
    const restoreRects = installRectMock();
    try {
      const steps = [
        makeStep({ id: "s1", title: "Alpha", sortOrder: 0 }),
        makeStep({ id: "s2", title: "Bravo", sortOrder: 1 }),
      ];
      vi.stubGlobal(
        "fetch",
        fetchRouter({
          steps,
          onReorder: () => ({
            ok: false,
            status: 409,
            json: async () => ({
              error: "Send the complete roadmap order: every step exactly once. Reload and try again.",
              code: "incomplete_order",
              expected: 2,
              received: 2,
            }),
          }),
        }),
      );

      render(<RoadmapBuilderPage />);
      await waitFor(() => expect(screen.getByText("Alpha")).toBeInTheDocument());
      expect(domOrder()).toEqual(["s1", "s2"]);

      const handle = screen.getByRole("button", { name: 'Reorder "Alpha"' });
      handle.focus();
      fireEvent.keyDown(handle, { code: "Space" }); // pick up
      await tick();
      fireEvent.keyDown(handle, { code: "ArrowDown" }); // move past "Bravo"
      await tick();
      fireEvent.keyDown(handle, { code: "Space" }); // drop
      await tick();

      await waitFor(() => {
        expect(
          screen.getByText(/Send the complete roadmap order|Reload and try again/),
        ).toBeInTheDocument();
      });
      // Rolled back to the original order.
      expect(domOrder()).toEqual(["s1", "s2"]);
    } finally {
      restoreRects();
    }
  });

  // Gap closed: two leaders reordering the same roadmap concurrently is the
  // `stale_order` code specifically (lib/community/roadmap.ts's `reorderRoadmapSteps`
  // — a step deleted/mutated mid-flight, mapped to 409 by the route). The
  // client's `api()`/`handleDragEnd` plumbing doesn't branch on `code` at all —
  // it reacts to ANY non-ok response identically — but that fact itself is
  // exactly what must be proven for THIS named reason, not assumed by analogy
  // to `incomplete_order` above: the loser's optimistic reorder must be rolled
  // back and the error surfaced, never silently dropped nor left lying in a
  // stale "looks like it worked" UI state.
  it("rolls back the optimistic reorder and shows an error on a 409 stale_order (the concurrent-reorder race)", async () => {
    const restoreRects = installRectMock();
    try {
      const steps = [
        makeStep({ id: "s1", title: "Alpha", sortOrder: 0 }),
        makeStep({ id: "s2", title: "Bravo", sortOrder: 1 }),
      ];
      vi.stubGlobal(
        "fetch",
        fetchRouter({
          steps,
          onReorder: () => ({
            ok: false,
            status: 409,
            json: async () => ({
              error: "Send the complete roadmap order: every step exactly once. Reload and try again.",
              code: "stale_order",
              expected: 2,
              received: 2,
            }),
          }),
        }),
      );

      render(<RoadmapBuilderPage />);
      await waitFor(() => expect(screen.getByText("Alpha")).toBeInTheDocument());
      expect(domOrder()).toEqual(["s1", "s2"]);

      const handle = screen.getByRole("button", { name: 'Reorder "Alpha"' });
      handle.focus();
      fireEvent.keyDown(handle, { code: "Space" }); // pick up — this leader is the RACE LOSER
      await tick();
      fireEvent.keyDown(handle, { code: "ArrowDown" }); // move past "Bravo"
      await tick();
      fireEvent.keyDown(handle, { code: "Space" }); // drop
      await tick();

      await waitFor(() => {
        expect(
          screen.getByText(/Send the complete roadmap order|Reload and try again/),
        ).toBeInTheDocument();
      });
      // Rolled back to the server's real (pre-race) order — the loser's UI
      // never keeps showing an order the server didn't actually persist.
      expect(domOrder()).toEqual(["s1", "s2"]);
    } finally {
      restoreRects();
    }
  });
});

describe("RoadmapBuilderPage · multi-lesson picker", () => {
  const lessons = [
    { id: "l1", title: "Lesson One", hasVideo: true, hasPdf: false, hasText: false, isEmpty: false },
    { id: "l2", title: "Lesson Two", hasVideo: false, hasPdf: true, hasText: false, isEmpty: false },
    { id: "l3", title: "Empty Lesson", hasVideo: false, hasPdf: false, hasText: false, isEmpty: true },
  ];

  it("the add-step picker offers only linkable (non-empty) lessons", async () => {
    vi.stubGlobal("fetch", fetchRouter({ steps: [], lessons }));
    render(<RoadmapBuilderPage />);
    // The bare "No steps yet — …" line became the shared EmptyState display
    // surface (Ripple V2.1): headline + description, so the sentinel is the
    // headline. Same assertion — the empty view rendered — new markup.
    await waitFor(() => expect(screen.getByText("No steps yet")).toBeInTheDocument());

    // Owner 2026-10-29 ("the ui need to match"): the step-kind and lesson
    // pickers are the app's Radix dropdown, driven open-then-click.
    const kindPicker = screen.getByRole("combobox", { name: "Step kind" });
    expect(selectedText(kindPicker)).toBe("To-do");
    await pickOption(kindPicker, "Watch lesson(s)");
    expect(selectedText(kindPicker)).toBe("Watch lesson(s)");
    const addSelect = screen.getByRole("combobox", { name: "Add a lesson" });
    const offered = openOptions(addSelect).map((o) => o.textContent);
    expect(offered).not.toContain("Empty Lesson");
    expect(offered).toEqual(["Lesson One", "Lesson Two"]);
    closeOptions();
  });

  it("adding then removing lessons updates the selected list, and Add Step sends full-replace lessonIds", async () => {
    const log: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", fetchRouter({ steps: [], lessons, log }));
    render(<RoadmapBuilderPage />);
    // The bare "No steps yet — …" line became the shared EmptyState display
    // surface (Ripple V2.1): headline + description, so the sentinel is the
    // headline. Same assertion — the empty view rendered — new markup.
    await waitFor(() => expect(screen.getByText("No steps yet")).toBeInTheDocument());

    await pickOption(screen.getByRole("combobox", { name: "Step kind" }), "Watch lesson(s)");
    fireEvent.change(screen.getByPlaceholderText("Step title (e.g. Watch: Intro)"), {
      target: { value: "Watch two lessons" },
    });

    await pickOption(screen.getByRole("combobox", { name: "Add a lesson" }), "Lesson One");
    await waitFor(() => expect(screen.getByText("Lesson One")).toBeInTheDocument());
    // Action picker: it snaps back to the placeholder after each pick.
    const addAnother = screen.getByRole("combobox", { name: "Add another lesson" });
    expect(selectedText(addAnother)).toBe("Add a lesson…");
    await pickOption(addAnother, "Lesson Two");
    await waitFor(() => expect(screen.getByText("Lesson Two")).toBeInTheDocument());

    // Remove Lesson One again — only Lesson Two should remain selected. (Once
    // removed, "Lesson One" reappears as an <option> in the "add" dropdown —
    // it's available again — so we assert on the remove button specifically,
    // not on the text, which would still match the dropdown option.)
    fireEvent.click(screen.getByLabelText('Remove "Lesson One"'));
    await waitFor(() =>
      expect(screen.queryByLabelText('Remove "Lesson One"')).not.toBeInTheDocument(),
    );
    expect(screen.getByLabelText('Remove "Lesson Two"')).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Add step/ }));

    await waitFor(() => {
      const createCall = log.find((c) => c.url === "/api/community/roadmap/steps" && c.method === "POST");
      expect(createCall).toBeTruthy();
    });
    const createCall = log.find((c) => c.url === "/api/community/roadmap/steps" && c.method === "POST")!;
    expect((createCall.body as { lessonIds: string[] }).lessonIds).toEqual(["l2"]);
  });
});

describe("RoadmapBuilderPage · destructive step delete is confirmed", () => {
  // Regression guard for a real defect shipped mid-review: the Edit and Delete
  // controls were enlarged to 44x44 using SYMMETRIC negative margins (`-m-4 p-4`)
  // on two HORIZONTALLY ADJACENT siblings, so their boxes overlapped by ~28px and
  // Delete — later in DOM order — won the hit test across the whole pencil glyph.
  // Tapping "Edit step" therefore deleted the step outright.
  //
  // The overlap itself is a LAYOUT bug and cannot be reproduced in jsdom (no
  // layout engine), so it is covered visually rather than here. What IS covered
  // here is the second half of the fix: the delete is no longer unconfirmed, so
  // even a mis-hit cannot destroy a step and its linked-lesson rows silently.
  const steps = [
    {
      id: "s1", kind: "TODO", title: "Post your intro", description: null,
      week: 1, sortOrder: 0, startDayOffset: null, dueDayOffset: 2,
      notifyTeamOnComplete: false, lessons: [], fields: [], moduleId: null,
    },
  ];

  it("cancelling the confirm does NOT issue a DELETE; accepting it does", async () => {
    const log: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", fetchRouter({ steps, lessons: [], log }));
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);

    render(<RoadmapBuilderPage />);
    await waitFor(() => expect(screen.getByText("Post your intro")).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText("Delete step"));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(log.filter((r) => r.method === "DELETE")).toHaveLength(0);

    confirmSpy.mockReturnValue(true);
    fireEvent.click(screen.getByLabelText("Delete step"));
    await waitFor(() =>
      expect(log.filter((r) => r.method === "DELETE").map((r) => r.url)).toEqual([
        "/api/community/roadmap/steps/s1",
      ]),
    );
    confirmSpy.mockRestore();
  });
});
