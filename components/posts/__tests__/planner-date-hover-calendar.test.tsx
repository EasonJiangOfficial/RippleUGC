// @vitest-environment jsdom
/**
 * PostPlannerTable — the DATE cell opens the existing calendar.
 *
 * Owner 2026-08-02: *"same with the date and time, use the calendar component
 * thats already built and just have it show up when I hover"*. "Same with"
 * refers to the phase pill, which had just been given a hover affordance
 * (#1245, and `planner-phase-pill-affordance.test.tsx` next door).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE IS MOSTLY ABOUT NOT-HOVER.
 *
 * A hover-only editor is unusable on a phone and invisible to a keyboard user.
 * That exact defect shipped TWICE on the review page's eye icon on the same
 * day and had to be fixed three times. So "show up when I hover" is
 * implemented as an ADDITION to a real button: hover is one of three ways in,
 * and the other two — tap and Enter/Space — are asserted here for real, in a
 * DOM, rather than through a class-name contract that jsdom cannot evaluate.
 *
 * The other three hazards this pins:
 *   - opening the editor must NOT also open the row's slide-out (the row is
 *     itself a click target, D8);
 *   - a mouse leaving must NOT close the popover while focus is inside it;
 *   - the affordance must be ABSENT on rows the PATCH route would refuse.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { format } from "date-fns";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";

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
            variants,
            layout,
            layoutId,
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
    // 0 ⇒ no synthetic placeholder rows, so every row here is a real post.
    dailyVideos: 0,
    driveWatchFolder: null,
  },
];

/** Two days out — comfortably future, so the calendar's day cells are live. */
const SCHEDULED_AT = new Date(Date.now() + 2 * 24 * 3_600_000).toISOString();
const SCHEDULED_LABEL = format(new Date(SCHEDULED_AT), "MMM d, h:mm a");

function post(over: Record<string, unknown> = {}) {
  return {
    id: "p-1",
    status: "SCHEDULED",
    creativePhase: "FILMING",
    description: "Serum routine",
    scheduledAt: SCHEDULED_AT,
    campaignId: "camp-1",
    video: { id: "v-1", filename: "a.mp4", thumbnailUrl: null },
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
    ...over,
  };
}

const fetchMock = vi.fn();
let posts: Record<string, unknown>[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  posts = [post()];
  fetchMock.mockImplementation(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/campaigns")) {
        return { ok: true, json: async () => CAMPAIGNS } as Response;
      }
      if (method === "PATCH") {
        return { ok: true, json: async () => ({}) } as Response;
      }
      if (url.includes("/api/posts")) {
        return { ok: true, json: async () => posts } as Response;
      }
      return { ok: false, json: async () => ({}) } as Response;
    },
  );
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function renderTable(onRowClick = vi.fn()) {
  render(<PostPlannerTable onRowClick={onRowClick} />);
  await waitFor(() => {
    expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
  });
  return { onRowClick };
}

/** The date cell's trigger — found by what it DOES, not by a testid. */
function dateTrigger(): HTMLElement {
  return screen.getByRole("button", { name: /change date and time/i });
}

describe("the date cell is a real, announced control", () => {
  it("is a button whose accessible name says it CHANGES the date, and states the current one", async () => {
    await renderTable();
    const trigger = dateTrigger();
    expect(trigger.tagName).toBe("BUTTON");
    const name = trigger.getAttribute("aria-label") ?? "";
    expect(name).toContain("Change date and time");
    expect(name).toContain(SCHEDULED_LABEL);
  });

  it("declares a dialog popup and reports aria-expanded in BOTH states", async () => {
    const user = userEvent.setup();
    await renderTable();

    expect(dateTrigger()).toHaveAttribute("aria-haspopup", "dialog");
    expect(dateTrigger()).toHaveAttribute("aria-expanded", "false");

    await user.click(dateTrigger());
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(dateTrigger()).toHaveAttribute("aria-expanded", "true");
  });

  it("still shows the date it is editing", async () => {
    await renderTable();
    expect(dateTrigger().textContent).toContain(SCHEDULED_LABEL);
  });
});

