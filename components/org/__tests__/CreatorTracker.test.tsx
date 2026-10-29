// @vitest-environment jsdom
/**
 * Component tests for CreatorTracker — the traffic-light progress-tracker table
 * shared by the brand and community creators pages, after the owner's
 * 2026-08-14 column-order + Notes-merge redesign (see the component's own doc
 * comment). Covers, in order:
 *   - the header column order (Creator, Activity, Phase, Notes, Start date,
 *     Days since joined);
 *   - the Activity chip (ProgressLogFreshnessChip) states;
 *   - the merged Phase+light cell (both controls in ONE <td>, the light
 *     always carrying its word, never colour-only);
 *   - the Notes <details> dropdown — the merged milestone+notes surface, the
 *     data-survival guard for that merge, the portfolio-link fetch/PATCH/
 *     validation-revert flow, and the status control moved off the roster
 *     card;
 *   - Start date + the derived, never-stored "Days since joined" column,
 *     including its `daysSinceJoined` unit tests and the epoch-sentinel
 *     "missing join date" case;
 *   - inline-edit PATCH partials, optimistic rollback, read-only (view-as),
 *     and the empty-phase-list "Set up phases…" link — all preserved from
 *     the pre-redesign suite, updated for the new column shape.
 *
 * jsdom quirk (verified locally): clicking a <summary> DOES toggle its
 * <details>'s `.open` natively, but does NOT dispatch a "toggle" DOM event —
 * so `onToggle` (which lazily fires the portfolio/email GET) never fires from
 * `fireEvent.click` alone. `openNotes()` below fires both. Content inside
 * <details> is queryable via Testing Library regardless of `.open` (jsdom has
 * no layout engine to honor the UA stylesheet that hides it visually), but
 * tests still open explicitly to exercise the real click path and the lazy
 * info fetch it triggers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const { toastError, stableToast } = vi.hoisted(() => {
  const toastError = vi.fn();
  return { toastError, stableToast: { error: toastError, success: vi.fn() } };
});
vi.mock("@/lib/toast-context", () => ({ useToast: () => stableToast }));

import { CreatorTracker, daysSinceJoined } from "@/components/org/CreatorTracker";
import type { TrackerFieldsPayload, TrackerPhasePayload } from "@/lib/org/tracker";
import type { MemberStatusOption } from "@/components/org/MemberStatusPicker";
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from "@/__tests__/helpers/select-field";

vi.mock("@/components/ui/DateField", async () =>
  await import("@/__tests__/helpers/date-field-mock"),
);

const ONBOARDING: TrackerPhasePayload = { id: "p1", label: "Onboarding", sortOrder: 0 };
const RAMPING: TrackerPhasePayload = { id: "p2", label: "Ramping", sortOrder: 1 };

const STATUS_ACTIVE: MemberStatusOption = { id: "s1", label: "Active", color: "#22c55e" };
const STATUS_PAUSED: MemberStatusOption = { id: "s2", label: "Paused", color: "#f59e0b" };

const EMPTY_TRACKER: TrackerFieldsPayload = {
  light: null,
  startDate: null,
  milestone: null,
  notes: null,
  phase: null,
};

function creator(over: Record<string, unknown> = {}) {
  return {
    id: "c1",
    name: "Alice",
    email: "alice@example.com",
    image: null,
    joinedAt: "2026-01-01T00:00:00.000Z",
    tracker: EMPTY_TRACKER,
    ...over,
  };
}

interface CallLog {
  url: string;
  method: string;
  body?: Record<string, unknown>;
}

/**
 * Stub `fetch`, routed by URL (not call order) — the component hits THREE
 * distinct endpoints: the tracker PATCH, the personal-info GET (portfolio
 * link + email, lazy on first Notes-open), and that same URL's PATCH
 * (portfolio link only).
 */
