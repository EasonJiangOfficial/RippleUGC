// @vitest-environment jsdom
/**
 * Component tests for ProgressLogTimeline — the leader-facing daily-progress
 * journal mounted on both creator profile pages (brand + community). Covers
 * render (author badges, empty state), the leader composer (hidden under
 * readOnly), and the moderation delete affordance.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const { toastError, stableToast } = vi.hoisted(() => {
  const toastError = vi.fn();
  return { toastError, stableToast: { error: toastError, success: vi.fn() } };
});
vi.mock("@/lib/toast-context", () => ({ useToast: () => stableToast }));

import { ProgressLogTimeline } from "@/components/org/ProgressLogTimeline";

function entry(over: Record<string, unknown> = {}) {
  return {
    id: "e1",
    authorRole: "MEMBER",
    authorName: "Casey Creator",
    entryDate: "2026-07-22T00:00:00.000Z",
    body: "Posted 2 reels today",
    visibility: "SHARED",
    createdAt: "2026-07-22T09:00:00.000Z",
    updatedAt: "2026-07-22T09:00:00.000Z",
    editable: false,
    ...over,
  };
}

function mockFetch(entries: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "GET") {
        return { ok: true, status: 200, json: async () => ({ entries }) };
      }
      if (method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return {
          ok: true,
          status: 201,
          json: async () => ({
            entry: entry({
              id: "new-1",
              authorRole: "LEADER",
              authorName: "You",
              body: body.body,
              editable: true,
            }),
          }),
        };
      }
      if (method === "DELETE") {
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      return { ok: false, status: 404, json: async () => ({ error: "nope" }) };
    }),
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ProgressLogTimeline · render", () => {
  it("shows the empty state when there are no entries", async () => {
    mockFetch([]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() =>
      expect(
        screen.getByText(/No updates yet — nothing posted, and no notes added\./i),
      ).toBeInTheDocument(),
    );
  });

  it("renders a MEMBER entry with the member's name and a LEADER entry as 'Leader note'", async () => {
    mockFetch([
      entry({ id: "e1", authorRole: "MEMBER", authorName: "Casey Creator" }),
      entry({
        id: "e2",
        authorRole: "LEADER",
        authorName: "Other Manager",
        editable: false,
        body: "Checked in today",
      }),
    ]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() => expect(screen.getByText("Casey Creator")).toBeInTheDocument());
    expect(screen.getByText("Leader note")).toBeInTheDocument();
    expect(screen.getByText("Checked in today")).toBeInTheDocument();
  });

  it("shows 'You' for the viewing leader's own LEADER-authored entry", async () => {
    mockFetch([
      entry({ id: "e1", authorRole: "LEADER", authorName: "Me", editable: true }),
    ]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() => expect(screen.getByText("You")).toBeInTheDocument());
  });
});

describe("ProgressLogTimeline · leader composer", () => {
  it("posts a note and prepends it to the timeline", async () => {
    mockFetch([]);
    render(<ProgressLogTimeline orgKind="brand" creatorId="c1" />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/add a note/i)).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByPlaceholderText(/add a note/i), {
      target: { value: "Great check-in" },
    });
    fireEvent.click(screen.getByRole("button", { name: /post/i }));
    await waitFor(() =>
      expect(screen.getByText("Great check-in")).toBeInTheDocument(),
    );
  });

  it("is hidden entirely under readOnly (view-as)", async () => {
    mockFetch([entry()]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" readOnly />);
    await waitFor(() => expect(screen.getByText("Casey Creator")).toBeInTheDocument());
    expect(screen.queryByPlaceholderText(/add a note/i)).not.toBeInTheDocument();
  });
});

describe("ProgressLogTimeline · moderation delete", () => {
  it("shows a delete affordance on every row for a leader viewer, and removes the row on click", async () => {
    mockFetch([entry({ id: "e1" })]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() => expect(screen.getByText("Casey Creator")).toBeInTheDocument());

    const deleteBtn = screen.getByRole("button", { name: /delete entry/i });
    fireEvent.click(deleteBtn);
    await waitFor(() =>
      expect(screen.queryByText("Casey Creator")).not.toBeInTheDocument(),
    );
  });

  it("hides the delete affordance under readOnly", async () => {
    mockFetch([entry({ id: "e1" })]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" readOnly />);
    await waitFor(() => expect(screen.getByText("Casey Creator")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /delete entry/i })).not.toBeInTheDocument();
  });
});

describe("ProgressLogTimeline · visibility (owner 2026-08-09: notes must be private)", () => {
  it("badges a PRIVATE entry so a manager can see the student can't", async () => {
    mockFetch([
      entry({
        id: "p1",
        authorRole: "LEADER",
        authorName: "Manager",
        body: "chase the missed call",
        visibility: "PRIVATE",
      }),
    ]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() =>
      expect(screen.getByText("chase the missed call")).toBeInTheDocument(),
    );
    expect(screen.getByText("Private")).toBeInTheDocument();
  });

  it("does NOT badge a SHARED entry (the badge would be meaningless on every row)", async () => {
    mockFetch([entry({ id: "s1", visibility: "SHARED" })]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() =>
      expect(screen.getByText("Posted 2 reels today")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Private")).not.toBeInTheDocument();
  });

  it("*** badges a LEADER entry even when its stored visibility is legacy SHARED ***", async () => {
    // Owner, 2026-08-10: the authorRole half of CREATOR_VISIBLE_ENTRY_SCOPE was
    // added to hide leader notes ALREADY stored as SHARED (pre-fix rows), and
    // that half is explicitly RETROACTIVE — no data backfill (see
    // lib/org/__tests__/progress-log-visibility.structure.test.ts). The read
    // scope already treats every LEADER row as private regardless of the
    // stored `visibility` column. The badge must agree: keying it off
    // `visibility === "PRIVATE"` alone leaves a legacy LEADER/SHARED row
    // displayed as if it were readable by the creator, when it is not — the
    // exact "one entry says Private, the other doesn't" report.
    mockFetch([
      entry({
        id: "legacy-1",
        authorRole: "LEADER",
        authorName: "Manager",
        body: "pre-migration leader note",
        visibility: "SHARED",
        editable: false,
      }),
    ]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() =>
      expect(screen.getByText("pre-migration leader note")).toBeInTheDocument(),
    );
    expect(screen.getByText("Private")).toBeInTheDocument();
  });

  it("still SHOWS the private entry's body — a leader surface hides nothing", async () => {
    // Badged, not redacted: a manager needs to read their own private notes.
    mockFetch([entry({ id: "p1", visibility: "PRIVATE", body: "secret note" })]);
    render(<ProgressLogTimeline orgKind="brand" creatorId="c1" />);
    await waitFor(() =>
      expect(screen.getByText("secret note")).toBeInTheDocument(),
    );
  });

  it("tells the leader that notes typed HERE are private to the team", async () => {
    // Owner, 2026-08-10: "notes on brand or community side should not be
    // visible to the creator." The composer now writes PRIVATE, like Discord's
    // /note, and says so — a manager should not have to test it on a student.
    mockFetch([]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() =>
      expect(
        screen.getByText(/notes posted here are private to your team/i),
      ).toBeInTheDocument(),
    );
  });

  it("*** never claims a note is visible to the creator — that copy WAS the bug ***", async () => {
    mockFetch([]);
    render(<ProgressLogTimeline orgKind="brand" creatorId="c1" />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText("Add a note…")).toBeInTheDocument(),
    );
    expect(screen.queryByText(/visible to the creator/i)).not.toBeInTheDocument();
  });

  it("read-only View-as shows the badge but no composer hint", async () => {
    // authorRole: LEADER is deliberate — assertVisibilityForAuthorRole refuses
    // PRIVATE on a MEMBER row, so a MEMBER+PRIVATE fixture asserted nothing a
    // real payload could ever produce.
    mockFetch([entry({ id: "p1", authorRole: "LEADER", visibility: "PRIVATE" })]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" readOnly />);
    await waitFor(() => expect(screen.getByText("Private")).toBeInTheDocument());
    expect(
      screen.queryByText(/notes posted here are private to your team/i),
    ).not.toBeInTheDocument();
  });
});
