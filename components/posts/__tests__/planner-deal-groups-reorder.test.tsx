// @vitest-environment jsdom
/**
 * Planner UGC deal groups — reorder + collapse, persisted per viewer.
 *
 * Owner, 2026-10-17: "for the planner page I need to be able to move around
 * the different ugc deals and reorder them and collapse and extend it and
 * localstorage should store which things are collapsed vs expanded".
 *
 * Proves, on the REAL PostPlannerTable (phase grouping):
 *   - a deal reorder applies inside EVERY phase section and persists;
 *   - the keyboard path (grip + arrow keys) works;
 *   - a pointer drag of a deal header reorders and sends NO request;
 *   - a pointer drag of a ROW still moves the post to another phase (PATCH);
 *   - collapse state (deal, phase, flat date section) survives a remount;
 *   - storage keys are per signed-in user.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";

const sessionState: { current: { data: unknown; status: string } } = {
  current: { data: { user: { id: "user-1" } }, status: "authenticated" },
};
vi.mock("next-auth/react", () => ({
  useSession: () => sessionState.current,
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

// jsdom 25 ships no PointerEvent; dnd-kit's PointerSensor needs isPrimary/button.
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

const camp = (id: string, name: string, color: string) => ({
  id,
  name,
  color,
  brandId: null,
  brand: null,
  dailyVideos: 0,
  driveWatchFolder: null,
});
const CAMPAIGNS = [
  camp("c-alpha", "Alpha", "#3366ff"),
  camp("c-bravo", "Bravo", "#33aa66"),
  camp("c-charlie", "Charlie", "#dd5533"),
];

let seq = 0;
const post = (campaignId: string, creativePhase: string) => ({
  id: `p-${++seq}`,
  status: "SCHEDULED",
  creativePhase,
  description: `${campaignId} ${creativePhase} ${seq}`,
  scheduledAt: "2026-11-20T15:00:00.000Z",
  campaignId,
  video: null,
  targets: [],
  referenceVideoType: null,
  referenceVideoId: null,
  referenceVideoSnapshot: null,
  sortOrder: 1000 - seq,
  filledFromDriveAt: null,
});
const POSTS = [
  post("c-alpha", "NOT_STARTED"),
  post("c-bravo", "NOT_STARTED"),
  post("c-charlie", "NOT_STARTED"),
  post("c-alpha", "FILMING"),
  post("c-charlie", "FILMING"),
];

const fetchMock = vi.fn();
const ORDER_KEY = "planner-deal-order-v1:u:user-1";
const DEVIATIONS_KEY = "planner-table-deviations-v2:u:user-1";

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.localStorage.setItem("planner:groupMode", "phase");
  window.localStorage.setItem("planner:sortMode", "custom");
  sessionState.current = { data: { user: { id: "user-1" } }, status: "authenticated" };
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!init?.method || init.method === "GET") {
      if (url.includes("/api/campaigns")) return { ok: true, json: async () => CAMPAIGNS } as Response;
      if (url.includes("/api/posts")) return { ok: true, json: async () => POSTS } as Response;
    }
    return { ok: true, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  restoreLayout?.();
  restoreLayout = null;
});

/** Requests other than the board's own loads (GET campaigns/posts, ensure-daily). */
function writes() {
  return fetchMock.mock.calls.filter(([input, init]) => {
    const url = String(input);
    if (url.includes("/api/posts/ensure-daily")) return false;
    return Boolean(init?.method && init.method !== "GET");
  });
}

const section = (phase: string) => document.getElementById(`phase-content-${phase}`)!;
const order = (phase: string) =>
  Array.from(section(phase).querySelectorAll('[data-testid="planner-deal-group"]')).map(
    (el) => el.getAttribute("data-deal-key"),
  );
const group = (phase: string, key: string) =>
  section(phase).querySelector(`[data-deal-key="${key}"]`) as HTMLElement;

async function renderTable(visibleRows = 5) {
  const utils = render(<PostPlannerTable onRowClick={vi.fn()} />);
  await waitFor(() => expect(screen.getAllByTestId("planner-row").length).toBe(visibleRows));
  return utils;
}

