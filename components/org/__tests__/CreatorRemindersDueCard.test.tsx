// @vitest-environment jsdom
/**
 * Component tests for CreatorRemindersDueCard — the dashboard block.
 *
 * The behaviours worth pinning:
 *  - it renders NOTHING when nothing is due (so it is not a standing second
 *    attention surface competing with the alert strip);
 *  - it sends the BROWSER's own local calendar day as `today` (the timezone
 *    contract — a UTC-derived value would fire reminders a day early for every
 *    manager west of UTC after 16:00);
 *  - COMPLETE and Snooze both clear the row from the dashboard, and Snooze does
 *    it by moving `dueOn` to the viewer's local TOMORROW (no snooze column).
 *    The button was labelled "Done" until 2026-08-09; the owner asked for it by
 *    his own word ("and the reminder should have a complete button"), so the
 *    LABEL changed and the PATCH did not;
 *  - a failed action ROLLS BACK, so a reminder is never silently lost;
 *  - *** every row NAMES WHO SET IT. Reminders became ORG-VISIBLE on 2026-08-09
 *    (owner: "it should just show the reminder to whoever is logged in"), so
 *    this block now renders colleagues' reminders too and an unattributed row
 *    would be unactionable; ***
 *  - it is variant-parameterized identically on both sides.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";

// Pin a non-UTC zone so "local today" and "UTC today" genuinely differ for part
// of the day — otherwise the timezone assertions below could not fail.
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

import { CreatorRemindersDueCard } from "@/components/org/CreatorRemindersDueCard";
import { addCalendarDays, localCalendarDate } from "@/lib/org/creator-reminders";

const fetchMock = vi.fn();

function due(over: Record<string, unknown> = {}) {
  return {
    id: "r1",
    dueOn: "2026-08-14",
    body: "ask about the missed session",
    doneAt: null,
    createdAt: "2026-08-01T10:00:00.000Z",
    // Set by a COLLEAGUE, not the viewer — the default case now that the list
    // is shared, and the one the old suite could not express at all.
    createdByName: "Morgan Manager",
    createdByYou: false,
    creatorId: "creator-1",
    creatorName: "Casey Creator",
    creatorImage: null,
    ...over,
  };
}

function stubDue(reminders: unknown[]) {
  fetchMock.mockImplementation((url: unknown, init?: { method?: string }) => {
    if (init?.method === "PATCH") {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    }
    if (String(url).includes("/api/org/reminders/due")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ reminders }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("empty state", () => {
  it("renders NOTHING when nothing is due", async () => {
    stubDue([]);
    const { container } = render(<CreatorRemindersDueCard variant="brand" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await flush();
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing when the fetch fails, and does NOT toast", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    const { container } = render(<CreatorRemindersDueCard variant="brand" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await flush();
    expect(container.innerHTML).toBe("");
    expect(stableToast.error).not.toHaveBeenCalled();
  });

  /**
   * This block sits at the TOP of both dashboards, so it must never be able to
   * take the dashboard down. A body without a `reminders` array previously threw
   * `undefined.length` during render and blanked the whole page — caught by the
   * existing dashboard page tests, whose shared fetch mock answers every URL with
   * the dashboard payload.
   */
  it.each([
    [{}, "no reminders key"],
    [{ reminders: null }, "null reminders"],
    [{ reminders: "nope" }, "non-array reminders"],
    [null, "null body"],
    [{ creators: [], trends: {} }, "some other endpoint's payload"],
  ])("survives a 200 with an unexpected body (%s)", async (body, _label) => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(body),
    });
    const { container } = render(<CreatorRemindersDueCard variant="brand" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await flush();
    expect(container.innerHTML).toBe("");
    expect(stableToast.error).not.toHaveBeenCalled();
  });

  it("survives a body that is not JSON at all", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.reject(new Error("not json")),
    });
    const { container } = render(<CreatorRemindersDueCard variant="community" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await flush();
    expect(container.innerHTML).toBe("");
  });
});

