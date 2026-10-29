// @vitest-environment jsdom
/**
 * CreatorRemindersCard — the "On [date]" field used to be a native
 * `<input type="date">`. Owner: "on the reminders thing should user the
 * calendar component to schedule and the default should be the next day".
 *
 * Pinned here:
 *  - the native date input is GONE (replaced by this repo's own calendar
 *    field, DateField — the same DateTimePicker the post planner uses);
 *  - the field DEFAULTS to tomorrow in the browser's LOCAL day, not today
 *    and not empty, computed from local date parts (never a UTC slice);
 *  - creating a reminder still POSTs the exact `dueOn` string the field
 *    holds, and resets back to tomorrow afterward.
 *
 * DateField is stubbed to a plain input (as MyTodosCard's suite does) so the
 * test targets the VALUE CONTRACT, not DateTimePicker's portal/animation
 * internals — those are covered by DateTimePicker's own tests.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { act, render, screen, waitFor, fireEvent } from "@testing-library/react";

// Pin a non-UTC zone so the local-day math genuinely exercises local getters
// (a UTC slice would disagree with this zone for part of the day). Set at
// module scope, before any Date is constructed, matching
// CreatorRemindersDueCard's suite.
const ORIGINAL_TZ = process.env.TZ;
process.env.TZ = "America/Los_Angeles";
afterAll(() => {
  process.env.TZ = ORIGINAL_TZ;
});

const stableToast = {
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
};
vi.mock("@/lib/toast-context", () => ({ useToast: () => stableToast }));

vi.mock("@/components/ui/DateField", () => ({
  DateField: ({
    value,
    onChange,
    placeholder,
  }: {
    value: string;
    onChange: (v: string) => void;
    placeholder?: string;
  }) => (
    <input
      aria-label="reminder-due-date"
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

import { CreatorRemindersCard } from "@/components/org/CreatorRemindersCard";
import { addCalendarDays, localCalendarDate } from "@/lib/org/creator-reminders";

// The component and this test both read the REAL clock through the same
// `localCalendarDate()`/`addCalendarDays()` helpers, so no system-time mock
// is needed for determinism — they can only ever agree.
beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ reminders: [] }),
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const fetchMock = vi.fn();

describe("<CreatorRemindersCard /> — date field", () => {
  it("has no native date input", async () => {
    render(
      <CreatorRemindersCard orgKind="brand" creatorId="creator-1" />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(
      document.querySelector('input[type="date"]'),
    ).not.toBeInTheDocument();
  });

  it("defaults the due date to LOCAL tomorrow, not today or empty", async () => {
    render(
      <CreatorRemindersCard orgKind="brand" creatorId="creator-1" />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    const expected = addCalendarDays(localCalendarDate(), 1);
    const field = screen.getByLabelText(
      "reminder-due-date",
    ) as HTMLInputElement;
    expect(field.value).toBe(expected);
    expect(field.value).not.toBe(localCalendarDate());
    expect(field.value).not.toBe("");
  });

  it("submits the field's exact dueOn string and resets to tomorrow again", async () => {
    fetchMock.mockImplementation(
      (url: unknown, init?: { method?: string; body?: string }) => {
        if (init?.method === "POST") {
          const body = JSON.parse(init.body ?? "{}");
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                reminder: {
                  id: "r1",
                  body: body.body,
                  dueOn: body.dueOn,
                  doneAt: null,
                  createdAt: new Date().toISOString(),
                  createdByName: "Me",
                  createdByYou: true,
                },
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ reminders: [] }),
        });
      },
    );

    render(
      <CreatorRemindersCard orgKind="brand" creatorId="creator-1" />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    const expectedTomorrow = addCalendarDays(localCalendarDate(), 1);
    fireEvent.change(screen.getByLabelText("What to remember"), {
      target: { value: "call them about the missed session" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Set reminder" }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        (c) => (c[1] as { method?: string })?.method === "POST",
      );
      expect(post).toBeTruthy();
      expect(JSON.parse((post![1] as { body: string }).body)).toMatchObject({
        dueOn: expectedTomorrow,
      });
    });

    // The field resets back to tomorrow (not empty) after a successful save.
    const field = screen.getByLabelText(
      "reminder-due-date",
    ) as HTMLInputElement;
    expect(field.value).toBe(expectedTomorrow);
  });
});

/**
 * 2026-10-23 compact pass: the card sits beside the progress log in a
 * `lg:grid-cols-2` row. Pinned: open first with done folded into a closed
 * "Done (n)" disclosure, ONE date per row, no helper sentences, a one-line
 * composer whose counter only shows near the cap, and the equal-height layout.
 */
