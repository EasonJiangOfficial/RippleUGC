// @vitest-environment jsdom
/**
 * Planner rows — reorder INSIDE their own section, and a new row is never
 * hidden by "Show less".
 *
 * Owner, 2026-10-23: "also allow me to rearange rows in their own sections",
 * and "also if I have show less activated and add a new video it should still
 * show the new video row" / "not hide it".
 *
 * Real PostPlannerTable, real dnd-kit pointer sensor, rect-mocked layout, and
 * a fetch stub that keeps a server-side store so a remount is a reload.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { ROW_LIMIT_PER_BRAND } from "@/lib/planner/collapse-state";

// The board renders every row through dnd-kit; under a loaded machine the
// default 1s waitFor is too tight. Same assertions, more time.
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 30_000 });

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: "user-1" } }, status: "authenticated" }),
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
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({ ReferenceVideoCell: () => null }));

if (typeof window.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    isPrimary: boolean;
    pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.isPrimary = init.isPrimary ?? true;
      this.pointerId = init.pointerId ?? 1;
    }
  }
  (window as unknown as { PointerEvent: unknown }).PointerEvent = PointerEventPolyfill;
}

type TestCampaign = { id: string; name: string; brandId: string | null; brand: { brandName: string } | null };
const campaign = (id: string, name: string, brandId: string | null = null): TestCampaign & Record<string, unknown> => ({
  id,
  name,
  color: "#3366ff",
  brandId,
  brand: brandId ? { brandName: name } : null,
  dailyVideos: 0,
  driveWatchFolder: null,
});
const TEAMILY = [campaign("c-teamily", "Teamily")];
let CAMPAIGNS: ReturnType<typeof campaign>[] = TEAMILY;

function at(days: number, hour: number): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).toISOString();
}

type StorePost = Record<string, unknown> & { id: string; sortOrder: number; description: string };
let store: StorePost[] = [];
const patches: Array<{ id: string; body: Record<string, unknown> }> = [];

/** One store row; `label` is the row's description, e.g. "row-11". */
function row(id: string, label: string, sortOrder: number, extra: Record<string, unknown> = {}): StorePost {
  return {
    id,
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: label,
    scheduledAt: at(1, 9),
    campaignId: "c-teamily",
    video: null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    sortOrder,
    filledFromDriveAt: null,
    ...extra,
  };
}

/** n Teamily rows, all Not started, all in the "Up next" window, row-01 on top. */
function seed(n: number, opts: { chronological?: boolean } = {}) {
  store = Array.from({ length: n }, (_, i) => ({
    id: `p-${String(i + 1).padStart(2, "0")}`,
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: `row-${String(i + 1).padStart(2, "0")}`,
    // Not chronological (owner's screenshot): the custom order is the truth.
    scheduledAt: opts.chronological ? at(1, 9 + i) : at(1, 9 + ((i * 7) % 12)),
    campaignId: "c-teamily",
    video: null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    sortOrder: (n - i) * 10_000,
    filledFromDriveAt: null,
  }));
}

let draftSeq = 0;
let draftGate: Promise<void> | null = null;
let patchGate: Promise<void> | null = null;
const rebalances: Array<{ phase: string; campaignId: string | null; ids: string[] }> = [];
function stubFetch() {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.includes("/api/posts/ensure-daily")) return { ok: true, json: async () => ({ created: 0 }) } as Response;
    if (url.includes("/api/campaigns")) return { ok: true, json: async () => CAMPAIGNS } as Response;
    if (url.includes("/api/posts/rebalance-sort-order")) {
      const ids = (body.sortOrders as Array<{ id: string }>).map((r) => r.id);
      rebalances.push({ phase: body.phase, campaignId: body.campaignId, ids });
      // The real endpoint 409s a batch that does not cover its whole section.
      const section = store
        .filter((p) => p.creativePhase === body.phase && (p.campaignId ?? null) === (body.campaignId ?? null))
        .map((p) => p.id);
      if (section.length !== ids.length || section.some((id) => !ids.includes(id))) {
        return { ok: false, status: 409, json: async () => ({}) } as Response;
      }
      for (const r of body.sortOrders as Array<{ id: string; sortOrder: number }>) {
        const p = store.find((s) => s.id === r.id);
        if (p) p.sortOrder = r.sortOrder;
      }
      return { ok: true, json: async () => ({}) } as Response;
    }
    if (url.includes("/api/posts/draft")) {
      if (draftGate) await draftGate;
      draftSeq += 1;
      const created: StorePost = {
        ...store[0],
        id: `new-${draftSeq}`,
        description: `fresh-${draftSeq}`,
        scheduledAt: body.scheduledAt,
        creativePhase: body.creativePhase,
        campaignId: body.campaignId ?? null,
        // Server default for a new row: below every existing one.
        sortOrder: 1,
      };
      store.push(created);
      return { ok: true, status: 201, json: async () => ({ ...created }), text: async () => JSON.stringify(created) } as Response;
    }
    const m = url.match(/\/api\/posts\/([^/?]+)$/);
    if (m && method === "PATCH") {
      patches.push({ id: m[1], body });
      if (patchGate) await patchGate;
      const p = store.find((s) => s.id === m[1]);
      if (p) Object.assign(p, body);
      return { ok: true, json: async () => ({ ...p }) } as Response;
    }
    if (url.includes("/api/posts")) {
      return { ok: true, json: async () => store.map((p) => ({ ...p })), headers: new Headers() } as Response;
    }
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  }) as unknown as typeof fetch;
}