function mockFetch({
  ok = true,
  responseTracker,
  infoGet = { portfolioUrl: null, email: null },
  infoPatchOk = true,
  infoPatchError = "Enter a valid http(s) link",
}: {
  /** Tracker PATCH success/failure. */
  ok?: boolean;
  responseTracker?: TrackerFieldsPayload;
  /**
   * What the info GET returns; pass null to simulate a failed GET.
   * `personalBrand` is OPTIONAL here on purpose: omitting it reproduces a
   * membership row that predates the column, which must render as an empty
   * field rather than "undefined".
   */
  infoGet?: {
    portfolioUrl: string | null;
    personalBrand?: string | null;
    email: string | null;
  } | null;
  /** Info PATCH (portfolio link) success/failure. */
  infoPatchOk?: boolean;
  infoPatchError?: string;
} = {}): CallLog[] {
  const calls: CallLog[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });

      if (url.includes("/tracker")) {
        return {
          ok,
          status: ok ? 200 : 404,
          json: async () =>
            ok
              ? { tracker: responseTracker ?? { ...EMPTY_TRACKER, ...body } }
              : { error: "nope" },
        };
      }

      if (url.includes("/info")) {
        if (method === "GET") {
          if (infoGet === null) {
            return { ok: false, status: 404, json: async () => ({}) };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              info: {
                portfolioUrl: infoGet.portfolioUrl,
                personalBrand: infoGet.personalBrand ?? null,
              },
              email: infoGet.email,
            }),
          };
        }
        // PATCH — portfolio link only.
        return {
          ok: infoPatchOk,
          status: infoPatchOk ? 200 : 400,
          json: async () => (infoPatchOk ? {} : { error: infoPatchError }),
        };
      }

      throw new Error(`mockFetch: unexpected URL ${url}`);
    }),
  );
  return calls;
}

/**
 * Click a row's Notes summary open — firing both the native click (which
 * toggles `.open`) and the "toggle" event jsdom doesn't dispatch on its own,
 * so the component's `onToggle` (the lazy info GET) fires exactly as it
 * would from a real user click.
 */
function openNotes(displayName: string): HTMLDetailsElement {
  const row = screen.getByText(displayName).closest("tr")!;
  const details = row.querySelector("details") as HTMLDetailsElement;
  const summary = details.querySelector("summary")!;
  fireEvent.click(summary);
  fireEvent(details, new Event("toggle"));
  return details;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("CreatorTracker · header column order", () => {
  it("renders exactly Creator, Activity, Phase, Notes, Start date, Days since joined in that order", () => {
    mockFetch();
    render(
      <CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[ONBOARDING]} />,
    );
    const headers = screen.getAllByRole("columnheader").map((th) => th.textContent);
    expect(headers).toEqual([
      "Creator",
      "Activity",
      "Phase",
      "Notes",
      "Start date",
      "Days since joined",
    ]);
  });
});

describe("CreatorTracker · render", () => {
  it("renders one row per creator", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[
          creator({ id: "c1", name: "Alice" }),
          creator({ id: "c2", name: "Bob", email: "bob@example.com" }),
        ]}
        phaseOptions={[ONBOARDING]}
      />,
    );
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();
    expect(document.querySelectorAll("tbody tr").length).toBe(2);
  });

  it("renders the light/phase selects, the date input, and — once Notes is open — the milestone/notes inputs", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[
          creator({
            tracker: {
              light: "GREEN",
              startDate: "2026-07-01T00:00:00.000Z",
              milestone: "Ship v1",
              notes: "All good",
              phase: ONBOARDING,
            },
          }),
        ]}
        phaseOptions={[ONBOARDING, RAMPING]}
      />,
    );

    // GREEN's label. The phase and light are the standard dropdown (owner
    // 2026-10-29), so the closed trigger shows the picked option's label.
    expect(selectedText(screen.getByLabelText(/tracker light for alice/i))).toBe("On track");
    expect(
      (screen.getByLabelText(/start date for alice/i) as HTMLInputElement).value,
    ).toBe("2026-07-01");
    const phase = screen.getByLabelText(/set phase for alice/i);
    expect(selectedText(phase)).toBe("Onboarding"); // p1
    const phaseItems = openOptions(phase);
    expect(phaseItems.map((o) => o.textContent)).toEqual([
      "No phase",
      "Onboarding",
      "Ramping",
    ]);
    expect(
      phaseItems.find((o) => o.getAttribute("data-state") === "checked")?.textContent,
    ).toBe("Onboarding");
    closeOptions();

    openNotes("Alice");
    expect(
      (screen.getByLabelText(/milestone for alice/i) as HTMLInputElement).value,
    ).toBe("Ship v1");
    expect(
      (screen.getByLabelText(/notes for alice/i) as HTMLTextAreaElement).value,
    ).toBe("All good");
  });
});