describe("<CreatorRemindersCard /> — compact layout", () => {
  function reminder(over: Record<string, unknown> = {}) {
    return {
      id: "r1",
      body: "Check in about the missed call",
      dueOn: addCalendarDays(localCalendarDate(), 5),
      doneAt: null,
      createdAt: "2026-10-20T10:00:00.000Z",
      createdByName: "Sam Coach",
      createdByYou: false,
      ...over,
    };
  }

  function serve(reminders: unknown[]) {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ reminders }),
    });
  }

  const today = localCalendarDate();

  it("lists open reminders first and folds done ones into a CLOSED 'Done (n)'", async () => {
    serve([
      reminder({ id: "o1", body: "open one" }),
      reminder({ id: "o2", body: "open two", dueOn: addCalendarDays(today, 9) }),
      reminder({ id: "d1", body: "done one", doneAt: "2026-10-21T10:00:00.000Z" }),
      reminder({ id: "d2", body: "done two", doneAt: "2026-10-22T10:00:00.000Z" }),
    ]);
    render(<CreatorRemindersCard orgKind="community" creatorId="c1" />);

    const summary = await screen.findByText("Done (2)");
    const details = summary.closest("details")!;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(details).toContainElement(screen.getByText("done one"));
    expect(details).toContainElement(screen.getByText("done two"));
    expect(details).not.toContainElement(screen.getByText("open one"));
    expect(details).not.toContainElement(screen.getByText("open two"));
  });

  it("renders no Done group when nothing is done", async () => {
    serve([reminder()]);
    render(<CreatorRemindersCard orgKind="community" creatorId="c1" />);
    await screen.findByText("Check in about the missed call");
    expect(screen.queryByText(/^Done \(/)).not.toBeInTheDocument();
  });

  it("prints ONE date per row — never the relative label AND the raw dueOn", async () => {
    const future = addCalendarDays(today, 5);
    const overdue = addCalendarDays(today, -3);
    serve([
      reminder({ id: "f", body: "future row", dueOn: future }),
      reminder({ id: "o", body: "overdue row", dueOn: overdue }),
    ]);
    render(<CreatorRemindersCard orgKind="community" creatorId="c1" />);

    const futureRow = (await screen.findByText("future row")).closest("li")!;
    const overdueRow = screen.getByText("overdue row").closest("li")!;
    // The raw wall-clock string is gone from both rows.
    expect(futureRow.textContent).not.toContain(future);
    expect(overdueRow.textContent).not.toContain(overdue);
    // Overdue: the relative label, the day itself only on hover.
    expect(overdueRow.textContent).toContain("3 days overdue");
    // Future: the day, once.
    const [, m, d] = future.split("-").map(Number);
    const monthShort = new Date(Date.UTC(2000, m - 1, 1)).toLocaleDateString("en-US", {
      month: "short",
      timeZone: "UTC",
    });
    expect(futureRow.textContent).toContain(`${monthShort} ${d}`);
    expect(futureRow.textContent!.split(`${monthShort} ${d}`).length - 1).toBe(1);
    // Attribution survives on every row.
    expect(futureRow.textContent).toContain("set by Sam Coach");
    expect(overdueRow.textContent).toContain("set by Sam Coach");
  });

  it("has no helper sentences; the empty state is one short line", async () => {
    render(<CreatorRemindersCard orgKind="community" creatorId="c1" />);
    expect(await screen.findByText("No reminders yet.")).toBeInTheDocument();
    expect(screen.queryByText(/Notes to check in on this person/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Everyone on your team sees these/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Set one above/)).not.toBeInTheDocument();
  });

  it("is a one-line composer that names the TEAM, never 'me' (every teammate sees every row)", async () => {
    render(<CreatorRemindersCard orgKind="community" creatorId="c1" />);
    const box = await screen.findByLabelText("What to remember");
    expect(box).toHaveAttribute("rows", "1");
    expect(box).toHaveAttribute("placeholder", "Remind your team about…");
    expect(screen.queryByPlaceholderText(/remind me/i)).not.toBeInTheDocument();
  });

  it("shows the character counter only within 200 characters of the 2000 cap", async () => {
    render(<CreatorRemindersCard orgKind="community" creatorId="c1" />);
    const box = await screen.findByLabelText("What to remember");
    expect(screen.queryByText(/\/2000$/)).not.toBeInTheDocument();
    fireEvent.change(box, { target: { value: "x".repeat(1799) } });
    expect(screen.queryByText(/\/2000$/)).not.toBeInTheDocument();
    fireEvent.change(box, { target: { value: "x".repeat(1800) } });
    expect(screen.getByText("1800/2000")).toBeInTheDocument();
  });

  it("read-only View-as renders the list with no composer and no row controls", async () => {
    serve([
      reminder({ id: "o1", body: "open one" }),
      reminder({ id: "d1", body: "done one", doneAt: "2026-10-21T10:00:00.000Z" }),
    ]);
    render(<CreatorRemindersCard orgKind="community" creatorId="c1" readOnly />);
    await screen.findByText("open one");
    expect(screen.getByText("Done (1)")).toBeInTheDocument();
    expect(screen.queryByLabelText("What to remember")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Set reminder" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete reminder" })).not.toBeInTheDocument();
  });

  it("fills its grid cell and scrolls the list inside max-h-[24rem] (equal-height notes row)", async () => {
    serve([reminder()]);
    render(<CreatorRemindersCard orgKind="community" creatorId="c1" />);
    await screen.findByText("Check in about the missed call");
    const card = screen.getByTestId("creator-reminders-card");
    expect(card.className).toMatch(/\bh-full\b/);
    expect(card.className).toMatch(/\bflex-col\b/);
    const scroller = screen.getByRole("list").parentElement!;
    expect(scroller.className).toContain("max-h-[24rem]");
    expect(scroller.className).toMatch(/\boverflow-y-auto\b/);
  });
});

