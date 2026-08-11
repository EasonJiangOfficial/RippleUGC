// @vitest-environment jsdom
/**
 * Component tests for CreatorTracker — the traffic-light progress-tracker table
 * shared by the brand and community creators pages. Self-contained like the
 * settings cards: it owns the PATCH to /api/org/members/[creatorId]/tracker plus
 * the optimistic update + rollback + toast. Covers render, inline edits
 * (light/phase selects, date input, milestone/notes text on blur), optimistic
 * rollback on a failed PATCH, the read-only (view-as) mode, and the empty-phase
 * "Set up phases…" state.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const { toastError, stableToast } = vi.hoisted(() => {
  const toastError = vi.fn();
  return { toastError, stableToast: { error: toastError, success: vi.fn() } };
});
vi.mock("@/lib/toast-context", () => ({ useToast: () => stableToast }));

import { CreatorTracker } from "@/components/org/CreatorTracker";
import type { TrackerFieldsPayload, TrackerPhasePayload } from "@/lib/org/tracker";

const ONBOARDING: TrackerPhasePayload = { id: "p1", label: "Onboarding", sortOrder: 0 };
const RAMPING: TrackerPhasePayload = { id: "p2", label: "Ramping", sortOrder: 1 };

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

interface PatchCall {
  url: string;
  body: Record<string, unknown>;
}

/** Stub fetch for the tracker PATCH; echoes the merged tracker back by default. */
function mockFetch({
  ok = true,
  responseTracker,
}: { ok?: boolean; responseTracker?: TrackerFieldsPayload } = {}): PatchCall[] {
  const calls: PatchCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, body });
      return {
        ok,
        status: ok ? 200 : 404,
        json: async () =>
          ok
            ? { tracker: responseTracker ?? { ...EMPTY_TRACKER, ...body } }
            : { error: "nope" },
      };
    }),
  );
  return calls;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("CreatorTracker · render", () => {
  it("renders a row per creator with the light/phase selects, date + text inputs", () => {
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

    expect(screen.getByText("Alice")).toBeTruthy();
    expect(
      (screen.getByLabelText(/tracker light for alice/i) as HTMLSelectElement).value,
    ).toBe("GREEN");
    expect(
      (screen.getByLabelText(/start date for alice/i) as HTMLInputElement).value,
    ).toBe("2026-07-01");
    expect(
      (screen.getByLabelText(/milestone for alice/i) as HTMLInputElement).value,
    ).toBe("Ship v1");
    expect(
      (screen.getByLabelText(/notes for alice/i) as HTMLTextAreaElement).value,
    ).toBe("All good");
    const phase = screen.getByLabelText(/set phase for alice/i) as HTMLSelectElement;
    expect(phase.value).toBe("p1");
    expect(Array.from(phase.options).map((o) => o.textContent)).toEqual([
      "No phase",
      "Onboarding",
      "Ramping",
    ]);
  });
});

describe("CreatorTracker · inline edits PATCH partials", () => {
  it("changing the light PATCHes { light } to the tracker endpoint", async () => {
    const calls = mockFetch();
    render(
      <CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[ONBOARDING]} />,
    );
    fireEvent.change(screen.getByLabelText(/tracker light for alice/i), {
      target: { value: "RED" },
    });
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
    fireEvent.change(screen.getByLabelText(/set phase for alice/i), {
      target: { value: "p2" },
    });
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
    fireEvent.change(screen.getByLabelText(/set phase for alice/i), {
      target: { value: "" },
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ phaseId: null });
  });

  it("the start date PATCHes { startDate } on change and clears to null when emptied", async () => {
    const calls = mockFetch();
    render(
      <CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />,
    );
    const date = screen.getByLabelText(/start date for alice/i);
    fireEvent.change(date, { target: { value: "2026-07-22" } });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ startDate: "2026-07-22" });

    fireEvent.change(date, { target: { value: "" } });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body).toEqual({ startDate: null });
  });

  it("the milestone PATCHes { milestone: trimmed } on blur, and not when unchanged", async () => {
    const calls = mockFetch();
    render(
      <CreatorTracker orgKind="brand" creators={[creator()]} phaseOptions={[]} />,
    );
    const input = screen.getByLabelText(/milestone for alice/i);

    // Blur with no change → no PATCH.
    fireEvent.blur(input);
    expect(calls).toHaveLength(0);

    fireEvent.change(input, { target: { value: "  Hit 10 videos  " } });
    fireEvent.blur(input);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ milestone: "Hit 10 videos" });
  });

  it("the notes PATCH clears to null when emptied on blur", async () => {
    const calls = mockFetch();
    render(
      <CreatorTracker
        orgKind="brand"
        creators={[creator({ tracker: { ...EMPTY_TRACKER, notes: "old" } })]}
        phaseOptions={[]}
      />,
    );
    const notes = screen.getByLabelText(/notes for alice/i);
    fireEvent.change(notes, { target: { value: "   " } });
    fireEvent.blur(notes);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ notes: null });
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
    const select = screen.getByLabelText(/tracker light for alice/i) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "RED" } });

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    // Rolled back to the original GREEN.
    expect(select.value).toBe("GREEN");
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
          }),
        ]}
        phaseOptions={[ONBOARDING, RAMPING]}
      />,
    );
    expect(screen.queryByLabelText(/tracker light for alice/i)).toBeNull();
    expect(screen.queryByLabelText(/set phase for alice/i)).toBeNull();
    expect(screen.queryByLabelText(/milestone for alice/i)).toBeNull();
    // The phase + milestone still render as text.
    const row = screen.getByText("Alice").closest("tr")!;
    expect(within(row).getByText("Onboarding")).toBeTruthy();
    expect(within(row).getByText("Ship v1")).toBeTruthy();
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