describe("deal group order", () => {
  it("defaults to today's order (by label) in every section", async () => {
    await renderTable();
    expect(order("NOT_STARTED")).toEqual(["c-alpha", "c-bravo", "c-charlie"]);
    expect(order("FILMING")).toEqual(["c-alpha", "c-charlie"]);
  });

  it("keyboard: ArrowUp on a grip moves the deal, in EVERY section, persisted, no request", async () => {
    await renderTable();
    const before = fetchMock.mock.calls.length;
    const grip = within(group("FILMING", "c-charlie")).getByTestId("deal-group-grip");
    fireEvent.keyDown(grip, { key: "ArrowUp" });
    expect(order("FILMING")).toEqual(["c-charlie", "c-alpha"]);
    // Same relative position under the other heading.
    expect(order("NOT_STARTED")).toEqual(["c-charlie", "c-alpha", "c-bravo"]);
    expect(JSON.parse(window.localStorage.getItem(ORDER_KEY)!)).toEqual([
      "c-charlie",
      "c-alpha",
      "c-bravo",
    ]);
    expect(fetchMock.mock.calls.length).toBe(before);
    // ArrowDown moves it back.
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    expect(order("FILMING")).toEqual(["c-alpha", "c-charlie"]);
  });

  it("the saved order survives a remount; a deal not in it renders after", async () => {
    window.localStorage.setItem(ORDER_KEY, JSON.stringify(["c-charlie", "c-gone"]));
    await renderTable();
    expect(order("NOT_STARTED")).toEqual(["c-charlie", "c-alpha", "c-bravo"]);
  });

  it("corrupt or blocked storage still renders the default board", async () => {
    window.localStorage.setItem(ORDER_KEY, "{oops");
    window.localStorage.setItem(DEVIATIONS_KEY, "[[[");
    const spy = vi.spyOn(Storage.prototype, "getItem");
    await renderTable();
    expect(order("NOT_STARTED")).toEqual(["c-alpha", "c-bravo", "c-charlie"]);
    spy.mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    // Toggling with storage blocked still works on screen.
    const toggle = within(group("NOT_STARTED", "c-bravo")).getByRole("button", { expanded: true });
    fireEvent.click(toggle);
    expect(within(group("NOT_STARTED", "c-bravo")).queryAllByTestId("planner-row")).toHaveLength(0);
    vi.restoreAllMocks();
  });

  it("keys are per signed-in user: another account does not see user-1's layout", async () => {
    window.localStorage.setItem(ORDER_KEY, JSON.stringify(["c-bravo"]));
    sessionState.current = { data: { user: { id: "user-2" } }, status: "authenticated" };
    await renderTable();
    expect(order("NOT_STARTED")).toEqual(["c-alpha", "c-bravo", "c-charlie"]);
    const grip = within(group("NOT_STARTED", "c-alpha")).getByTestId("deal-group-grip");
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    expect(window.localStorage.getItem("planner-deal-order-v1:u:user-2")).not.toBeNull();
    expect(JSON.parse(window.localStorage.getItem(ORDER_KEY)!)).toEqual(["c-bravo"]);
  });
});

describe("untouched deals keep their place", () => {
  it("the first move does not reorder deals that appear first in an earlier phase", async () => {
    // NOT_STARTED holds only Delta; FILMING holds Alpha, Bravo, Charlie, Delta.
    // First-appearance order is delta, alpha, bravo, charlie — not the label
    // order the board renders. Moving Charlie up must not lift Delta to the top.
    const campaigns = [...CAMPAIGNS, camp("c-delta", "Delta", "#aa33dd")];
    const posts = [
      post("c-delta", "NOT_STARTED"),
      post("c-alpha", "FILMING"),
      post("c-bravo", "FILMING"),
      post("c-charlie", "FILMING"),
      post("c-delta", "FILMING"),
    ];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!init?.method || init.method === "GET") {
        if (url.includes("/api/campaigns")) return { ok: true, json: async () => campaigns } as Response;
        if (url.includes("/api/posts")) return { ok: true, json: async () => posts } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });
    await renderTable(5);
    expect(order("FILMING")).toEqual(["c-alpha", "c-bravo", "c-charlie", "c-delta"]);
    const grip = within(group("FILMING", "c-charlie")).getByTestId("deal-group-grip");
    fireEvent.keyDown(grip, { key: "ArrowUp" });
    expect(order("FILMING")).toEqual(["c-alpha", "c-charlie", "c-bravo", "c-delta"]);
    expect(order("NOT_STARTED")).toEqual(["c-delta"]);
  });
});

