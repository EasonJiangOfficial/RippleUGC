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
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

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