let restoreLayout: (() => void) | null = null;
let dragFromIndex = 0;

/**
 * jsdom has no layout. Every planner row stacks at y = 100 + i*50 (44 tall,
 * full 1000 width) in DOM order; a phase section spans its rows plus 60px of
 * header/footer either side, full width — so its centre sits between two rows,
 * exactly as in the browser.
 */
function installLayout() {
  const original = Element.prototype.getBoundingClientRect;
  const rect = (top: number, height: number) =>
    ({ top, left: 0, width: 1000, height, bottom: top + height, right: 1000, x: 0, y: top, toJSON() {} }) as DOMRect;
  const rows = () => Array.from(document.querySelectorAll('[data-testid="planner-row"]'));
  const rowTop = (el: Element) => 100 + rows().indexOf(el) * 50;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const rowEl = this.matches('[data-testid="planner-row"]')
      ? this
      : this.firstElementChild?.matches('[data-testid="planner-row"]')
        ? this.firstElementChild
        : null;
    if (rowEl) return rect(rowTop(rowEl), 44);
    // The DragOverlay ghost (outside every section) starts where the grabbed
    // row is, as it does in the browser; dnd-kit collides with ITS rect.
    if (
      !this.closest("section") &&
      (this.classList.contains("overlay-shadow") || this.querySelector(":scope > .overlay-shadow"))
    ) {
      return rect(100 + dragFromIndex * 50, 44);
    }
    if (this.matches('section[aria-labelledby^="phase-"], [data-testid="planner-deal-group"]')) {
      const inside = Array.from(this.querySelectorAll('[data-testid="planner-row"]'));
      if (inside.length === 0) {
        // An empty phase section sits below the last row, 100 tall each.
        const empties = Array.from(document.querySelectorAll('section[aria-labelledby^="phase-"]')).filter(
          (s) => !s.querySelector('[data-testid="planner-row"]'),
        );
        return rect(100 + rows().length * 50 + 200 + empties.indexOf(this) * 100, 80);
      }
      const top = rowTop(inside[0]) - 60;
      const bottom = rowTop(inside[inside.length - 1]) + 44 + 60;
      return rect(top, bottom - top);
    }
    return original.call(this);
  };
  restoreLayout = () => {
    Element.prototype.getBoundingClientRect = original;
  };
}

const rowCenterY = (i: number) => 100 + i * 50 + 22;

async function dragRow(fromIndex: number, toY: number) {
  const row = screen.getAllByTestId("planner-row")[fromIndex];
  dragFromIndex = fromIndex;
  const y = rowCenterY(fromIndex);
  await act(async () => {
    fireEvent.pointerDown(row, { clientX: 500, clientY: y, button: 0, isPrimary: true });
  });
  await act(async () => {
    fireEvent.pointerMove(document, { clientX: 500, clientY: y + 10, isPrimary: true });
  });
  await act(async () => {
    fireEvent.pointerMove(document, { clientX: 500, clientY: toY, isPrimary: true });
  });
  await act(async () => {
    fireEvent.pointerUp(document, { clientX: 500, clientY: toY, isPrimary: true });
  });
  // dnd-kit swallows every document click for 50ms after a drag (its
  // click-suppression listener is removed on a setTimeout). Let it go, or the
  // next click (an Add video, or the next test's) silently does nothing.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
}

const shownOrder = () =>
  screen.getAllByTestId("planner-row").map((r) => (r.textContent ?? "").match(/(row|fresh)-\d+/)?.[0]);

async function renderBoard(rows: number) {
  const utils = render(<PostPlannerTable onRowClick={vi.fn()} />);
  await waitFor(() => expect(screen.getAllByTestId("planner-row").length).toBe(rows));
  return utils;
}

/** Unmount and mount again against the same server store. */
async function reload(utils: ReturnType<typeof render>, rows: number) {
  restoreLayout?.();
  restoreLayout = null;
  utils.unmount();
  return renderBoard(rows);
}