describe("session resolving after the posts load", () => {
  it("holds the loader until the saved layout is read: no default-then-saved jump", async () => {
    window.localStorage.setItem(ORDER_KEY, JSON.stringify(["c-charlie"]));
    sessionState.current = { data: null, status: "loading" };
    const onRowClick = vi.fn();
    const utils = render(<PostPlannerTable onRowClick={onRowClick} />);
    // Posts have loaded (the fetch resolved) but the viewer is not known yet.
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/posts"))).toBe(true),
    );
    await act(async () => {});
    expect(screen.queryAllByTestId("planner-deal-group")).toHaveLength(0);
    expect(screen.getByTestId("planner-loading")).toBeTruthy();
    sessionState.current = { data: { user: { id: "user-1" } }, status: "authenticated" };
    utils.rerender(<PostPlannerTable onRowClick={onRowClick} />);
    await waitFor(() => expect(screen.getAllByTestId("planner-row").length).toBe(5));
    // The FIRST board painted is already the saved layout.
    expect(order("NOT_STARTED")).toEqual(["c-charlie", "c-alpha", "c-bravo"]);
  });
});

describe("collapse persistence", () => {
  it("a collapsed deal group (per section) and a collapsed phase survive a remount", async () => {
    const first = await renderTable();
    fireEvent.click(within(group("NOT_STARTED", "c-alpha")).getByRole("button", { expanded: true }));
    expect(within(group("NOT_STARTED", "c-alpha")).queryAllByTestId("planner-row")).toHaveLength(0);
    // Per (section, deal): Alpha under Filming is untouched.
    expect(within(group("FILMING", "c-alpha")).getAllByTestId("planner-row")).toHaveLength(1);
    fireEvent.click(document.getElementById("phase-FILMING")!);
    expect(document.getElementById("phase-content-FILMING")).toBeNull();
    first.unmount();

    render(<PostPlannerTable onRowClick={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId("planner-row").length).toBe(2));
    expect(within(group("NOT_STARTED", "c-alpha")).queryAllByTestId("planner-row")).toHaveLength(0);
    expect(document.getElementById("phase-content-FILMING")).toBeNull();
    expect(new Set(JSON.parse(window.localStorage.getItem(DEVIATIONS_KEY)!))).toEqual(
      new Set(["brand:NOT_STARTED:c-alpha", "phase:FILMING"]),
    );
  });

  it("migrates the legacy browser-wide collapse set instead of resetting it", async () => {
    window.localStorage.setItem(
      "planner-table-deviations-v2",
      JSON.stringify(["brand:NOT_STARTED:c-bravo"]),
    );
    await renderTable(4);
    expect(within(group("NOT_STARTED", "c-bravo")).queryAllByTestId("planner-row")).toHaveLength(0);
  });

  it("a flat-view date section's collapse survives a remount", async () => {
    window.localStorage.setItem("planner:groupMode", "none");
    const first = render(<PostPlannerTable onRowClick={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId("planner-row").length).toBe(5));
    const heading = document.querySelector('button[id^="date-section-"]') as HTMLButtonElement;
    const id = heading.id;
    fireEvent.click(heading);
    expect(screen.queryAllByTestId("planner-row")).toHaveLength(0);
    first.unmount();
    render(<PostPlannerTable onRowClick={vi.fn()} />);
    await waitFor(() => expect(document.getElementById(id)).not.toBeNull());
    // Wait for the data, then for the persisted collapse to apply.
    await act(async () => {});
    expect(document.getElementById(id)!.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByTestId("planner-row")).toHaveLength(0);
  });
});

// ─── Pointer drags (rect-mocked layout) ─────────────────────────────────────

let restoreLayout: (() => void) | null = null;

/**
 * jsdom has no layout. Phase section p sits at y = p*1000 (1000 tall, 1000
 * wide); its deal groups stack at y + 100 + g*300 (280 tall, 600 wide), each
 * header 20 tall at the group's top; rows 50 apart inside their group, 100
 * wide. Everything is computed from the CURRENT DOM on every call.
 */