/**
 * 2026-10-25 (review leftover f): the reminders list scrolls in the same
 * capped box as the Progress log beside it, so it gets the same bottom fade,
 * re-measured on scroll AND on resize (lib/hooks/useScrollFade.ts): opening
 * "Done (n)" grows the content without any scroll.
 */
describe("<CreatorRemindersCard /> — scroll cue", () => {
  it("fades the bottom edge when the content outgrows the box, on resize as well as scroll", async () => {
    const observers: { cb: ResizeObserverCallback; targets: Element[] }[] = [];
    class FakeResizeObserver {
      targets: Element[] = [];
      constructor(public cb: ResizeObserverCallback) {
        observers.push(this);
      }
      observe(t: Element) {
        this.targets.push(t);
      }
      unobserve() {}
      disconnect() {
        this.targets = [];
      }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const box = (el: HTMLElement, scrollHeight: number, clientHeight: number) => {
      Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
      Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
    };
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          reminders: [
            { id: "o1", body: "open one", dueOn: addCalendarDays(localCalendarDate(), 2), doneAt: null, createdAt: "2026-10-20T10:00:00.000Z", createdByName: "Sam", createdByYou: false },
            { id: "d1", body: "done one", dueOn: addCalendarDays(localCalendarDate(), -2), doneAt: "2026-10-21T10:00:00.000Z", createdAt: "2026-10-20T10:00:00.000Z", createdByName: "Sam", createdByYou: false },
          ],
        }),
    });
    render(<CreatorRemindersCard orgKind="community" creatorId="c1" />);
    await screen.findByText("open one");
    const scroller = screen.getAllByRole("list")[0].parentElement!;
    expect(scroller.hasAttribute("data-more-below")).toBe(false);
    expect(observers.flatMap((o) => o.targets)).toContain(scroller);

    // "Done (n)" opened: taller content, no scroll event.
    box(scroller, 700, 384);
    act(() => {
      for (const o of observers) o.cb([], o as unknown as ResizeObserver);
    });
    expect(scroller).toHaveAttribute("data-more-below", "true");
    expect(scroller.style.maskImage || scroller.style.getPropertyValue("-webkit-mask-image")).toMatch(/linear-gradient/);

    scroller.scrollTop = 700 - 384;
    fireEvent.scroll(scroller);
    expect(scroller.hasAttribute("data-more-below")).toBe(false);
  });
});