beforeEach(() => {
  vi.clearAllMocks();
  patches.length = 0;
  rebalances.length = 0;
  draftSeq = 0;
  draftGate = null;
  patchGate = null;
  CAMPAIGNS = TEAMILY;
  window.localStorage.clear();
  stubFetch();
});

afterEach(() => {
  restoreLayout?.();
  restoreLayout = null;
});

describe("phase grouping — drag a row inside its deal group", () => {
  beforeEach(() => {
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.setItem("planner:sortMode", "custom");
  });

  it("dragging DOWN one row lands it there, PATCHes the new sortOrder, and survives a reload", async () => {
    seed(4);
    const utils = await renderBoard(4);
    installLayout();
    await dragRow(0, rowCenterY(1));
    await waitFor(() => expect(shownOrder()).toEqual(["row-02", "row-01", "row-03", "row-04"]));
    const patch = patches.find((p) => p.id === "p-01");
    expect(patch).toBeTruthy();
    // Between row-02 (30000) and row-03 (20000).
    expect(patch!.body.sortOrder).toBeLessThan(30_000);
    expect(patch!.body.sortOrder).toBeGreaterThan(20_000);
    expect(patch!.body.creativePhase).toBeUndefined();
    await reload(utils, 4);
    expect(shownOrder()).toEqual(["row-02", "row-01", "row-03", "row-04"]);
  });

  it("dragging DOWN several rows lands it AFTER the row it was dropped on", async () => {
    seed(5);
    await renderBoard(5);
    installLayout();
    await dragRow(0, rowCenterY(3));
    await waitFor(() =>
      expect(shownOrder()).toEqual(["row-02", "row-03", "row-04", "row-01", "row-05"]),
    );
  });

  it("dragging UP still lands it BEFORE the row it was dropped on", async () => {
    seed(5);
    const utils = await renderBoard(5);
    installLayout();
    await dragRow(4, rowCenterY(1));
    await waitFor(() =>
      expect(shownOrder()).toEqual(["row-01", "row-05", "row-02", "row-03", "row-04"]),
    );
    await reload(utils, 5);
    expect(shownOrder()).toEqual(["row-01", "row-05", "row-02", "row-03", "row-04"]);
  });

  it("[owner's screen] a drop in the middle of a 10-row group is a row drop, not a no-op on the section", async () => {
    seed(10);
    const utils = await renderBoard(10);
    installLayout();
    // Section spans 40..654, centre 347, between row-05 (centre 322) and
    // row-06 (centre 372). The ghost centre sits at 340: nearer the SECTION
    // centre (7px) than any row, and of the rows nearest row-05 (18px). The
    // section yields to that row, and dnd-kit shows row-01 after it.
    await dragRow(0, 340);
    await waitFor(() => expect(patches.find((p) => p.id === "p-01")).toBeTruthy());
    const landed = ["row-02", "row-03", "row-04", "row-05", "row-01", "row-06", "row-07", "row-08", "row-09", "row-10"];
    await waitFor(() => expect(shownOrder()).toEqual(landed));
    await reload(utils, 10);
    expect(shownOrder()).toEqual(landed);
  });

  it("[owner's screen, default date sort] a drag switches to custom order and the drop persists", async () => {
    window.localStorage.removeItem("planner:sortMode");
    seed(10, { chronological: true });
    const utils = await renderBoard(10);
    installLayout();
    await dragRow(2, rowCenterY(3));
    await waitFor(() => expect(patches.find((p) => p.id === "p-03")).toBeTruthy());
    const expected = ["row-01", "row-02", "row-04", "row-03", "row-05", "row-06", "row-07", "row-08", "row-09", "row-10"];
    await waitFor(() => expect(shownOrder()).toEqual(expected));
    expect(window.localStorage.getItem("planner:sortMode")).toBe("custom");
    await reload(utils, 10);
    expect(shownOrder()).toEqual(expected);
  });
});

describe("flat view — drag a row inside its date section", () => {
  beforeEach(() => {
    window.localStorage.setItem("planner:groupMode", "none");
    window.localStorage.setItem("planner:sortMode", "custom");
  });

  it("dragging DOWN one row lands it there and survives a reload", async () => {
    seed(4);
    const utils = await renderBoard(4);
    installLayout();
    await dragRow(0, rowCenterY(1));
    await waitFor(() => expect(shownOrder()).toEqual(["row-02", "row-01", "row-03", "row-04"]));
    expect(patches.find((p) => p.id === "p-01")).toBeTruthy();
    await reload(utils, 4);
    expect(shownOrder()).toEqual(["row-02", "row-01", "row-03", "row-04"]);
  });

  it("dragging UP lands it before the row it was dropped on", async () => {
    seed(4);
    await renderBoard(4);
    installLayout();
    await dragRow(3, rowCenterY(0));
    await waitFor(() => expect(shownOrder()).toEqual(["row-04", "row-01", "row-02", "row-03"]));
  });
});