function installLayout() {
  const original = Element.prototype.getBoundingClientRect;
  const rect = (top: number, height: number, width: number) =>
    ({ top, left: 0, width, height, bottom: top + height, right: width, x: 0, y: top, toJSON() {} }) as DOMRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const phases = Array.from(document.querySelectorAll('section[aria-labelledby^="phase-"]'));
    if (phases.includes(this)) return rect(phases.indexOf(this) * 1000, 1000, 1000);
    const sec = this.closest('section[aria-labelledby^="phase-"]');
    const p = sec ? phases.indexOf(sec) : -1;
    const grp = this.closest('[data-testid="planner-deal-group"]');
    if (sec && grp) {
      const g = Array.from(sec.querySelectorAll('[data-testid="planner-deal-group"]')).indexOf(grp);
      const top = p * 1000 + 100 + g * 300;
      if (this === grp) return rect(top, 280, 600);
      if (this === grp.children[0] || this === grp.querySelector(":scope > div.group")) {
        return rect(top, 20, 200);
      }
      const rowEl = this.matches('[data-testid="planner-row"]')
        ? this
        : this.firstElementChild?.matches('[data-testid="planner-row"]')
          ? this.firstElementChild
          : null;
      if (rowEl) {
        const i = Array.from(grp.querySelectorAll('[data-testid="planner-row"]')).indexOf(rowEl);
        return rect(top + 40 + i * 50, 44, 100);
      }
    }
    return original.call(this);
  };
  restoreLayout = () => {
    Element.prototype.getBoundingClientRect = original;
  };
}

async function pointerDrag(from: Element, start: { x: number; y: number }, to: { x: number; y: number }) {
  await act(async () => {
    fireEvent.pointerDown(from, { clientX: start.x, clientY: start.y, button: 0, isPrimary: true });
  });
  await act(async () => {
    fireEvent.pointerMove(document, { clientX: start.x, clientY: start.y + 10, isPrimary: true });
  });
  await act(async () => {
    fireEvent.pointerMove(document, { clientX: to.x, clientY: to.y, isPrimary: true });
  });
  await act(async () => {
    fireEvent.pointerUp(document, { clientX: to.x, clientY: to.y, isPrimary: true });
  });
}

describe("pointer drags", () => {
  it("dragging a deal header reorders every section and sends no request", async () => {
    // A DATE sort: a ROW grab here seeds custom order and POSTs a rebalance,
    // so a deal drag leaking into the row path would show up as a write.
    window.localStorage.setItem("planner:sortMode", "recent");
    await renderTable();
    installLayout();
    const before = fetchMock.mock.calls.length;
    // Not started is section 0: Alpha header at y=100, Charlie group y=700..980.
    const header = group("NOT_STARTED", "c-alpha").querySelector(":scope > div.group")!;
    await pointerDrag(header, { x: 50, y: 105 }, { x: 50, y: 800 });
    expect(order("NOT_STARTED")).toEqual(["c-bravo", "c-charlie", "c-alpha"]);
    expect(order("FILMING")).toEqual(["c-charlie", "c-alpha"]);
    expect(JSON.parse(window.localStorage.getItem(ORDER_KEY)!)).toEqual([
      "c-bravo",
      "c-charlie",
      "c-alpha",
    ]);
    expect(fetchMock.mock.calls.length).toBe(before);
    expect(writes()).toHaveLength(0);
    expect(window.localStorage.getItem("planner:sortMode")).toBe("recent");
    // The posts did not move: Alpha's Not-started row is still Not started.
    expect(within(group("NOT_STARTED", "c-alpha")).getAllByTestId("planner-row")).toHaveLength(1);
  });

  it("dragging a ROW onto another phase still moves the post (PATCH creativePhase)", async () => {
    await renderTable();
    installLayout();
    const row = within(group("NOT_STARTED", "c-bravo")).getByTestId("planner-row");
    const postId = POSTS.find((p) => p.campaignId === "c-bravo")!.id;
    // Row centre (50, 422); Filming section centre (500, 1500).
    await pointerDrag(row, { x: 50, y: 422 }, { x: 500, y: 1500 });
    await waitFor(() => {
      const patch = writes().find(([url]) => String(url) === `/api/posts/${postId}`);
      expect(patch).toBeTruthy();
      expect(JSON.parse(String(patch![1]!.body))).toMatchObject({ creativePhase: "FILMING" });
    });
    // A row drag never touches the deal order.
    expect(window.localStorage.getItem(ORDER_KEY)).toBeNull();
  });
});
