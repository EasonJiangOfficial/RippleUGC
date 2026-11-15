// @vitest-environment jsdom
/**
 * PostCalendar — drag-to-reschedule error handling.
 *
 * Regression coverage for the production "Unexpected end of JSON input"
 * schedule toast: the PATCH reschedule call used to do `await res.json()`
 * unconditionally, even on a non-ok response. A 500 with an EMPTY body (a
 * real shape a bare/uncaught server error can produce) made that `res.json()`
 * throw a raw parser SyntaxError straight into the toast the user sees.
 * PostCalendar now goes through `safeJson`, which never throws, and falls
 * back to a friendly `Failed to reschedule post (HTTP <status>).` message.
 *
 * Drag-and-drop runs on dnd-kit (2026-11-14). jsdom has no layout, so a
 * pointer cannot land on a day: the test fires the calendar's real onDragEnd
 * with the day cell's target, as planner-board.test.tsx does.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { addMonths, format } from "date-fns";
import type { DragEndEvent } from "@dnd-kit/core";
import { PostCalendar } from "@/components/posts/PostCalendar";

const { dnd } = vi.hoisted(() => ({ dnd: { onDragEnd: null as null | ((e: DragEndEvent) => void) } }));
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

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

const toastErrorMock = vi.fn();
const toastSuccessMock = vi.fn();
const toastWarningMock = vi.fn();

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: toastSuccessMock,
    error: toastErrorMock,
    warning: toastWarningMock,
    info: vi.fn(),
  }),
}));

// ─── Fixtures ────────────────────────────────────────────────────────────────

// Anchor the fixture post (and the month the calendar navigates to) to a
// month that is entirely in the future relative to whenever this test runs,
// so the reschedule's "no past times" guard never rejects the drop no matter
// what day-of-month the machine's real clock currently sits on.
const TARGET_MONTH = addMonths(new Date(), 2);
const TARGET_YEAR = TARGET_MONTH.getFullYear();
const TARGET_MONTH_INDEX = TARGET_MONTH.getMonth();
// Day 15 exists in every month (including a Feb with 28 days); the drop
// target (day 20) also exists in every month.
const POST_DAY = 15;
const DROP_DAY = 20;

function makePost() {
  return {
    id: "post-1",
    description: "Test Post For Reschedule",
    status: "SCHEDULED",
    scheduledAt: new Date(
      TARGET_YEAR,
      TARGET_MONTH_INDEX,
      POST_DAY,
      12,
      0,
      0,
    ).toISOString(),
    targets: [],
  };
}

function stubFetch(patchResponse: {
  ok: boolean;
  status: number;
  text?: () => Promise<string>;
  json?: () => Promise<unknown>;
}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      const method = init?.method ?? "GET";

      if (url.endsWith("/api/posts") && method === "GET") {
        return {
          ok: true,
          status: 200,
          json: async () => [makePost()],
        } as Response;
      }
      if (url.includes("/api/posts/post-1") && method === "PATCH") {
        return {
          ok: patchResponse.ok,
          status: patchResponse.status,
          text: patchResponse.text ?? (async () => ""),
          json: patchResponse.json,
        } as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    }),
  );
}

/** Renders the calendar, waits for the fixture post to load, navigates to
 *  TARGET_MONTH (two months forward), and drags the post card onto DROP_DAY. */