describe("CreatorTracker · Phase + light merged cell", () => {
  it("renders the phase select and the light select in the SAME cell, the light carrying its word (not colour-only)", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[
          creator({ tracker: { ...EMPTY_TRACKER, light: "YELLOW", phase: ONBOARDING } }),
        ]}
        phaseOptions={[ONBOARDING, RAMPING]}
      />,
    );
    const phaseSelect = screen.getByLabelText(/set phase for alice/i);
    const cell = phaseSelect.closest("td")!;
    const lightSelect = within(cell).getByLabelText(/set tracker light for alice/i);
    expect(selectedText(lightSelect)).toBe("At risk"); // YELLOW
    expect(openOptions(lightSelect).map((o) => o.textContent)).toEqual([
      "No light",
      "On track",
      "At risk",
      "Blocked",
    ]);
  });

  it("with zero phaseOptions and not read-only, shows the 'Set up phases…' link in that same cell", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator()]}
        phaseOptions={[]}
        settingsHref="/settings"
      />,
    );
    expect(screen.queryByLabelText(/set phase for alice/i)).toBeNull();
    const link = screen.getByRole("link", { name: /set up phases/i }) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/settings");
    // Still in the phase/light cell — the light select is a sibling of the link.
    const cell = link.closest("td")!;
    expect(within(cell).getByLabelText(/set tracker light for alice/i)).toBeTruthy();
  });

  it("read-only: renders the phase label and the light word (with dot) in the same cell", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        readOnly
        creators={[
          creator({ tracker: { ...EMPTY_TRACKER, light: "RED", phase: ONBOARDING } }),
        ]}
        phaseOptions={[ONBOARDING]}
      />,
    );
    const row = screen.getByText("Alice").closest("tr")!;
    const cell = within(row).getByText("Onboarding").closest("td")!;
    expect(within(cell).getByText(/blocked/i)).toBeTruthy();
  });
});

describe("CreatorTracker · Activity column (ProgressLogFreshnessChip)", () => {
  it("renders nothing for a null latestEntry", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ latestEntry: null })]}
        phaseOptions={[]}
      />,
    );
    const row = screen.getByText("Alice").closest("tr")!;
    const activityCell = row.querySelectorAll("td")[1];
    expect(activityCell.textContent).toBe("");
  });

  it('renders "Logged today" for a same-day entry', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-15T12:00:00.000Z"));
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[
          creator({
            latestEntry: {
              authorRole: "MEMBER",
              entryDate: "2026-08-15T00:00:00.000Z",
              bodyPreview: "hi",
            },
          }),
        ]}
        phaseOptions={[]}
      />,
    );
    expect(screen.getByText("Logged today")).toBeTruthy();
  });

  it('renders "Last update Nd ago" for an older entry', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-15T12:00:00.000Z"));
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[
          creator({
            latestEntry: {
              authorRole: "MEMBER",
              entryDate: "2026-08-10T00:00:00.000Z",
              bodyPreview: "hi",
            },
          }),
        ]}
        phaseOptions={[]}
      />,
    );
    expect(screen.getByText("Last update 5d ago")).toBeTruthy();
  });
});