describe("three ways in — hover is only one of them", () => {
  it("OPENS ON HOVER, which is what the owner asked for", async () => {
    const user = userEvent.setup();
    await renderTable();
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.hover(dateTrigger());

    // The open is delayed slightly so it can't fire while scanning rows.
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    expect(dateTrigger()).toHaveAttribute("aria-expanded", "true");
  });

  it("OPENS ON TAP — a touch pointer, which never hovers", async () => {
    // The bug this pins: gating the open on `mouseenter` alone. On touch,
    // `pointerenter` fires immediately before `click`, so an ungated hover
    // handler opens the popover and the click toggles it straight back shut —
    // a control that appears to do nothing on a phone.
    const user = userEvent.setup();
    await renderTable();
    const trigger = dateTrigger();

    await user.pointer([
      { keys: "[TouchA>]", target: trigger, pointerName: "touch" },
      { keys: "[/TouchA]", target: trigger },
    ]);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(dateTrigger()).toHaveAttribute("aria-expanded", "true");
  });

  it("a TOUCH pointer passing over does not open anything by itself", async () => {
    // The hover path is gated on `pointerType === "mouse"`. Without that gate a
    // finger merely crossing the cell mid-scroll pops a 380px calendar open
    // under itself, and a tap becomes open-then-toggle. Only a real tap (the
    // case above) may open it on touch.
    await renderTable();
    const trigger = dateTrigger();

    fireEvent.pointerOver(trigger, { pointerType: "touch", bubbles: true });
    fireEvent.pointerEnter(trigger, { pointerType: "touch", bubbles: false });

    // Well past the 140ms open delay.
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dateTrigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("OPENS FROM THE KEYBOARD, and moves focus into the popover", async () => {
    // The popover is portaled to <body>, so without an explicit focus move a
    // keyboard user would Tab straight past the calendar into the next row.
    const user = userEvent.setup();
    await renderTable();
    const trigger = dateTrigger();

    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    await user.keyboard("{Enter}");

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });

  it("Escape closes it and hands focus back to the trigger", async () => {
    const user = userEvent.setup();
    await renderTable();
    const trigger = dateTrigger();
    trigger.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(dateTrigger()).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(dateTrigger());
  });
});

describe("it does not fight the row", () => {
  it("opening the calendar does NOT also open the row's slide-out", async () => {
    // The row is itself a click target (D8). Without the cell's
    // stopPropagation, every attempt to change a date would ALSO slide the
    // panel open over the calendar.
    const user = userEvent.setup();
    const { onRowClick } = await renderTable();

    await user.click(dateTrigger());
    await screen.findByRole("dialog");
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("clicking INSIDE the portaled calendar does not reach the row either", async () => {
    // React events bubble through the COMPONENT tree, not the DOM tree, so the
    // portaled popover's clicks arrive at the row unless the cell stops them.
    const user = userEvent.setup();
    const { onRowClick } = await renderTable();

    await user.click(dateTrigger());
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /^Time$/ }));

    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("a mouse leaving does NOT close it while focus is inside — no yank mid-edit", async () => {
    const user = userEvent.setup();
    await renderTable();
    const trigger = dateTrigger();

    trigger.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

    await user.unhover(trigger);
    // Well past the close delay.
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("it writes the new time through", () => {
  it("PATCHes scheduledAt when a time is chosen", async () => {
    const user = userEvent.setup();
    await renderTable();

    await user.click(dateTrigger());
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /Tomorrow 9 AM/i }));

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        ([, init]) => (init as RequestInit | undefined)?.method === "PATCH",
      );
      expect(patch).toBeTruthy();
      expect(String(patch![0])).toContain("/api/posts/p-1");
      expect(JSON.parse(String((patch![1] as RequestInit).body))).toHaveProperty(
        "scheduledAt",
      );
    });
  });

  it("rolls the row back and toasts when the PATCH is refused", async () => {
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.includes("/api/campaigns")) {
          return { ok: true, json: async () => CAMPAIGNS } as Response;
        }
        if (method === "PATCH") {
          return {
            ok: false,
            status: 409,
            json: async () => ({ error: "nope" }),
          } as Response;
        }
        if (url.includes("/api/posts")) {
          return { ok: true, json: async () => posts } as Response;
        }
        return { ok: false, json: async () => ({}) } as Response;
      },
    );
    const user = userEvent.setup();
    await renderTable();

    await user.click(dateTrigger());
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /Tomorrow 9 AM/i }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    // The row shows the ORIGINAL time again — an optimistic write that the
    // server rejected must not be left on screen looking saved.
    await waitFor(() =>
      expect(dateTrigger().textContent).toContain(SCHEDULED_LABEL),
    );
  });
});

describe("no affordance where the write would be refused", () => {
  it("a PUBLISHED row renders the date as plain text, with no control", async () => {
    // `editableStatuses` in PATCH /api/posts/[id] excludes PUBLISHED, so a
    // calendar here would open, accept a date, and 409 — the "Assign Staff"
    // defect (a control that cannot do what it offers) all over again.
    const user = userEvent.setup();
    posts = [
      post({ id: "p-live", status: "SCHEDULED" }),
      post({ id: "p-done", status: "PUBLISHED", creativePhase: "POSTED" }),
    ];
    await renderTable();

    // Published rows live in the collapsed "Posted" section (§4/Q31).
    await user.click(screen.getByRole("button", { name: /Posted\b/i }));
    await waitFor(() =>
      expect(screen.getAllByTestId("planner-row").length).toBe(2),
    );

    // Exactly ONE control on screen — the SCHEDULED row's. The published row
    // shows its date as text.
    expect(
      screen.getAllByRole("button", { name: /change date and time/i }),
    ).toHaveLength(1);
    expect(screen.getAllByText(SCHEDULED_LABEL).length).toBeGreaterThan(0);
  });

  it("a FAILED row DOES get the control — rescheduling is how you fix one", async () => {
    posts = [post({ status: "FAILED" })];
    await renderTable();
    expect(dateTrigger()).toBeInTheDocument();
  });
});