describe("Show less never hides a row just added", () => {
  beforeEach(() => {
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.setItem("planner:sortMode", "custom");
  });

  const group = () => document.querySelector('[data-deal-key="c-teamily"]') as HTMLElement;
  const addBar = () => within(group()).getByTestId("add-post-footer-NOT_STARTED-c-teamily");

  it("Add video in a Show-less group shows the new row at once and keeps Show less", async () => {
    const total = ROW_LIMIT_PER_BRAND + 2;
    seed(total);
    await renderBoard(ROW_LIMIT_PER_BRAND);
    expect(within(group()).getByRole("button", { name: `Show all (${total})` })).toBeTruthy();

    let release!: () => void;
    draftGate = new Promise((r) => (release = r));
    fireEvent.click(addBar());
    // Optimistic row: on screen before the server answers.
    await waitFor(() => expect(screen.getAllByTestId("planner-row")).toHaveLength(ROW_LIMIT_PER_BRAND + 1));
    await act(async () => release());
    await waitFor(() => expect(shownOrder()).toContain("fresh-1"));
    // Its real place: the bottom of the group (server sortOrder 1).
    expect(shownOrder()[shownOrder().length - 1]).toBe("fresh-1");
    expect(screen.getAllByTestId("planner-row")).toHaveLength(ROW_LIMIT_PER_BRAND + 1);
    // Still Show less: the toggle still offers Show all, now counting the new row.
    expect(within(group()).getByRole("button", { name: `Show all (${total + 1})` })).toBeTruthy();
    expect(within(group()).queryByRole("button", { name: "Show less" })).toBeNull();

    // A second add stays visible too.
    fireEvent.click(addBar());
    await waitFor(() => expect(shownOrder()).toContain("fresh-2"));
    expect(screen.getAllByTestId("planner-row")).toHaveLength(ROW_LIMIT_PER_BRAND + 2);
    expect(within(group()).getByRole("button", { name: `Show all (${total + 2})` })).toBeTruthy();
  });
});

/** Store rows from [label, campaignId, sortOrder] triples, ids = labels. */
function seedRows(rows: Array<[string, string, number, Record<string, unknown>?]>) {
  store = rows.map(([label, campaignId, sortOrder, extra]) =>
    row(label, label, sortOrder, { campaignId, ...(extra ?? {}) }),
  );
}
const indexOf = (label: string) => shownOrder().indexOf(label);