async function renderAndDragToDrop() {
  const { container } = render(<PostCalendar />);

  // Wait for the initial load to finish — the nav bar (and its "Today"
  // button) only renders once the loading spinner is gone.
  await screen.findByRole("button", { name: "Today" });
  // Week is the default view now (owner, 2026-11-14); this drag is a month
  // drag, so pick Month first.
  fireEvent.click(screen.getByRole("button", { name: "month" }));

  // Navigate the month view forward twice to TARGET_MONTH (see addMonths(new
  // Date(), 2) above) — the fixture post is scheduled there, two months out,
  // so it's guaranteed to be in the future regardless of the real clock. The
  // chevron-right nav button has no accessible name — select it via lucide's
  // class convention (see e.g. components/alerts/__tests__/AlertCard.test.tsx).
  const nextButton = container
    .querySelector("svg.lucide-chevron-right")!
    .closest("button")!;
  fireEvent.click(nextButton);
  fireEvent.click(nextButton);

  await waitFor(() => {
    expect(screen.getByText(format(TARGET_MONTH, "MMMM yyyy"))).toBeInTheDocument();
  });

  // The month-view post block renders its label split across two <span>s
  // ("<time>" + " · <label>"), so no single text node equals the description
  // verbatim — match on the block's `title` attribute instead (it carries
  // the description whole: `${status} · ${time} · ${label}`).
  const card = await screen.findByTitle(/Test Post For Reschedule/);
  expect(card).toHaveAttribute("data-draggable", "true");

  // The DROP_DAY cell is a drop zone; drop the post on it.
  const dropDay = new Date(TARGET_YEAR, TARGET_MONTH_INDEX, DROP_DAY);
  expect(screen.getByTestId(`calendar-day-cell-${format(dropDay, "yyyy-MM-dd")}`)).toBeTruthy();
  act(() => {
    dnd.onDragEnd?.({ active: { id: "post-1" }, over: { id: "x", data: { current: { day: dropDay } } } } as unknown as DragEndEvent);
  });

  return { card };
}

beforeEach(() => {
  vi.unstubAllGlobals();
  toastErrorMock.mockClear();
  toastSuccessMock.mockClear();
  toastWarningMock.mockClear();
});

describe("PostCalendar — reschedule via drag/drop", () => {
  it("does not confirm a Swello receipt on an unexpected HTTP 201", async () => {
    stubFetch({ ok: true, status: 201, text: async () => JSON.stringify({ swelloEdit: { status: "RESULTS", results: [{ operationId: "a", status: "RECEIPT_CONFIRMED" }] } }) });
    await renderAndDragToDrop();
    await waitFor(() => expect(toastWarningMock).toHaveBeenCalled());
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });
  it("surfaces a frozen Swello post with contact guidance", async () => {
    stubFetch({ ok: false, status: 423, text: async () => JSON.stringify({ code: "LOCKED" }) });
    await renderAndDragToDrop();
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith("This post is locked by the posting partner. Contact support to change it."));
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });
  it.each([
    { status: "DISABLED", results: [] },
    { status: "RESULTS", results: [] },
  ])("does not confirm an empty or disabled envelope", async (swelloEdit) => {
    stubFetch({ ok: true, status: 200, text: async () => JSON.stringify({ swelloEdit }) });
    await renderAndDragToDrop();
    await waitFor(() => expect(toastWarningMock).toHaveBeenCalled());
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });
  it("confirms an all-receipted Swello edit", async () => {
    stubFetch({ ok: true, status: 200, text: async () => JSON.stringify({ swelloEdit: { status: "RESULTS", results: [{ operationId: "a", status: "RECEIPT_CONFIRMED" }] } }) });
    await renderAndDragToDrop();
    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledWith("Post rescheduled!"));
  });
  it.each(["RECEIPT_PENDING", "UNKNOWN", "INTENT", "REFUSED", "STALE", "ATTEMPTING"])("does not confirm a Swello %s result", async (status) => {
    stubFetch({ ok: true, status: 202, text: async () => JSON.stringify({ swelloEdit: { status: "RESULTS", results: [{ operationId: "a", status: "RECEIPT_CONFIRMED" }, { operationId: "b", status }] } }) });
    await renderAndDragToDrop();
    await waitFor(() => expect(toastWarningMock).toHaveBeenCalled());
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });
  it("a 500 with an EMPTY body shows the friendly fallback toast, never the raw parser exception", async () => {
    stubFetch({ ok: false, status: 500, text: async () => "" });

    await renderAndDragToDrop();

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalled();
    });
    const [message] = toastErrorMock.mock.calls[0];
    expect(message).toContain("500");
    expect(message).not.toMatch(/Unexpected end of JSON input/i);
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("a 500 with a JSON error body surfaces the server's error message", async () => {
    stubFetch({
      ok: false,
      status: 500,
      text: async () => JSON.stringify({ error: "Campaign is paused" }),
    });

    await renderAndDragToDrop();

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("Campaign is paused");
    });
  });

  it("success case is unchanged: PATCH ok → success toast + refetch, no error toast", async () => {
    stubFetch({ ok: true, status: 200, text: async () => JSON.stringify({ id: "post-1" }) });

    await renderAndDragToDrop();

    await waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalledWith("Post rescheduled!");
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
  });
});