describe("daysSinceJoined", () => {
  const NOW = Date.parse("2026-08-15T12:00:00.000Z");

  it("returns the exact whole-day count for a known past date", () => {
    expect(daysSinceJoined("2026-08-01T00:00:00.000Z", NOW)).toBe(14);
  });

  it("returns null for a null iso", () => {
    expect(daysSinceJoined(null, NOW)).toBeNull();
  });

  it("returns null for an undefined iso", () => {
    expect(daysSinceJoined(undefined, NOW)).toBeNull();
  });

  it("returns null for an empty-string iso", () => {
    expect(daysSinceJoined("", NOW)).toBeNull();
  });

  it("returns null for an unparseable iso", () => {
    expect(daysSinceJoined("not-a-date", NOW)).toBeNull();
  });

  it("clamps a future date to 0", () => {
    expect(daysSinceJoined("2026-09-01T00:00:00.000Z", NOW)).toBe(0);
  });

  it("returns 0 for a same-day join", () => {
    expect(daysSinceJoined("2026-08-15T00:00:00.000Z", NOW)).toBe(0);
  });

  it("treats the Unix-epoch sentinel (the roster's degraded-row marker) as no join date", () => {
    expect(daysSinceJoined("1970-01-01T00:00:00.000Z", NOW)).toBeNull();
  });

  it("treats new Date(0).toISOString() — exactly what toIso() emits for a degraded row — as no join date", () => {
    expect(daysSinceJoined(new Date(0).toISOString(), NOW)).toBeNull();
  });
});

describe("CreatorTracker · Days since joined cell", () => {
  it("shows the derived day count for a real joinedAt", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-15T00:00:00.000Z"));
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ joinedAt: "2026-08-01T00:00:00.000Z" })]}
        phaseOptions={[]}
      />,
    );
    const row = screen.getByText("Alice").closest("tr")!;
    const daysCell = row.querySelectorAll("td")[5];
    expect(daysCell.textContent).toBe("14");
  });

  it("shows a dash — never '0' — for a null joinedAt, in a text-themed-dim span", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ joinedAt: null })]}
        phaseOptions={[]}
      />,
    );
    const row = screen.getByText("Alice").closest("tr")!;
    const daysCell = row.querySelectorAll("td")[5] as HTMLElement;
    const dash = within(daysCell).getByText("—");
    expect(dash.tagName).toBe("SPAN");
    expect(dash.className).toContain("text-themed-dim");
    expect(daysCell.textContent).not.toBe("0");
  });

  it("shows a dash for the epoch sentinel toIso() emits for a degraded row, not ~20,700 days", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ joinedAt: "1970-01-01T00:00:00.000Z" })]}
        phaseOptions={[]}
      />,
    );
    const row = screen.getByText("Alice").closest("tr")!;
    const daysCell = row.querySelectorAll("td")[5];
    expect(daysCell.textContent).toBe("—");
  });
});