describe("the drop lands where dnd-kit showed it when other rows sit between", () => {
  it("[flat] drag DOWN past another deal's rows: lands right after the row it was dropped on", async () => {
    window.localStorage.setItem("planner:groupMode", "none");
    window.localStorage.setItem("planner:sortMode", "custom");
    CAMPAIGNS = [campaign("c-x", "Deal X"), campaign("c-y", "Deal Y")];
    // A1 B1 A2 B2 B3 A3 — deal X = row-1x, deal Y = row-2x.
    seedRows([
      ["row-11", "c-x", 60_000],
      ["row-21", "c-y", 50_000],
      ["row-12", "c-x", 40_000],
      ["row-22", "c-y", 30_000],
      ["row-23", "c-y", 20_000],
      ["row-13", "c-x", 10_000],
    ]);
    const utils = await renderBoard(6);
    installLayout();
    await dragRow(0, rowCenterY(2));
    const shown = ["row-21", "row-12", "row-11", "row-22", "row-23", "row-13"];
    await waitFor(() => expect(shownOrder()).toEqual(shown));
    await reload(utils, 6);
    expect(shownOrder()).toEqual(shown);
  });

  it("[flat] drag UP past another deal's rows: lands right before the row it was dropped on", async () => {
    window.localStorage.setItem("planner:groupMode", "none");
    window.localStorage.setItem("planner:sortMode", "custom");
    CAMPAIGNS = [campaign("c-x", "Deal X"), campaign("c-y", "Deal Y")];
    seedRows([
      ["row-11", "c-x", 90_000],
      ["row-21", "c-y", 70_000],
      ["row-22", "c-y", 60_000],
      ["row-12", "c-x", 40_000],
      ["row-13", "c-x", 10_000],
    ]);
    await renderBoard(5);
    installLayout();
    await dragRow(4, rowCenterY(3));
    await waitFor(() =>
      expect(shownOrder()).toEqual(["row-11", "row-21", "row-22", "row-13", "row-12"]),
    );
  });

  it("[grouped] two deals of one brand share a group: the drop lands where shown", async () => {
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.setItem("planner:sortMode", "custom");
    CAMPAIGNS = [campaign("c-x", "Teamily", "b-teamily"), campaign("c-y", "Teamily", "b-teamily")];
    // X1 Y1 X2 Y2 X3 in one "Teamily" group.
    seedRows([
      ["row-11", "c-x", 50_000],
      ["row-21", "c-y", 40_000],
      ["row-12", "c-x", 30_000],
      ["row-22", "c-y", 25_000],
      ["row-13", "c-x", 10_000],
    ]);
    const utils = await renderBoard(5);
    installLayout();
    await dragRow(0, rowCenterY(2));
    const shown = ["row-21", "row-12", "row-11", "row-22", "row-13"];
    await waitFor(() => expect(shownOrder()).toEqual(shown));
    await reload(utils, 5);
    expect(shownOrder()).toEqual(shown);
  });

  it("[grouped, date sort] grabbing a row in a two-deal brand group does not reorder it, and the drop lands where shown", async () => {
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.removeItem("planner:sortMode");
    CAMPAIGNS = [campaign("c-x", "Teamily", "b-teamily"), campaign("c-y", "Teamily", "b-teamily")];
    // Date order X1 Y1 X2 Y2 X3; the stored custom ranks say something else.
    // A per-campaign seed stamps X1..X3 and Y1..Y2 with the same ranks, so the
    // group re-sorted on the ties the moment a row was grabbed.
    seedRows([
      ["row-11", "c-x", 3, { scheduledAt: at(1, 9) }],
      ["row-21", "c-y", 50_000, { scheduledAt: at(1, 10) }],
      ["row-12", "c-x", 2, { scheduledAt: at(1, 11) }],
      ["row-22", "c-y", 40_000, { scheduledAt: at(1, 12) }],
      ["row-13", "c-x", 1, { scheduledAt: at(1, 13) }],
    ]);
    const utils = await renderBoard(5);
    const displayed = ["row-11", "row-21", "row-12", "row-22", "row-13"];
    expect(shownOrder()).toEqual(displayed);
    installLayout();
    // Rows inside the board only (not the DragOverlay ghost).
    const boardOrder = () =>
      screen
        .getAllByTestId("planner-row")
        .filter((r) => r.closest("section"))
        .map((r) => (r.textContent ?? "").match(/row-\d+/)?.[0]);
    // Grab X1 and drop it on X2, past Y1 (same deal: a cross-deal drop is refused).
    const grabbed = screen.getAllByTestId("planner-row")[0];
    dragFromIndex = 0;
    const y = rowCenterY(0);
    await act(async () => {
      fireEvent.pointerDown(grabbed, { clientX: 500, clientY: y, button: 0, isPrimary: true });
    });
    await act(async () => {
      fireEvent.pointerMove(document, { clientX: 500, clientY: y + 10, isPrimary: true });
    });
    // The drag has started (seeded custom order): nothing moved under the cursor.
    await waitFor(() => expect(window.localStorage.getItem("planner:sortMode")).toBe("custom"));
    expect(boardOrder()).toEqual(displayed);
    await act(async () => {
      fireEvent.pointerMove(document, { clientX: 500, clientY: rowCenterY(2), isPrimary: true });
    });
    await act(async () => {
      fireEvent.pointerUp(document, { clientX: 500, clientY: rowCenterY(2), isPrimary: true });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    const shown = ["row-21", "row-12", "row-11", "row-22", "row-13"];
    await waitFor(() => expect(shownOrder()).toEqual(shown));
    expect(toast.info).not.toHaveBeenCalled();
    await reload(utils, 5);
    expect(shownOrder()).toEqual(shown);
  });

  it("[grouped] a tight-gap rebalance covers the whole deal group and keeps the drop", async () => {
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.setItem("planner:sortMode", "custom");
    CAMPAIGNS = [campaign("c-x", "Teamily", "b-teamily"), campaign("c-y", "Teamily", "b-teamily")];
    // Ranks 1 apart: any drop needs a rebalance.
    seedRows([
      ["row-11", "c-x", 5],
      ["row-21", "c-y", 4],
      ["row-12", "c-x", 3],
      ["row-22", "c-y", 2],
      ["row-13", "c-x", 1],
    ]);
    const utils = await renderBoard(5);
    installLayout();
    await dragRow(0, rowCenterY(2));
    const shown = ["row-21", "row-12", "row-11", "row-22", "row-13"];
    await waitFor(() => expect(rebalances.length).toBeGreaterThan(0));
    await waitFor(() => expect(shownOrder()).toEqual(shown));
    expect(toast.info).not.toHaveBeenCalledWith("Synced with latest order");
    await reload(utils, 5);
    expect(shownOrder()).toEqual(shown);
  });

  it("[grouped] a row added while the drop's PATCH is in flight is in the rebalance batch (no 409)", async () => {
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.setItem("planner:sortMode", "custom");
    seedRows([
      ["row-01", "c-teamily", 3],
      ["row-02", "c-teamily", 2],
      ["row-03", "c-teamily", 1],
    ]);
    await renderBoard(3);
    // A video is being added to the same group (its POST hangs)…
    let releaseDraft!: () => void;
    draftGate = new Promise((r) => (releaseDraft = r));
    fireEvent.click(
      within(document.querySelector('[data-deal-key="c-teamily"]') as HTMLElement).getByTestId(
        "add-post-footer-NOT_STARTED-c-teamily",
      ),
    );
    await waitFor(() => expect(screen.getAllByTestId("planner-row")).toHaveLength(4));
    installLayout();
    let release!: () => void;
    patchGate = new Promise((r) => (release = r));
    await dragRow(0, rowCenterY(1));
    await waitFor(() => expect(patches.find((p) => p.id === "row-01")).toBeTruthy());
    // …and lands while the drop's PATCH hangs.
    await act(async () => releaseDraft());
    await waitFor(() => expect(shownOrder()).toContain("fresh-1"));
    await act(async () => release());
    await waitFor(() => expect(rebalances.length).toBeGreaterThan(0));
    expect(rebalances[rebalances.length - 1].ids).toContain("new-1");
    expect(toast.info).not.toHaveBeenCalledWith("Synced with latest order");
    const order = shownOrder();
    expect(order.indexOf("row-02")).toBeLessThan(order.indexOf("row-01"));
    expect(order.indexOf("row-01")).toBeLessThan(order.indexOf("row-03"));
  });

  it("[flat] a drop onto a row in ANOTHER date section is refused, not moved to a random slot", async () => {
    window.localStorage.setItem("planner:groupMode", "none");
    window.localStorage.setItem("planner:sortMode", "custom");
    seedRows([
      ["row-01", "c-teamily", 90_000, { scheduledAt: at(1, 9) }],
      ["row-03", "c-teamily", 30_000, { scheduledAt: at(1, 10) }],
      ["row-02", "c-teamily", 50_000, { scheduledAt: at(4, 10) }],
    ]);
    await renderBoard(3);
    installLayout();
    expect(shownOrder()).toEqual(["row-01", "row-03", "row-02"]);
    await dragRow(0, rowCenterY(2));
    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith("Change the date to move it to another section."),
    );
    expect(patches).toHaveLength(0);
    expect(shownOrder()).toEqual(["row-01", "row-03", "row-02"]);
  });
});

describe("cross-section rules and keyboard sorting", () => {
  it("[grouped] a drop over another phase's expanded section re-phases the row next to the row it lands on", async () => {
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.setItem("planner:sortMode", "custom");
    seedRows([
      ["row-01", "c-teamily", 30_000],
      ["row-02", "c-teamily", 20_000],
      ["row-03", "c-teamily", 10_000],
      ["row-11", "c-teamily", 40_000, { creativePhase: "FILMING" }],
      ["row-12", "c-teamily", 30_000, { creativePhase: "FILMING" }],
      ["row-13", "c-teamily", 20_000, { creativePhase: "FILMING" }],
      ["row-14", "c-teamily", 10_000, { creativePhase: "FILMING" }],
    ]);
    await renderBoard(7);
    installLayout();
    expect(indexOf("row-11")).toBe(3);
    // Filming spans 190..504, centre 347. The ghost centre at 340 is nearest
    // that section, which yields to its nearest row: row-12 (centre 322).
    await dragRow(0, 340);
    await waitFor(() => expect(patches.find((p) => p.id === "row-01")).toBeTruthy());
    expect(patches.find((p) => p.id === "row-01")!.body.creativePhase).toBe("FILMING");
    await waitFor(() =>
      expect(shownOrder()).toEqual(["row-02", "row-03", "row-11", "row-01", "row-12", "row-13", "row-14"]),
    );
  });

  it("[grouped] a drop onto another deal's row is refused with a toast", async () => {
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.setItem("planner:sortMode", "custom");
    CAMPAIGNS = [campaign("c-x", "Deal X"), campaign("c-y", "Deal Y")];
    seedRows([
      ["row-11", "c-x", 20_000],
      ["row-12", "c-x", 10_000],
      ["row-21", "c-y", 20_000],
      ["row-22", "c-y", 10_000],
    ]);
    await renderBoard(4);
    installLayout();
    const before = shownOrder();
    const from = indexOf("row-11");
    await dragRow(from, rowCenterY(indexOf("row-22")));
    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith("Drag-and-drop can't move posts between UGC deals."),
    );
    expect(patches).toHaveLength(0);
    expect(shownOrder()).toEqual(before);
  });

  it("[flat] a drop onto a row of another phase is refused with a toast", async () => {
    window.localStorage.setItem("planner:groupMode", "none");
    window.localStorage.setItem("planner:sortMode", "custom");
    seedRows([
      ["row-01", "c-teamily", 30_000],
      ["row-02", "c-teamily", 20_000, { creativePhase: "FILMING" }],
      ["row-03", "c-teamily", 10_000],
    ]);
    await renderBoard(3);
    installLayout();
    await dragRow(0, rowCenterY(1));
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("Open the video to change its phase."));
    expect(patches).toHaveLength(0);
  });

  it("keyboard: Space, ArrowDown, Space moves a row down one and PATCHes it", async () => {
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.setItem("planner:sortMode", "custom");
    seed(4);
    await renderBoard(4);
    installLayout();
    dragFromIndex = 0;
    const first = screen.getAllByTestId("planner-row")[0];
    first.focus();
    // dnd-kit's KeyboardSensor binds its keydown listener on a setTimeout.
    const tick = () => new Promise((r) => setTimeout(r, 0));
    await act(async () => {
      fireEvent.keyDown(first, { code: "Space", key: " " });
      await tick();
    });
    await act(async () => {
      fireEvent.keyDown(document, { code: "ArrowDown", key: "ArrowDown" });
      await tick();
    });
    await act(async () => {
      fireEvent.keyDown(document, { code: "Space", key: " " });
      await tick();
    });
    await waitFor(() => expect(shownOrder()).toEqual(["row-02", "row-01", "row-03", "row-04"]));
    expect(patches.find((p) => p.id === "p-01")).toBeTruthy();
  });
});