describe("*** timezone — the client sends its OWN local day ***", () => {
  it("sends today as the browser's LOCAL calendar date, not the UTC one", async () => {
    stubDue([]);
    render(<CreatorRemindersDueCard variant="brand" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain(`today=${localCalendarDate()}`);
    // And it is genuinely the local reading: same helper, computed here.
    const [y, m, d] = localCalendarDate().split("-");
    expect(url).toContain(`today=${y}-${m}-${d}`);
  });

  it("scopes the request to its own variant", async () => {
    stubDue([]);
    render(<CreatorRemindersDueCard variant="community" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[0][0])).toContain("orgKind=community");
  });
});

describe.each(["brand", "community"] as const)(
  "rendering + actions (variant=%s — both sides mount the SAME card)",
  (variant) => {
    it("names the creator and shows the manager's text", async () => {
      stubDue([due()]);
      render(<CreatorRemindersDueCard variant={variant} />);
      await waitFor(() =>
        expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
      );
      expect(
        screen.getByText("ask about the missed session"),
      ).toBeInTheDocument();
    });

    it("links the creator to THIS side's detail page", async () => {
      stubDue([due()]);
      render(<CreatorRemindersDueCard variant={variant} />);
      await waitFor(() =>
        expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
      );
      expect(screen.getByText("Casey Creator").closest("a")).toHaveAttribute(
        "href",
        `/${variant}/creators/creator-1`,
      );
    });

    it("*** the acknowledge button is labelled COMPLETE, not Done ***", async () => {
      // owner, 2026-08-09: "and the reminder should have a complete button".
      stubDue([due()]);
      render(<CreatorRemindersDueCard variant={variant} />);
      await waitFor(() =>
        expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
      );
      expect(
        screen.getByRole("button", { name: "Complete" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Done" }),
      ).not.toBeInTheDocument();
    });

    it("*** names WHO SET each reminder — a shared list must attribute ***", async () => {
      stubDue([due()]);
      render(<CreatorRemindersDueCard variant={variant} />);
      await waitFor(() =>
        expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
      );
      expect(screen.getByText("set by Morgan Manager")).toBeInTheDocument();
    });

    it("says 'set by you' for your own row instead of your own name", async () => {
      stubDue([due({ createdByName: "Me Myself", createdByYou: true })]);
      render(<CreatorRemindersDueCard variant={variant} />);
      await waitFor(() =>
        expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
      );
      expect(screen.getByText("set by you")).toBeInTheDocument();
    });

    it("falls back to a neutral label rather than a blank for a nameless author", async () => {
      stubDue([due({ createdByName: null, createdByYou: false })]);
      render(<CreatorRemindersDueCard variant={variant} />);
      await waitFor(() =>
        expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
      );
      expect(screen.getByText("set by a teammate")).toBeInTheDocument();
    });

    it("Complete PATCHes done:true through the creator-scoped route and clears the row", async () => {
      stubDue([due()]);
      render(<CreatorRemindersDueCard variant={variant} />);
      await waitFor(() =>
        expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
      );

      await act(async () => {
        screen.getByRole("button", { name: "Complete" }).click();
      });
      await flush();

      const patch = fetchMock.mock.calls.find(
        (c) => (c[1] as { method?: string })?.method === "PATCH",
      );
      expect(patch).toBeTruthy();
      expect(String(patch![0])).toBe(
        `/api/org/members/creator-1/reminders/r1?orgKind=${variant}`,
      );
      expect(JSON.parse((patch![1] as { body: string }).body)).toEqual({
        done: true,
      });
      expect(screen.queryByText("Casey Creator")).not.toBeInTheDocument();
    });

    it("Snooze PATCHes dueOn to the viewer's LOCAL tomorrow — no snooze column", async () => {
      stubDue([due()]);
      render(<CreatorRemindersDueCard variant={variant} />);
      await waitFor(() =>
        expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
      );

      await act(async () => {
        screen.getByRole("button", { name: "Snooze" }).click();
      });
      await flush();

      const patch = fetchMock.mock.calls.find(
        (c) => (c[1] as { method?: string })?.method === "PATCH",
      );
      const sent = JSON.parse((patch![1] as { body: string }).body);
      expect(Object.keys(sent)).toEqual(["dueOn"]);

      // Exactly one calendar day after the browser's local today.
      const today = localCalendarDate();
      const expected = new Date(
        Date.UTC(
          Number(today.slice(0, 4)),
          Number(today.slice(5, 7)) - 1,
          Number(today.slice(8, 10)),
        ) + 86_400_000,
      );
      const pad = (n: number) => String(n).padStart(2, "0");
      expect(sent.dueOn).toBe(
        `${expected.getUTCFullYear()}-${pad(expected.getUTCMonth() + 1)}-${pad(
          expected.getUTCDate(),
        )}`,
      );
      expect(sent.dueOn > today).toBe(true);
      // *** BUG FIX, was `.not.toBeInTheDocument()`: this block has shown
      // upcoming reminders (not just due-today ones) since the 2026-08-10
      // widening, and the default `due()` fixture's dueOn is itself in the
      // future relative to any real run date. Snoozing it must not vanish it
      // off a list it still belongs on — only its date moves. ***
      expect(screen.getByText("Casey Creator")).toBeInTheDocument();
    });

    it("*** BUG FIX: snoozing a reminder due TODAY keeps the row — it re-labels to the new date instead of disappearing ***", async () => {
      // This is the exact case the old optimistic update got wrong: the
      // comment it shipped with said dueOn removal was safe "because it is
      // no longer due today" — true only back when this block excluded
      // everything but today. Since the widening, "no longer due today"
      // just means "now upcoming", and upcoming rows belong on this list too.
      const today = localCalendarDate();
      stubDue([due({ dueOn: today })]);
      render(<CreatorRemindersDueCard variant={variant} />);
      await waitFor(() => expect(screen.getByText("Today")).toBeInTheDocument());

      await act(async () => {
        screen.getByRole("button", { name: "Snooze" }).click();
      });
      await flush();

      expect(screen.getByText("Casey Creator")).toBeInTheDocument();
      const tomorrow = addCalendarDays(today, 1);
      expect(screen.getByText(`Due ${tomorrow}`)).toBeInTheDocument();
      expect(screen.queryByText("Today")).not.toBeInTheDocument();
    });

    it("Complete still removes the row even for an upcoming (not-due-today) reminder", async () => {
      // Guards against overcorrecting: only Snooze's removal was wrong.
      // Complete must keep clearing the row unconditionally.
      const future = addCalendarDays(localCalendarDate(), 10);
      stubDue([due({ dueOn: future })]);
      render(<CreatorRemindersDueCard variant={variant} />);
      await waitFor(() =>
        expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
      );

      await act(async () => {
        screen.getByRole("button", { name: "Complete" }).click();
      });
      await flush();

      expect(screen.queryByText("Casey Creator")).not.toBeInTheDocument();
    });
  },
);

describe("⛳ the client sort must match the server's (dueOn asc, createdAt asc)", () => {
  it("Codex finding: after a snooze creates a dueOn TIE, createdAt breaks it — same order the server would return", async () => {
    // r1 is due TODAY but was created LATER; r2 is due TOMORROW but was
    // created EARLIER. The server lists them dueOn-asc, so the initial
    // (and correct) order is [r1 (today), r2 (tomorrow)].
    const today = localCalendarDate();
    const tomorrow = addCalendarDays(today, 1);
    const r1 = due({
      id: "r1",
      dueOn: today,
      createdAt: "2026-08-01T20:00:00.000Z", // later
      creatorName: "Casey Creator",
    });
    const r2 = due({
      id: "r2",
      dueOn: tomorrow,
      createdAt: "2026-08-01T05:00:00.000Z", // earlier
      creatorId: "creator-2",
      creatorName: "Robin Roster",
    });
    stubDue([r1, r2]);
    render(<CreatorRemindersDueCard variant="brand" />);
    await waitFor(() =>
      expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
    );

    // Snooze r1 (today -> tomorrow). It now TIES r2 on dueOn. The server's
    // tiebreak (createdAt asc) would place r2 (earlier createdAt) BEFORE r1
    // (later createdAt) — the row order must follow, not the row's PRIOR
    // position in the array (a naive dueOn-only sort is stable and would
    // wrongly leave r1 first, since it already led on the pre-snooze array).
    const rows = () => screen.getAllByRole("link").map((a) => a.textContent);
    expect(rows()).toEqual(["Casey Creator", "Robin Roster"]);

    const row1 = screen.getByText("Casey Creator").closest("li")!;
    await act(async () => {
      within(row1).getByRole("button", { name: "Snooze" }).click();
    });
    await flush();

    expect(rows()).toEqual(["Robin Roster", "Casey Creator"]);
  });
});

describe("failure handling — a reminder is never silently lost", () => {
  it("rolls the row back and toasts when the PATCH fails", async () => {
    fetchMock.mockImplementation((url: unknown, init?: { method?: string }) => {
      if (init?.method === "PATCH") {
        return Promise.resolve({ ok: false, status: 500 });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ reminders: [due()] }),
      });
    });

    render(<CreatorRemindersDueCard variant="brand" />);
    await waitFor(() =>
      expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
    );

    await act(async () => {
      screen.getByRole("button", { name: "Complete" }).click();
    });
    await flush();

    // Restored, not lost.
    expect(screen.getByText("Casey Creator")).toBeInTheDocument();
    expect(stableToast.error).toHaveBeenCalled();
  });

  it("a COLLEAGUE'S reminder is completable too — the row is not read-only", async () => {
    // The reason this matters: the row is rendered because the ORG owns it, and
    // a reminder you can see but cannot clear would be worse than not seeing it.
    stubDue([due({ createdByName: "Morgan Manager", createdByYou: false })]);
    render(<CreatorRemindersDueCard variant="brand" />);
    await waitFor(() =>
      expect(screen.getByText("set by Morgan Manager")).toBeInTheDocument(),
    );

    const complete = screen.getByRole("button", { name: "Complete" });
    expect(complete).not.toBeDisabled();
    await act(async () => {
      complete.click();
    });
    await flush();

    const patch = fetchMock.mock.calls.find(
      (c) => (c[1] as { method?: string })?.method === "PATCH",
    );
    expect(JSON.parse((patch![1] as { body: string }).body)).toEqual({
      done: true,
    });
    expect(screen.queryByText("Casey Creator")).not.toBeInTheDocument();
  });
});