describe("CreatorTracker · inline edits PATCH partials", () => {
  it("changing the light PATCHes { light } to the tracker endpoint", async () => {
    const calls = mockFetch();
    render(
      <CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[ONBOARDING]} />,
    );
    await pickOption(screen.getByLabelText(/tracker light for alice/i), "Blocked"); // RED
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/org/members/c1/tracker?orgKind=brand");
    expect(calls[0].body).toEqual({ light: "RED" });
  });

  it("changing the phase PATCHes { phaseId } (community-scoped)", async () => {
    const calls = mockFetch();
    render(
      <CreatorTracker
        orgKind="community"
        creators={[creator()]}
        phaseOptions={[ONBOARDING, RAMPING]}
      />,
    );
    await pickOption(screen.getByLabelText(/set phase for alice/i), "Ramping"); // p2
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/org/members/c1/tracker?orgKind=community");
    expect(calls[0].body).toEqual({ phaseId: "p2" });
  });

  it("clearing the phase PATCHes { phaseId: null }", async () => {
    const calls = mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ tracker: { ...EMPTY_TRACKER, phase: ONBOARDING } })]}
        phaseOptions={[ONBOARDING]}
      />,
    );
    await pickOption(screen.getByLabelText(/set phase for alice/i), "No phase");
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ phaseId: null });
  });

  it("clearing the light PATCHes { light: null }, never the empty string", async () => {
    const calls = mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ tracker: { ...EMPTY_TRACKER, light: "GREEN" } })]}
        phaseOptions={[ONBOARDING]}
      />,
    );
    await pickOption(screen.getByLabelText(/tracker light for alice/i), "No light");
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ light: null });
  });

  it("a phase id missing from phaseOptions keeps its own label, not a blank trigger or 'No phase'", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[
          creator({
            tracker: { ...EMPTY_TRACKER, phase: { id: "gone", label: "Deleted", sortOrder: 9 } },
          }),
        ]}
        phaseOptions={[ONBOARDING]}
      />,
    );
    expect(selectedText(screen.getByLabelText(/set phase for alice/i))).toBe("Deleted");
  });

  it("the start date PATCHes { startDate } on change and clears to null when emptied", async () => {
    const calls = mockFetch();
    render(<CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />);
    const date = screen.getByLabelText(/start date for alice/i);
    fireEvent.change(date, { target: { value: "2026-07-22" } });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ startDate: "2026-07-22" });

    fireEvent.change(date, { target: { value: "" } });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body).toEqual({ startDate: null });
  });

  it("the milestone PATCHes { milestone: trimmed } on blur, and not when unchanged — after opening Notes", async () => {
    const calls = mockFetch();
    render(<CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />);
    openNotes("Alice");
    const input = screen.getByLabelText(/milestone for alice/i);

    // Blur with no change → no tracker PATCH.
    fireEvent.blur(input);
    expect(calls.filter((c) => c.url.includes("/tracker"))).toHaveLength(0);

    fireEvent.change(input, { target: { value: "  Hit 10 videos  " } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes("/tracker"))).toBe(true),
    );
    const trackerCall = calls.find((c) => c.url.includes("/tracker"))!;
    expect(trackerCall.body).toEqual({ milestone: "Hit 10 videos" });
  });

  it("the notes PATCH clears to null when emptied on blur — after opening Notes", async () => {
    const calls = mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ tracker: { ...EMPTY_TRACKER, notes: "old" } })]}
        phaseOptions={[]}
      />,
    );
    openNotes("Alice");
    const notes = screen.getByLabelText(/notes for alice/i);
    fireEvent.change(notes, { target: { value: "   " } });
    fireEvent.blur(notes);
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes("/tracker"))).toBe(true),
    );
    const trackerCall = calls.find((c) => c.url.includes("/tracker"))!;
    expect(trackerCall.body).toEqual({ notes: null });
  });
});

describe("CreatorTracker · Notes merge preserves both milestone and notes", () => {
  it("shows BOTH milestone and notes once opened, and editing one PATCHes only its own key, leaving the other untouched in the DOM", async () => {
    const calls = mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[
          creator({
            tracker: {
              ...EMPTY_TRACKER,
              milestone: "Hit 10 videos",
              notes: "Waiting on assets",
            },
          }),
        ]}
        phaseOptions={[]}
      />,
    );
    openNotes("Alice");
    const milestoneInput = screen.getByLabelText(/milestone for alice/i) as HTMLInputElement;
    const notesInput = screen.getByLabelText(/notes for alice/i) as HTMLTextAreaElement;
    expect(milestoneInput.value).toBe("Hit 10 videos");
    expect(notesInput.value).toBe("Waiting on assets");

    fireEvent.change(milestoneInput, { target: { value: "New milestone" } });
    fireEvent.blur(milestoneInput);
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes("/tracker"))).toBe(true),
    );
    const trackerCall = calls.find((c) => c.url.includes("/tracker"))!;
    expect(trackerCall.body).toEqual({ milestone: "New milestone" });
    // The bottleneck notes field is untouched — the merge didn't lose it.
    expect(notesInput.value).toBe("Waiting on assets");
  });
});

