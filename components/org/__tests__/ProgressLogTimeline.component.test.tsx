// @vitest-environment jsdom
/**
 * Component tests for ProgressLogTimeline — the leader-facing daily-progress
 * journal mounted on both creator profile pages (brand + community). Covers
 * render (author badges, empty state), the leader composer (hidden under
 * readOnly), and the moderation delete affordance.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";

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

describe("ProgressLogTimeline · scroll cue", () => {
  // jsdom has no layout: give the list a 1843px body in a 384px box, the
  // measured S2 case (30 check-ins), so the overflow test is real arithmetic.
  function fakeBox(el: HTMLElement, scrollHeight: number, clientHeight: number) {
    Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
    Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
  }

  it("fades the list's bottom edge while more entries sit below, and drops it at the end", async () => {
    mockFetch(Array.from({ length: 30 }, (_, i) => entry({ id: `e${i}`, body: `Update ${i}` })));
    const { container } = render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await screen.findByText("Update 29");
    const list = container.querySelector(".max-h-\\[24rem\\]") as HTMLElement;
    expect(list.hasAttribute("data-more-below")).toBe(false);

    fakeBox(list, 1843, 384);
    fireEvent.scroll(list);
    expect(list).toHaveAttribute("data-more-below", "true");
    expect(list.style.maskImage || list.style.getPropertyValue("-webkit-mask-image")).toMatch(/linear-gradient/);

    list.scrollTop = 1843 - 384;
    fireEvent.scroll(list);
    expect(list.hasAttribute("data-more-below")).toBe(false);
    expect(list.style.maskImage).toBe("");
  });

  // 2026-10-25 (review leftover f): measured on scroll alone, the fade went
  // stale whenever the box or its rows resized without a scroll (rows loading,
  // the equal-height notes row stretching the box, a window resize).
  it("re-measures when the box or its rows resize, with no scroll event", async () => {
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
    const resize = () =>
      act(() => {
        for (const o of observers) o.cb([], o as unknown as ResizeObserver);
      });

    mockFetch(Array.from({ length: 30 }, (_, i) => entry({ id: `e${i}`, body: `Update ${i}` })));
    const { container } = render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await screen.findByText("Update 29");
    const list = container.querySelector(".max-h-\\[24rem\\]") as HTMLElement;
    // The box itself and the rows list are both observed.
    const observed = observers.flatMap((o) => o.targets);
    expect(observed).toContain(list);
    expect(observed).toContain(list.querySelector("ul"));

    fakeBox(list, 1843, 384);
    resize();
    expect(list).toHaveAttribute("data-more-below", "true");

    // The row stretched the box past its content: no fade, still no scroll.
    fakeBox(list, 300, 384);
    resize();
    expect(list.hasAttribute("data-more-below")).toBe(false);
  });
});

describe("ProgressLogTimeline · render", () => {
  it("shows the empty state when there are no entries", async () => {
    mockFetch([]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() =>
      expect(screen.getByText("No updates yet.")).toBeInTheDocument(),
    );
  });

  it("has no helper sentence under the heading (owner: no helper sentences)", async () => {
    mockFetch([]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() =>
      expect(screen.getByText("No updates yet.")).toBeInTheDocument(),
    );
    expect(screen.queryByText(/a dated journal/i)).not.toBeInTheDocument();
  });

  it("fills its grid cell and scrolls the list inside max-h-[24rem] (equal-height notes row)", async () => {
    mockFetch([entry()]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() => expect(screen.getByText("Casey Creator")).toBeInTheDocument());
    const card = screen.getByTestId("progress-log-card");
    expect(card.className).toMatch(/\bh-full\b/);
    expect(card.className).toMatch(/\bflex-col\b/);
    const scroller = screen.getByRole("list").parentElement!;
    expect(scroller.className).toContain("max-h-[24rem]");
    expect(scroller.className).toMatch(/\boverflow-y-auto\b/);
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
      expect(
        screen.getByPlaceholderText(/private note to your team/i),
      ).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByPlaceholderText(/private note to your team/i), {
      target: { value: "Great check-in" },
    });
    fireEvent.click(screen.getByRole("button", { name: /post/i }));
    await waitFor(() =>
      expect(screen.getByText("Great check-in")).toBeInTheDocument(),
    );
  });

  it("is a one-line composer (rows=1, no drag handle)", async () => {
    // The growth itself is CSS `field-sizing: content`, which jsdom drops, so
    // it is proven in the browser captures, not here.
    mockFetch([]);
    render(<ProgressLogTimeline orgKind="brand" creatorId="c1" />);
    const box = await screen.findByPlaceholderText(/private note to your team/i);
    expect(box).toHaveAttribute("rows", "1");
    expect(box.className).toMatch(/\bresize-none\b/);
  });

  it("shows the character counter only within 200 characters of the 2000 cap", async () => {
    mockFetch([]);
    render(<ProgressLogTimeline orgKind="brand" creatorId="c1" />);
    const box = await screen.findByPlaceholderText(/private note to your team/i);
    expect(screen.queryByText(/\/2000$/)).not.toBeInTheDocument();
    fireEvent.change(box, { target: { value: "x".repeat(1799) } });
    expect(screen.queryByText(/\/2000$/)).not.toBeInTheDocument();
    fireEvent.change(box, { target: { value: "x".repeat(1800) } });
    expect(screen.getByText("1800/2000")).toBeInTheDocument();
  });

  it("is hidden entirely under readOnly (view-as)", async () => {
    mockFetch([entry()]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" readOnly />);
    await waitFor(() => expect(screen.getByText("Casey Creator")).toBeInTheDocument());
    expect(
      screen.queryByPlaceholderText(/private note to your team/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^post$/i })).not.toBeInTheDocument();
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
    // 2026-10-23: the separate line under the box became the placeholder (no
    // helper sentences), and the accessible name carries it for a screen
    // reader, which a placeholder alone does not reliably do.
    mockFetch([]);
    render(<ProgressLogTimeline orgKind="community" creatorId="c1" />);
    await waitFor(() =>
      expect(
        screen.getByPlaceholderText("Private note to your team…"),
      ).toBeInTheDocument(),
    );
    expect(
      screen.getByRole("textbox", { name: /private to your team/i }),
    ).toBeInTheDocument();
    // The old standalone line is gone, not duplicated beside the placeholder.
    expect(
      screen.queryByText(/notes posted here are private to your team/i),
    ).not.toBeInTheDocument();
  });

  it("*** never claims a note is visible to the creator — that copy WAS the bug ***", async () => {
    mockFetch([]);
    render(<ProgressLogTimeline orgKind="brand" creatorId="c1" />);
    await waitFor(() =>
      expect(
        screen.getByPlaceholderText("Private note to your team…"),
      ).toBeInTheDocument(),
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
    expect(
      screen.queryByPlaceholderText("Private note to your team…"),
    ).not.toBeInTheDocument();
  });
});
