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
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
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

const CAMPAIGNS = [
  { id: "c-teamily", name: "Teamily", color: "#3366ff", brandId: null, brand: null, dailyVideos: 0, driveWatchFolder: null },
];

function at(days: number, hour: number): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).toISOString();
}

type StorePost = Record<string, unknown> & { id: string; sortOrder: number; description: string };
let store: StorePost[] = [];
const patches: Array<{ id: string; body: Record<string, unknown> }> = [];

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
function stubFetch() {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.includes("/api/posts/ensure-daily")) return { ok: true, json: async () => ({ created: 0 }) } as Response;
    if (url.includes("/api/campaigns")) return { ok: true, json: async () => CAMPAIGNS } as Response;
    if (url.includes("/api/posts/rebalance-sort-order")) {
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
  draftSeq = 0;
  draftGate = null;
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
    // Section spans 40..654, centre 347: between row 4 (centre 322) and row 5
    // (centre 372). The pointer sits on the section centre.
    await dragRow(0, 347);
    await waitFor(() => expect(patches.find((p) => p.id === "p-01")).toBeTruthy());
    const order = shownOrder();
    expect(order.indexOf("row-01")).toBeGreaterThanOrEqual(3);
    expect(order.indexOf("row-01")).toBeLessThanOrEqual(5);
    const landed = [...order];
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