describe("CreatorTracker · status in the Notes dropdown", () => {
  it("renders the pill + dropdown from statusOptions; changing it calls onStatusChange(creatorId, statusId)", async () => {
    const onStatusChange = vi.fn();
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ status: STATUS_ACTIVE })]}
        phaseOptions={[]}
        statusOptions={[STATUS_ACTIVE, STATUS_PAUSED]}
        onStatusChange={onStatusChange}
      />,
    );
    openNotes("Alice");
    expect(screen.getByTitle("Active")).toBeTruthy(); // the pill
    const select = screen.getByLabelText(/set status for alice/i);
    expect(selectedText(select)).toBe("Active"); // s1
    await pickOption(select, "Paused"); // s2
    expect(onStatusChange).toHaveBeenCalledWith("c1", "s2");
  });

  it('selecting "No status" passes null', async () => {
    const onStatusChange = vi.fn();
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ status: STATUS_ACTIVE })]}
        phaseOptions={[]}
        statusOptions={[STATUS_ACTIVE, STATUS_PAUSED]}
        onStatusChange={onStatusChange}
      />,
    );
    openNotes("Alice");
    const select = screen.getByLabelText(/set status for alice/i);
    await pickOption(select, "No status");
    expect(onStatusChange).toHaveBeenCalledWith("c1", null);
  });

  it("a status id missing from statusOptions keeps its own pill, not a blank one or 'No status'", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ status: { id: "gone", label: "Deleted", color: "#000000" } })]}
        phaseOptions={[]}
        statusOptions={[STATUS_ACTIVE, STATUS_PAUSED]}
        onStatusChange={vi.fn()}
      />,
    );
    openNotes("Alice");
    expect(selectedText(screen.getByLabelText(/set status for alice/i))).toBe("Deleted");
  });

  it("renders pill-only with no dropdown when onStatusChange is omitted", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ status: STATUS_ACTIVE })]}
        phaseOptions={[]}
        statusOptions={[STATUS_ACTIVE, STATUS_PAUSED]}
      />,
    );
    openNotes("Alice");
    expect(screen.queryByLabelText(/set status for alice/i)).toBeNull();
    expect(screen.getByText("Active")).toBeTruthy();
  });

  it("renders pill-only with no dropdown when readOnly", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        readOnly
        creators={[creator({ status: STATUS_ACTIVE })]}
        phaseOptions={[]}
        statusOptions={[STATUS_ACTIVE, STATUS_PAUSED]}
        onStatusChange={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText(/set status for alice/i)).toBeNull();
    expect(screen.getByText("Active")).toBeTruthy();
  });

  it("shows a 'Set up statuses…' link when statusOptions is empty", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator()]}
        phaseOptions={[]}
        statusOptions={[]}
        onStatusChange={vi.fn()}
      />,
    );
    openNotes("Alice");
    const link = screen.getByRole("link", { name: /set up statuses/i }) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/settings");
  });
});

describe("CreatorTracker · portfolio link (Notes dropdown)", () => {
  it("populates the input from the info GET on first open", async () => {
    mockFetch({
      infoGet: { portfolioUrl: "https://old.example.com", email: "alice@example.com" },
    });
    render(<CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />);
    openNotes("Alice");
    await waitFor(() => {
      const input = screen.getByLabelText(/portfolio link for alice/i) as HTMLInputElement;
      expect(input.value).toBe("https://old.example.com");
    });
  });

  it("shows the server's rejection reason and reverts the input on a failed PATCH — junk is never kept or sent again", async () => {
    const calls = mockFetch({
      infoGet: { portfolioUrl: "https://old.example.com", email: "alice@example.com" },
      infoPatchOk: false,
      infoPatchError: "Enter a valid http(s) link",
    });
    render(<CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />);
    openNotes("Alice");
    const input = (await screen.findByLabelText(
      /portfolio link for alice/i,
    )) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe("https://old.example.com"));

    fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
    fireEvent.blur(input);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Enter a valid http(s) link");
    expect(input.value).toBe("https://old.example.com");

    const infoPatchCalls = calls.filter(
      (c) => c.method === "PATCH" && c.url.includes("/info"),
    );
    expect(infoPatchCalls).toHaveLength(1);
    expect(infoPatchCalls[0].body).toEqual({ portfolioUrl: "javascript:alert(1)" });
  });
});

