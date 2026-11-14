// @vitest-environment jsdom
/**
 * PostPlannerTable, two review fixes (2026-11-14):
 *  - M2: a SUCCESSFUL phase PATCH from the row's StatusPicker dispatches
 *    `PLANNER_PHASE_CHANGED_EVENT`, so the page's status strip re-reads its
 *    counts. A refused PATCH does not.
 *  - m1: under read-only View-as the row's StatusPicker is disabled and drops
 *    its "you can change me" affordance (the server 403s the PATCH anyway).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { PLANNER_PHASE_CHANGED_EVENT } from "@/lib/planner/refresh";

const { toastMock, imp } = vi.hoisted(() => ({
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  imp: { readOnly: false },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: imp.readOnly, viewingName: null }),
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

const CAMPAIGNS = [
  {
    id: "camp-1",
    name: "Main Program",
    color: "#3366ff",
    brandId: null,
    brand: null,
    // 0 so the table generates no synthetic placeholder rows — this file
    // asserts counts of REAL rows.
    dailyVideos: 0,
    driveWatchFolder: null,
  },
];

const POSTS = [
  {
    id: "p-1",
    status: "SCHEDULED",
    creativePhase: "FILMING",
    description: "Serum routine",
    scheduledAt: "2026-06-20T15:00:00.000Z",
    campaignId: "camp-1",
    video: { id: "v-1", filename: "a.mp4", thumbnailUrl: null },
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
  },
];

let patchStatus = 200;
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
    return { ok: patchStatus < 400, status: patchStatus, json: async () => ({ error: "Nope" }) } as Response;
  }
  if (url.includes("/api/campaigns")) return { ok: true, json: async () => CAMPAIGNS } as Response;
  if (url.includes("/api/posts")) return { ok: true, json: async () => POSTS } as Response;
  return { ok: false, json: async () => ({}) } as Response;
});

const heard = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  imp.readOnly = false;
  patchStatus = 200;
  global.fetch = fetchMock as unknown as typeof fetch;
  window.addEventListener(PLANNER_PHASE_CHANGED_EVENT, heard);
});
afterEach(() => window.removeEventListener(PLANNER_PHASE_CHANGED_EVENT, heard));

async function renderTable() {
  render(<PostPlannerTable onRowClick={vi.fn()} />);
  await waitFor(() => expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0));
}

function phaseTrigger(): HTMLElement {
  const trigger = screen.getByTestId("phase-pill").closest("button");
  if (!trigger) throw new Error("phase pill is not inside a button");
  return trigger;
}

async function pickFeedback() {
  const user = userEvent.setup();
  await user.click(phaseTrigger());
  await user.click(await screen.findByRole("menuitem", { name: /Feedback/i }));
}

describe("the List's phase change tells the status strip (M2)", () => {
  it("a successful PATCH dispatches the phase-changed event once", async () => {
    await renderTable();
    await pickFeedback();
    await waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === "PATCH")).toBe(true);
  });

  it("a refused PATCH does not", async () => {
    patchStatus = 500;
    await renderTable();
    await pickFeedback();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Nope"));
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("read-only View-as locks the row's phase picker (m1)", () => {
  it("the trigger is disabled and shows no change affordance", async () => {
    imp.readOnly = true;
    await renderTable();
    expect(phaseTrigger()).toBeDisabled();
    const pill = screen.getByTestId("phase-pill");
    expect(pill.querySelector("svg")).toBeNull();
    expect(pill.className).toContain("opacity-60");
  });

  it("outside View-as the same trigger is enabled", async () => {
    await renderTable();
    expect(phaseTrigger()).toBeEnabled();
    expect(screen.getByTestId("phase-pill").querySelector("svg")).not.toBeNull();
  });
});

describe("one fetch per planner refresh (m5, table)", () => {
  const postsGets = () =>
    fetchMock.mock.calls.filter(
      (c) => String(c[0]).includes("/api/posts") && ((c[1] as RequestInit | undefined)?.method ?? "GET") === "GET",
    ).length;

  it("mounted with a refreshKey (the page), the table ignores the event; the page's key bump drives the refetch", async () => {
    render(<PostPlannerTable onRowClick={vi.fn()} refreshKey={0} />);
    await waitFor(() => expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0));
    const before = postsGets();
    window.dispatchEvent(new Event("ripple:planner-refresh"));
    await new Promise((r) => setTimeout(r, 50));
    expect(postsGets()).toBe(before);
  });

  it("mounted without a refreshKey, the table still refetches on the event", async () => {
    await renderTable();
    const before = postsGets();
    window.dispatchEvent(new Event("ripple:planner-refresh"));
    await waitFor(() => expect(postsGets()).toBeGreaterThan(before));
  });
});
