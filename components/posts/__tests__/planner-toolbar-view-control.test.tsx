// @vitest-environment jsdom
/**
 * PostPlannerTable toolbar — ONE combined "Group & sort" menu.
 *
 * Owner 2026-08-02: *"on the plan tab can you combine these two things and
 * make it compact, have a custom selector menu component instead of the native
 * dropdowns"*.
 *
 * The point of these tests is that the CONTROL changed and the BEHAVIOUR did
 * not: same two axes, same three sort modes, same two localStorage keys, and
 * the same `groupMode === "none"` flat discriminator the drag-order code
 * branches on. So each test asserts a persisted value / rendered layout, not
 * just that a menu item exists.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { PLANNER_GROUP_LABELS } from "@/lib/planner/group-mode";
import { PLANNER_SORT_LABELS } from "@/lib/planner/post-sort";
import { summarizePlannerView } from "@/lib/planner/view-control";

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            ...rest
          } = props;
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

vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({
  ReferenceVideoCell: () => null,
}));

const CAMPAIGNS = [
  {
    id: "camp-1",
    name: "Main Program",
    color: "#3366ff",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
  },
];

const POSTS = [
  {
    id: "p-1",
    status: "SCHEDULED",
    creativePhase: "FILMING",
    description: "Older clip",
    scheduledAt: "2026-06-18T15:00:00.000Z",
    campaignId: "camp-1",
    video: { id: "v-1", filename: "a.mp4", thumbnailUrl: null },
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
  },
  {
    id: "p-2",
    status: "SCHEDULED",
    creativePhase: "EDITING",
    description: "Newer clip",
    scheduledAt: "2026-06-24T15:00:00.000Z",
    campaignId: "camp-1",
    video: { id: "v-2", filename: "b.mp4", thumbnailUrl: null },
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    sortOrder: 2000,
    filledFromDriveAt: null,
  },
];

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/campaigns")) {
      return { ok: true, json: async () => CAMPAIGNS } as Response;
    }
    if (url.includes("/api/posts")) {
      return { ok: true, json: async () => POSTS } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function renderTable(onViewChange: (next: "list" | "calendar") => void = vi.fn()) {
  render(<PostPlannerTable onRowClick={vi.fn()} onViewChange={onViewChange} />);
  await waitFor(() => {
    expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
  });
}

/** Open the combined menu and return its items. */
async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("planner-view-control"));
  return screen.findByRole("menu");
}

describe("the two native selects are gone", () => {
  it("renders no <select> in the toolbar at all", async () => {
    await renderTable();
    // combobox is the implicit role of a native <select>.
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);
    expect(screen.queryByLabelText("Group posts")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Sort posts")).not.toBeInTheDocument();
  });

  it("replaces them with ONE trigger that summarises both axes", async () => {
    await renderTable();
    const trigger = screen.getByTestId("planner-view-control");
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger).toHaveTextContent(summarizePlannerView("none", "recent"));
    // A real menu button, not a styled div — this is the a11y contract the
    // native <select> used to provide for free.
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
});

describe("the menu offers every mode of both axes", () => {
  it("lists both group modes and all three sort modes", async () => {
    const user = userEvent.setup();
    await renderTable();
    await openMenu(user);

    for (const label of Object.values(PLANNER_GROUP_LABELS)) {
      expect(
        screen.getByRole("menuitemradio", { name: label }),
      ).toBeInTheDocument();
    }
    for (const label of Object.values(PLANNER_SORT_LABELS)) {
      expect(
        screen.getByRole("menuitemradio", { name: label }),
      ).toBeInTheDocument();
    }
  });

  it("marks the CURRENT value of each axis as checked", async () => {
    const user = userEvent.setup();
    await renderTable();
    await openMenu(user);

    expect(
      screen.getByRole("menuitemradio", { name: PLANNER_GROUP_LABELS.none }),
    ).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByRole("menuitemradio", { name: PLANNER_SORT_LABELS.recent }),
    ).toHaveAttribute("aria-checked", "true");
  });
});