describe("CreatorTracker · personal brand (Notes dropdown)", () => {
  it("populates the input from the info GET on first open", async () => {
    mockFetch({
      infoGet: {
        portfolioUrl: null,
        personalBrand: "Wander & Co.",
        email: "alice@example.com",
      },
    });
    render(<CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />);
    openNotes("Alice");
    await waitFor(() => {
      const input = screen.getByLabelText(
        /personal brand for alice/i,
      ) as HTMLInputElement;
      expect(input.value).toBe("Wander & Co.");
    });
  });

  it("renders an EMPTY field (not 'undefined' or 'null') for a row that predates the column", async () => {
    // The info GET omits personalBrand entirely, exactly as an old membership
    // row would read before the migration is applied.
    mockFetch({ infoGet: { portfolioUrl: null, email: "alice@example.com" } });
    render(<CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />);
    openNotes("Alice");
    const input = (await screen.findByLabelText(
      /personal brand for alice/i,
    )) as HTMLInputElement;
    await waitFor(() =>
      expect(
        screen.getByLabelText(/portfolio link for alice/i),
      ).toBeTruthy(),
    );
    expect(input.value).toBe("");
  });

  it("PATCHes the new value on blur, and only that field", async () => {
    const calls = mockFetch({
      infoGet: {
        portfolioUrl: "https://old.example.com",
        personalBrand: null,
        email: "alice@example.com",
      },
    });
    render(<CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />);
    openNotes("Alice");
    const input = (await screen.findByLabelText(
      /personal brand for alice/i,
    )) as HTMLInputElement;

    fireEvent.change(input, { target: { value: "  Wander & Co.  " } });
    fireEvent.blur(input);

    await waitFor(() => {
      const patches = calls.filter(
        (c) => c.method === "PATCH" && c.url.includes("/info"),
      );
      expect(patches).toHaveLength(1);
      // Trimmed client-side, and the portfolio link is NOT resent alongside it.
      expect(patches[0].body).toEqual({ personalBrand: "Wander & Co." });
    });
  });

  it("does not PATCH when the value is unchanged", async () => {
    const calls = mockFetch({
      infoGet: {
        portfolioUrl: null,
        personalBrand: "Wander & Co.",
        email: "alice@example.com",
      },
    });
    render(<CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />);
    openNotes("Alice");
    const input = (await screen.findByLabelText(
      /personal brand for alice/i,
    )) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe("Wander & Co."));

    fireEvent.blur(input);
    expect(
      calls.filter((c) => c.method === "PATCH" && c.url.includes("/info")),
    ).toHaveLength(0);
  });

  it("shows the server's rejection reason and reverts the input on a rejected value", async () => {
    mockFetch({
      infoGet: {
        portfolioUrl: null,
        personalBrand: "Wander & Co.",
        email: "alice@example.com",
      },
      infoPatchOk: false,
      infoPatchError: "Personal brand must be 200 characters or fewer",
    });
    render(<CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />);
    openNotes("Alice");
    const input = (await screen.findByLabelText(
      /personal brand for alice/i,
    )) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe("Wander & Co."));

    fireEvent.change(input, { target: { value: "x".repeat(201) } });
    fireEvent.blur(input);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Personal brand must be 200 characters or fewer",
    );
    // Rolled back to the stored value — a rejected brand is never left in the box.
    expect(input.value).toBe("Wander & Co.");
  });

  it("bounds the input client-side so the common case never reaches the server", async () => {
    mockFetch({ infoGet: { portfolioUrl: null, email: "alice@example.com" } });
    render(<CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />);
    openNotes("Alice");
    const input = (await screen.findByLabelText(
      /personal brand for alice/i,
    )) as HTMLInputElement;
    expect(input.getAttribute("maxLength")).toBe("200");
  });

  it("is read-only under view-as: static text, no input", async () => {
    mockFetch({
      infoGet: {
        portfolioUrl: null,
        personalBrand: "Wander & Co.",
        email: "alice@example.com",
      },
    });
    render(
      <CreatorTracker
        orgKind="brand"
        readOnly
        creators={[creator()]}
        phaseOptions={[]}
      />,
    );
    openNotes("Alice");
    expect(screen.queryByLabelText(/personal brand for alice/i)).toBeNull();
    expect(await screen.findByText("Wander & Co.")).toBeTruthy();
  });
});