describe("*** WIDENED 2026-08-10: upcoming reminders are shown, not just due/overdue ***", () => {
  it.each(["brand", "community"] as const)(
    "a reminder due AFTER today still renders — creator name, body, and an honest future date (variant=%s)",
    async (variant) => {
      // Owner: "where am I supposed to see the reminder for students, it
      // should be on my dashboard" — he had set one for a future date and it
      // was simply absent. `dueLabel` already knew how to word a future date
      // ("Due <date>"); only the API's own query used to exclude the row.
      // A month out, computed from the REAL local day (not hardcoded), so this
      // stays true no matter when the suite runs.
      const future = addCalendarDays(localCalendarDate(), 30);
      stubDue([
        due({
          dueOn: future,
          creatorName: "Jordan Roster",
          body: "check on the new posting cadence",
        }),
      ]);
      render(<CreatorRemindersDueCard variant={variant} />);
      await waitFor(() =>
        expect(screen.getByText("Jordan Roster")).toBeInTheDocument(),
      );
      expect(
        screen.getByText("check on the new posting cadence"),
      ).toBeInTheDocument();
      expect(screen.getByText(`Due ${future}`)).toBeInTheDocument();
    },
  );
});

describe("multiple due reminders", () => {
  it("lists each one with its own creator and a count badge", async () => {
    stubDue([
      due(),
      due({
        id: "r2",
        creatorId: "creator-2",
        creatorName: "Robin Roster",
        body: "send the brief",
      }),
    ]);
    render(<CreatorRemindersDueCard variant="brand" />);
    await waitFor(() =>
      expect(screen.getByText("Casey Creator")).toBeInTheDocument(),
    );
    expect(screen.getByText("Robin Roster")).toBeInTheDocument();
    expect(screen.getByText("send the brief")).toBeInTheDocument();
    // *** BUG FIX (copy), was "2 reminders due": the badge counts due,
    // overdue, AND upcoming rows since the 2026-08-10 widening, so "due" is
    // no longer an accurate blanket label for the count. ***
    expect(screen.getByLabelText("2 reminders")).toBeInTheDocument();
  });

  it("falls back to a placeholder for a nameless creator", async () => {
    stubDue([due({ creatorName: null })]);
    render(<CreatorRemindersDueCard variant="brand" />);
    await waitFor(() =>
      expect(screen.getByText("Unknown creator")).toBeInTheDocument(),
    );
  });
});