describe("Show less: drops among a kept row, and polls", () => {
  beforeEach(() => {
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.setItem("planner:sortMode", "custom");
  });
  const group = () => document.querySelector('[data-deal-key="c-teamily"]') as HTMLElement;
  const addBar = () => within(group()).getByTestId("add-post-footer-NOT_STARTED-c-teamily");
  const total = ROW_LIMIT_PER_BRAND + 3;

  /** 13 rows in Show less, then Add video: row-01..row-10 + fresh-1 shown. */
  async function boardWithAdded() {
    seed(total);
    await renderBoard(ROW_LIMIT_PER_BRAND);
    fireEvent.click(addBar());
    await waitFor(() => expect(shownOrder()).toContain("fresh-1"));
    await waitFor(() => expect(patches.length + rebalances.length).toBe(0));
    installLayout();
    expect(shownOrder()).toEqual([...Array.from({ length: 10 }, (_, i) => `row-${String(i + 1).padStart(2, "0")}`), "fresh-1"]);
  }

  it("dragging a shown row DOWN onto the added row keeps it shown, right after it", async () => {
    await boardWithAdded();
    const preview = shownOrder().filter((l) => l !== "row-02");
    preview.push("row-02");
    await dragRow(1, rowCenterY(10));
    await waitFor(() => expect(patches.find((p) => p.id === "p-02")).toBeTruthy());
    await waitFor(() => expect(shownOrder()).toContain("row-02"));
    // Every row that was shown is still shown, in the order dnd-kit previewed.
    expect(shownOrder().filter((l) => preview.includes(l!))).toEqual(preview);
    expect(within(group()).queryByRole("button", { name: "Show less" })).toBeNull();
  });

  it("dragging the added row UP onto the 10th row keeps that row shown", async () => {
    await boardWithAdded();
    await dragRow(10, rowCenterY(9));
    await waitFor(() => expect(patches.find((p) => p.id === "new-1")).toBeTruthy());
    const preview = [...Array.from({ length: 9 }, (_, i) => `row-${String(i + 1).padStart(2, "0")}`), "fresh-1", "row-10"];
    await waitFor(() => expect(shownOrder()).toEqual(preview));
  });

  it("the added row survives a poll, and the group stays in Show less", async () => {
    await boardWithAdded();
    const fetches = () => (global.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
    const before = fetches();
    await act(async () => {
      window.dispatchEvent(new Event("ripple:planner-refresh"));
    });
    await waitFor(() => expect(fetches()).toBeGreaterThan(before));
    await act(async () => {});
    expect(shownOrder()[shownOrder().length - 1]).toBe("fresh-1");
    expect(screen.getAllByTestId("planner-row")).toHaveLength(ROW_LIMIT_PER_BRAND + 1);
    expect(within(group()).getByRole("button", { name: `Show all (${total + 1})` })).toBeTruthy();
  });

  it("a row whose POST is in flight has no drag affordance and is not a drop target", async () => {
    seed(total);
    await renderBoard(ROW_LIMIT_PER_BRAND);
    let release!: () => void;
    draftGate = new Promise((r) => (release = r));
    fireEvent.click(addBar());
    await waitFor(() => expect(screen.getAllByTestId("planner-row")).toHaveLength(ROW_LIMIT_PER_BRAND + 1));
    const temp = screen.getAllByTestId("planner-row")[ROW_LIMIT_PER_BRAND];
    expect(shownOrder()[ROW_LIMIT_PER_BRAND]).toBeUndefined();
    // No grab cursor, no sortable ARIA, no grip.
    expect(temp.className).not.toContain("cursor-grab");
    expect(temp.getAttribute("aria-roledescription")).toBeNull();
    expect(temp.querySelector(".lucide-grip-vertical")).toBeNull();
    // A real row keeps all of it.
    const real = screen.getAllByTestId("planner-row")[0];
    expect(real.className).toContain("cursor-grab");
    expect(real.getAttribute("aria-roledescription")).toBe("sortable");
    // Dragging row-10 onto it: no write, nothing moves.
    const before = shownOrder();
    installLayout();
    await dragRow(ROW_LIMIT_PER_BRAND - 1, rowCenterY(ROW_LIMIT_PER_BRAND));
    await act(async () => {});
    expect(patches).toHaveLength(0);
    expect(rebalances).toHaveLength(0);
    expect(shownOrder()).toEqual(before);
    await act(async () => release());
    await waitFor(() => expect(shownOrder()).toContain("fresh-1"));
  });

  it("the added row stays shown through a poll while its POST is still in flight, and cannot be dragged yet", async () => {
    seed(total);
    await renderBoard(ROW_LIMIT_PER_BRAND);
    let release!: () => void;
    draftGate = new Promise((r) => (release = r));
    fireEvent.click(addBar());
    await waitFor(() => expect(screen.getAllByTestId("planner-row")).toHaveLength(ROW_LIMIT_PER_BRAND + 1));
    await act(async () => {
      window.dispatchEvent(new Event("ripple:planner-refresh"));
    });
    await act(async () => {});
    expect(screen.getAllByTestId("planner-row")).toHaveLength(ROW_LIMIT_PER_BRAND + 1);
    installLayout();
    await dragRow(10, rowCenterY(9));
    await act(async () => {});
    expect(patches.filter((p) => p.id.startsWith("temp:"))).toHaveLength(0);
    await act(async () => release());
    await waitFor(() => expect(shownOrder()).toContain("fresh-1"));
    expect(within(group()).getByRole("button", { name: `Show all (${total + 1})` })).toBeTruthy();
  });
});

describe("an in-flight Add video row never reaches a rebalance batch", () => {
  const cases: Array<{ name: string; groupMode: string; sortMode: string | null; ranks?: boolean; addBar: () => HTMLElement }> = [
    {
      name: "[grouped, date sort] the drag-start seed",
      groupMode: "phase",
      sortMode: null,
      addBar: () =>
        within(document.querySelector('[data-deal-key="c-teamily"]') as HTMLElement).getByTestId(
          "add-post-footer-NOT_STARTED-c-teamily",
        ),
    },
    {
      name: "[flat, date sort] the drag-start seed",
      groupMode: "none",
      sortMode: null,
      addBar: () => screen.getByTestId("add-post-footer-upNext"),
    },
    {
      name: "[grouped, custom] the tight-gap drop rebalance",
      groupMode: "phase",
      sortMode: "custom",
      ranks: true,
      addBar: () =>
        within(document.querySelector('[data-deal-key="c-teamily"]') as HTMLElement).getByTestId(
          "add-post-footer-NOT_STARTED-c-teamily",
        ),
    },
  ];
  for (const c of cases) {
    it(`${c.name} sends no temp: id`, async () => {
      window.localStorage.setItem("planner:groupMode", c.groupMode);
      if (c.sortMode) window.localStorage.setItem("planner:sortMode", c.sortMode);
      else window.localStorage.removeItem("planner:sortMode");
      if (c.ranks) {
        seedRows([
          ["row-01", "c-teamily", 4],
          ["row-02", "c-teamily", 3],
          ["row-03", "c-teamily", 2],
          ["row-04", "c-teamily", 1],
        ]);
      } else {
        seed(4, { chronological: true });
      }
      await renderBoard(4);
      let release!: () => void;
      draftGate = new Promise((r) => (release = r));
      fireEvent.click(c.addBar());
      await waitFor(() => expect(screen.getAllByTestId("planner-row")).toHaveLength(5));
      installLayout();
      const real = screen.getAllByTestId("planner-row").findIndex((r) => /row-\d+/.test(r.textContent ?? ""));
      await dragRow(real, rowCenterY(real + 1));
      await waitFor(() => expect(rebalances.length).toBeGreaterThan(0));
      for (const b of rebalances) expect(b.ids.filter((id) => id.startsWith("temp:"))).toEqual([]);
      expect(toast.info).not.toHaveBeenCalledWith("Synced with latest order");
      await act(async () => release());
      await waitFor(() => expect(shownOrder()).toContain("fresh-1"));
    });
  }
});