describe("CreatorTracker · optimistic rollback", () => {
  it("rolls the light select back and toasts when the PATCH fails", async () => {
    mockFetch({ ok: false });
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ tracker: { ...EMPTY_TRACKER, light: "GREEN" } })]}
        phaseOptions={[ONBOARDING]}
      />,
    );
    const select = screen.getByLabelText(/tracker light for alice/i);
    await pickOption(select, "Blocked"); // RED

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    // Rolled back to the original GREEN.
    expect(selectedText(select)).toBe("On track");
  });
});

describe("CreatorTracker · read-only (view-as)", () => {
  it("shows static values and NO editable controls", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        readOnly
        creators={[
          creator({
            tracker: {
              light: "YELLOW",
              startDate: "2026-07-01T00:00:00.000Z",
              milestone: "Ship v1",
              notes: "note",
              phase: ONBOARDING,
            },
            joinedAt: "2026-07-01T00:00:00.000Z",
            status: STATUS_ACTIVE,
          }),
        ]}
        phaseOptions={[ONBOARDING, RAMPING]}
      />,
    );
    expect(screen.queryByLabelText(/tracker light for alice/i)).toBeNull();
    expect(screen.queryByLabelText(/set phase for alice/i)).toBeNull();
    expect(screen.queryByLabelText(/milestone for alice/i)).toBeNull();
    expect(screen.queryByLabelText(/notes for alice/i)).toBeNull();
    expect(screen.queryByLabelText(/portfolio link for alice/i)).toBeNull();
    expect(screen.queryByLabelText(/set status for alice/i)).toBeNull();

    const row = screen.getByText("Alice").closest("tr")!;
    // The phase, light, milestone and notes still render as static text. The
    // summary shows the same value it opens to reveal, so it can appear
    // twice in the DOM (jsdom renders <details> children regardless of
    // `.open`) — assert presence, not uniqueness.
    expect(within(row).getByText("Onboarding")).toBeTruthy();
    expect(within(row).getByText(/at risk/i)).toBeTruthy();
    expect(within(row).getAllByText("Ship v1").length).toBeGreaterThan(0);
    expect(within(row).getAllByText("note").length).toBeGreaterThan(0);
    expect(within(row).getByTitle("Active")).toBeTruthy(); // the status pill
    // Start date still renders as static text.
    expect(within(row).getByText("2026-07-01")).toBeTruthy();
  });
});

describe("CreatorTracker · empty phase state", () => {
  it("shows a 'Set up phases…' settings link instead of a phase dropdown", () => {
    mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator()]}
        phaseOptions={[]}
        settingsHref="/settings"
      />,
    );
    expect(screen.queryByLabelText(/set phase for alice/i)).toBeNull();
    const link = screen.getByRole("link", { name: /set up phases/i }) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/settings");
  });
});