describe("behaviour is preserved through the new control", () => {
  it("persists the group axis to localStorage key planner:groupMode", async () => {
    const user = userEvent.setup();
    await renderTable();
    await openMenu(user);

    await user.click(
      screen.getByRole("menuitemradio", { name: PLANNER_GROUP_LABELS.phase }),
    );

    await waitFor(() => {
      expect(window.localStorage.getItem("planner:groupMode")).toBe("phase");
    });
  });

  it("persists the sort axis to localStorage key planner:sortMode", async () => {
    const user = userEvent.setup();
    await renderTable();
    await openMenu(user);

    await user.click(
      screen.getByRole("menuitemradio", { name: PLANNER_SORT_LABELS.custom }),
    );

    await waitFor(() => {
      expect(window.localStorage.getItem("planner:sortMode")).toBe("custom");
    });
  });

  it("setting one axis does not disturb the other", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("planner:sortMode", "earliest");
    await renderTable();
    await openMenu(user);

    await user.click(
      screen.getByRole("menuitemradio", { name: PLANNER_GROUP_LABELS.phase }),
    );

    await waitFor(() => {
      expect(window.localStorage.getItem("planner:groupMode")).toBe("phase");
    });
    expect(window.localStorage.getItem("planner:sortMode")).toBe("earliest");
  });

  it('still switches the board off the flat "none" layout when grouping is chosen', async () => {
    const user = userEvent.setup();
    await renderTable();
    // Flat mode renders date sections; there is no `<section
    // aria-labelledby="phase-…">` collapsible phase header anywhere.
    expect(document.querySelectorAll('[id^="phase-"]')).toHaveLength(0);

    await openMenu(user);
    await user.click(
      screen.getByRole("menuitemradio", { name: PLANNER_GROUP_LABELS.phase }),
    );

    // The `groupMode === "none"` discriminator flipped: the phase-grouped
    // board renders one collapsible header per phase. This is the branch the
    // drag-order code keys on, so it is the real regression surface.
    await waitFor(() => {
      expect(
        document.querySelectorAll('button[id^="phase-"]').length,
      ).toBeGreaterThan(0);
    });
    expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
    expect(window.localStorage.getItem("planner:groupMode")).toBe("phase");
  });

  it("reflects the persisted choice back on the trigger after a reload", async () => {
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.setItem("planner:sortMode", "earliest");
    await renderTable();

    await waitFor(() => {
      expect(screen.getByTestId("planner-view-control")).toHaveTextContent(
        summarizePlannerView("phase", "earliest"),
      );
    });
  });
});

/**
 * D13 (2026-08-03) — owner: *"can you combine the views into the sort button
 * as another section in it"*. The standalone List/Calendar segmented control
 * (`role="group" aria-label="Planner view"`, formerly in app/posts/create)
 * is gone; the SAME menu tested above now carries a third "View" section.
 */
describe("the View section is folded into the SAME menu (D13)", () => {
  it("has no standalone List/Calendar segmented control anywhere", async () => {
    await renderTable();
    expect(screen.queryByRole("group", { name: "Planner view" })).toBeNull();
  });

  it("offers a View section listing List and Calendar, in the same menu as Group/Sort", async () => {
    const user = userEvent.setup();
    await renderTable();
    await openMenu(user);

    expect(screen.getByText("View")).toBeInTheDocument();
    expect(
      screen.getByRole("menuitemradio", { name: "List" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitemradio", { name: "Calendar" }),
    ).toBeInTheDocument();
    // Still the SAME menu, not a second one — Group/Sort items coexist.
    expect(
      screen.getByRole("menuitemradio", { name: PLANNER_GROUP_LABELS.none }),
    ).toBeInTheDocument();
  });

  it('marks "List" as the checked view — this table IS the list view', async () => {
    const user = userEvent.setup();
    await renderTable();
    await openMenu(user);
    expect(
      screen.getByRole("menuitemradio", { name: "List" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByRole("menuitemradio", { name: "Calendar" }),
    ).toHaveAttribute("aria-checked", "false");
  });

  it("the trigger's label names the View axis too, alongside Group and Sort", async () => {
    // Honesty rule already applied to Group/Sort (view-control.test.ts):
    // hiding an axis this control now ALSO sets would make it invisible until
    // the menu is opened.
    await renderTable();
    expect(screen.getByTestId("planner-view-control")).toHaveTextContent(
      "Flat · Newest · List",
    );
  });

  it('clicking "Calendar" calls onViewChange("calendar") — switching boards is the PAGE\'s job', async () => {
    // This table has no calendar of its own; picking Calendar here must
    // bubble straight to the callback the page supplies, unchanged.
    const onViewChange = vi.fn();
    const user = userEvent.setup();
    await renderTable(onViewChange);
    await openMenu(user);

    await user.click(screen.getByRole("menuitemradio", { name: "Calendar" }));
    expect(onViewChange).toHaveBeenCalledWith("calendar");
  });

  it("picking a view does NOT disturb Group/Sort persistence", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("planner:groupMode", "phase");
    window.localStorage.setItem("planner:sortMode", "earliest");
    await renderTable();
    await openMenu(user);

    await user.click(screen.getByRole("menuitemradio", { name: "Calendar" }));
    expect(window.localStorage.getItem("planner:groupMode")).toBe("phase");
    expect(window.localStorage.getItem("planner:sortMode")).toBe("earliest");
  });
});
