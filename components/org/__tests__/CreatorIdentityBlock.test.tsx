// @vitest-environment jsdom
/**
 * CreatorIdentityBlock — the top of both coach creator pages: identity plus the
 * "now" facts (contract E). Owner, 2026-10-23: "combine these ... understand
 * where they're at right now (with notes and updates and details and stuff)".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";
import type { CreatorNowFacts } from "@/lib/org/creator-now";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));

import {
  CreatorIdentityBlock,
  type CreatorIdentityBlockProps,
} from "@/components/org/CreatorIdentityBlock";

const DAY = 86_400_000;

/**
 * A check-in `n` days before the viewer's local today, shaped the way the
 * route sends it: a calendar date at UTC midnight. 2026-10-23 ruling (review
 * UI-7): the block counts the viewer's local days, so a raw `Date.now() - n`
 * instant no longer models the payload (it read one day off in a US evening).
 */
function checkInDaysAgo(n: number): string {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() - n)).toISOString();
}

function now(over: Partial<CreatorNowFacts> = {}): CreatorNowFacts {
  return {
    status: null,
    tracker: { light: null, startDate: null, milestone: null, notes: null, phase: null },
    dayN: 9,
    roadmap: null,
    lastCheckIn: null,
    videosLast7d: 0,
    openAlerts: [],
    ...over,
  };
}

function props(over: Partial<CreatorIdentityBlockProps> = {}): CreatorIdentityBlockProps {
  return {
    orgKind: "community",
    creatorId: "c1",
    name: "Francis Cedro",
    username: "francis.cedro",
    image: null,
    joinedAt: "2026-10-14T15:00:00.000Z",
    totalViews: 4400,
    publicProfileUrl: null,
    accounts: [{ platform: "TIKTOK", username: "francis.cedro", profileUrl: null }],
    deals: [{ id: "d1", name: "Mohammed Studies" }],
    brands: [],
    now: now(),
    readOnly: false,
    ...over,
  };
}

function installFetch(statuses: { id: string; label: string; color: string }[] = []) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
    if (url.startsWith("/api/org/member-statuses")) {
      return new Response(JSON.stringify({ statuses }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("CreatorIdentityBlock — identity", () => {
  it("shows total views once, the handle chip, the UGC deal chip and Day N with the join date on hover", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props()} />);
    expect(screen.getByRole("heading", { level: 1, name: "Francis Cedro" })).toBeInTheDocument();
    expect(screen.getAllByText("4.4K")).toHaveLength(1);
    const chips = screen.getByRole("list", { name: "Accounts and UGC deals" });
    expect(within(chips).getByText("@francis.cedro")).toBeInTheDocument();
    expect(within(chips).getAllByLabelText("TikTok")).toHaveLength(1);
    expect(within(chips).getByText("Mohammed Studies")).toBeInTheDocument();
    // Moved to the 2026-10-25 ruling (review leftovers c/d): Day N sits on
    // line 1 beside the status and phase pills, so the chip row keeps one
    // row at 1200 and never hides it in the phone's sideways scroller.
    expect(within(chips).queryByText(/^Day/)).toBeNull();
    const day = screen.getByTestId("identity-day");
    expect(day).toHaveTextContent("Day 9");
    expect(day.getAttribute("title")).toMatch(/^Joined October 14, 2026$/);
    expect(screen.getByRole("link", { name: "Back to Creators" })).toHaveAttribute(
      "href",
      "/community/creators",
    );
  });

  it("marks a lapsed account amber with Reconnect, and no other chip", () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...props({
          accounts: [
            { platform: "TIKTOK", username: "francis.cedro", needsReauth: false },
            { platform: "INSTAGRAM", username: "francis.ig", needsReauth: true },
          ],
        })}
      />,
    );
    const ig = screen.getByRole("link", { name: /francis\.ig on Instagram, needs reconnecting/ });
    expect(ig).toHaveTextContent("Reconnect");
    expect(ig.className).toContain("--color-warning");
    const tt = screen.getByRole("link", { name: /francis\.cedro on TikTok$/ });
    expect(tt).not.toHaveTextContent("Reconnect");
  });

  it("renders brand chips only when there are brands", () => {
    installFetch();
    const { rerender } = render(<CreatorIdentityBlock {...props()} />);
    expect(screen.queryByText("Acme")).not.toBeInTheDocument();
    rerender(<CreatorIdentityBlock {...props({ brands: ["Acme"] })} />);
    expect(screen.getByText("Acme")).toBeInTheDocument();
  });

  // 2026-10-25 (review leftovers c/d). jsdom has no layout, so these pin the
  // classes; the measured proof is the 1200/1440/390 harness capture (first
  // tile top < 300 under the View-as banner, identity <= 240 at 390).
  it("the chip row scrolls sideways on a phone instead of wrapping, and indents only from xl", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ brands: ["Acme"] })} />);
    const chips = screen.getByRole("list", { name: "Accounts and UGC deals" });
    expect(chips.className).toMatch(/max-sm:flex-nowrap/);
    expect(chips.className).toMatch(/max-sm:overflow-x-auto/);
    for (const li of within(chips).getAllByRole("listitem")) {
      // In the scroller a chip keeps its width (truncating at 14rem).
      expect(li.className).toMatch(/max-sm:shrink-0/);
    }
    const lines = chips.parentElement as HTMLElement;
    expect(lines.className).toMatch(/xl:pl-\[82px\]/);
    expect(lines.className).not.toMatch(/(^|\s)sm:pl-/);
  });

  it("falls back to the handle, never an email, when there is no name", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ name: null, username: "casey" })} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("@casey");
  });
});

describe("CreatorIdentityBlock — the now facts line", () => {
  it("S1: a new creator shows only the 7-day count (nothing to report is not news)", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ now: now({ videosLast7d: 2 }) })} />);
    const line = screen.getByTestId("identity-now");
    expect(line).toHaveTextContent(/^2 videos in 7d$/);
  });

  it("an active student: step, overdue, check-in, singular video, milestone, bottleneck", () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...props({
          now: now({
            roadmap: { done: 5, total: 12, overdue: 2 },
            lastCheckIn: checkInDaysAgo(1),
            videosLast7d: 1,
            tracker: {
              light: "YELLOW",
              startDate: null,
              milestone: "First 10K video",
              notes: "Hooks run long",
              phase: { id: "ph2", label: "Phase 2", sortOrder: 1 },
            },
          }),
        })}
      />,
    );
    const line = screen.getByTestId("identity-now");
    expect(line).toHaveTextContent("Step 6 of 12");
    expect(within(line).getByText("· 2 overdue")).toBeInTheDocument();
    expect(line).toHaveTextContent("Checked in 1d ago");
    expect(line).toHaveTextContent("1 video in 7d");
    expect(within(line).getByText("Next: First 10K video").closest("li")).toHaveAttribute(
      "title",
      "First 10K video",
    );
    expect(within(line).getByText("Bottleneck: Hooks run long")).toBeInTheDocument();
    // Phase and light in one chip, the light's word beside its dot.
    expect(screen.getByTestId("identity-phase")).toHaveTextContent("Phase 2 · At risk");
  });

  it("a finished roadmap says so instead of a step past the end", () => {
    installFetch();
    render(
      <CreatorIdentityBlock {...props({ now: now({ roadmap: { done: 12, total: 12, overdue: 0 } }) })} />,
    );
    expect(screen.getByTestId("identity-now")).toHaveTextContent("All 12 steps done");
    expect(screen.queryByText(/overdue/)).not.toBeInTheDocument();
  });

  it("a stale check-in (3+ days) turns amber; a fresh one does not", () => {
    installFetch();
    const { rerender } = render(
      <CreatorIdentityBlock
        {...props({ now: now({ lastCheckIn: checkInDaysAgo(4) }) })}
      />,
    );
    const stale = screen.getByText("Checked in 4d ago").closest("li")!;
    expect(stale.className).toContain("--color-warning");
    rerender(
      <CreatorIdentityBlock
        {...props({ now: now({ lastCheckIn: checkInDaysAgo(1) }) })}
      />,
    );
    expect(screen.getByText("Checked in 1d ago").closest("li")!.className).not.toContain(
      "--color-warning",
    );
  });

  // A US evening after UTC midnight: 17:25 PDT on Oct 23 is 00:25 UTC on Oct 24.
  // The newest check-in is dated Oct 22 (a calendar date, stored as UTC
  // midnight), which is YESTERDAY for the coach, the same day the log row
  // directly below prints.
  it("'Checked in Nd ago' counts the viewer's local days, not UTC days", () => {
    const tz = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-24T00:25:00.000Z"));
    try {
      installFetch();
      render(<CreatorIdentityBlock {...props({ now: now({ lastCheckIn: "2026-10-22T00:00:00.000Z" }) })} />);
      const line = screen.getByText("Checked in 1d ago").closest("li")!;
      expect(line).toHaveAttribute("title", "Last check-in October 22, 2026");
    } finally {
      vi.useRealTimers();
      process.env.TZ = tz;
    }
  });

  it("lists up to the open alerts it is given, each linking to Alerts; none when alerts are off", () => {
    installFetch();
    const { rerender } = render(
      <CreatorIdentityBlock
        {...props({
          orgKind: "brand",
          now: now({ openAlerts: [{ id: "a1", title: "Views down 41% this week" }] }),
        })}
      />,
    );
    expect(screen.getByRole("link", { name: "Views down 41% this week" })).toHaveAttribute(
      "href",
      "/brand/alerts",
    );
    rerender(<CreatorIdentityBlock {...props({ orgKind: "brand", now: now({ openAlerts: [] }) })} />);
    expect(screen.queryByRole("link", { name: /Views down/ })).not.toBeInTheDocument();
  });
});

describe("CreatorIdentityBlock — status", () => {
  const STATUSES = [
    { id: "s1", label: "Posting daily", color: "#16a34a" },
    { id: "s2", label: "Needs a call", color: "#dc2626" },
  ];

  it("View-as: pill only, no control, and no status fetch", () => {
    const calls = installFetch(STATUSES);
    render(
      <CreatorIdentityBlock {...props({ readOnly: true, now: now({ status: STATUSES[0] }) })} />,
    );
    expect(screen.getByText("Posting daily")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.includes("member-statuses"))).toBe(false);
  });

  it("adopts a different status from a fresh payload (the brand twin's silent refetch)", () => {
    installFetch(STATUSES);
    const { rerender } = render(
      <CreatorIdentityBlock {...props({ readOnly: true, now: now({ status: STATUSES[0] }) })} />,
    );
    expect(screen.getByText("Posting daily")).toBeInTheDocument();
    rerender(
      <CreatorIdentityBlock {...props({ readOnly: true, now: now({ status: STATUSES[1] }) })} />,
    );
    expect(screen.getByText("Needs a call")).toBeInTheDocument();
    expect(screen.queryByText("Posting daily")).not.toBeInTheDocument();
  });

  it("a leader changes the status through the shared picker (optimistic PATCH)", async () => {
    const calls = installFetch(STATUSES);
    render(<CreatorIdentityBlock {...props({ now: now({ status: STATUSES[0] }) })} />);
    const select = await screen.findByRole("combobox", { name: "Set status for Francis Cedro" });
    await pickOption(select, "Needs a call"); // s2
    // Optimistic: the trigger shows the new status at once. The status
    // control is the standard dropdown (owner 2026-10-29).
    expect(selectedText(select)).toBe("Needs a call");
    await waitFor(() => {
      const patch = calls.find((c) => c.method === "PATCH");
      expect(patch?.url).toBe("/api/org/members/c1/status?orgKind=community");
      expect(JSON.parse(patch!.body!)).toEqual({ statusId: "s2" });
    });
  });

  it("rolls back and toasts when the PATCH fails", async () => {
    installFetch(STATUSES);
    const base = globalThis.fetch as unknown as (i: RequestInfo | URL, n?: RequestInit) => Promise<Response>;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "PATCH"
          ? new Response(JSON.stringify({ error: "Member not found" }), { status: 404 })
          : base(input, init),
      ),
    );
    render(<CreatorIdentityBlock {...props({ now: now({ status: STATUSES[0] }) })} />);
    const select = await screen.findByRole("combobox", { name: "Set status for Francis Cedro" });
    await pickOption(select, "Needs a call"); // s2
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Member not found"));
    expect(selectedText(select)).toBe("Posting daily"); // s1
  });

  it("renders nothing for status when the org has no statuses and none is set", async () => {
    const calls = installFetch([]);
    render(<CreatorIdentityBlock {...props()} />);
    await waitFor(() => expect(calls.some((c) => c.url.includes("member-statuses"))).toBe(true));
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByText(/Set up statuses/)).not.toBeInTheDocument();
  });
});

// 2026-10-28, owner: "Allow me to add a targeted amount of posts for their
// campaigns. Allow me to change details about their campaign from my side
// since they're in my community." A chip whose deal is in `dealTerms` opens
// CreatorDealEditor; the rest stay plain spans.
describe("CreatorIdentityBlock — editing a UGC deal from its chip", () => {
  const V1 = "2026-10-27T10:00:00.000Z";
  const TERMS = [{ id: "d1", name: "Mohammed Studies", description: "Hooks first", dailyVideos: 2, updatedAt: V1 }];
  const twoDeals = { deals: [{ id: "d1", name: "Mohammed Studies" }, { id: "d2", name: "Acme Q4" }] };

  function installDealFetch(answer: (body: Record<string, unknown>) => Response) {
    const calls: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
        if (url.startsWith("/api/org/member-statuses")) return new Response(JSON.stringify({ statuses: [] }));
        if (init?.method === "PATCH") return answer(JSON.parse(String(init.body)));
        return new Response("{}", { status: 404 });
      }),
    );
    return calls;
  }

  it("an editable deal is a button, a locked deal stays a span", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ ...twoDeals, dealTerms: TERMS })} />);
    const chips = screen.getByRole("list", { name: "Accounts and UGC deals" });
    expect(within(chips).getByRole("button", { name: "Edit Mohammed Studies" })).toHaveAttribute("aria-haspopup", "dialog");
    expect(within(chips).queryByRole("button", { name: /Acme Q4/ })).toBeNull();
    expect(within(chips).getByText("Acme Q4").closest("button")).toBeNull();
  });

  it("View-as: no chip is a button and no editor can open", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ ...twoDeals, dealTerms: TERMS, readOnly: true })} />);
    expect(screen.queryByTestId("deal-chip-edit")).toBeNull();
    expect(screen.getByText("Mohammed Studies")).toBeInTheDocument();
  });

  it("the brand twin never edits, even if handed dealTerms", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ ...twoDeals, orgKind: "brand", dealTerms: TERMS })} />);
    expect(screen.queryByTestId("deal-chip-edit")).toBeNull();
  });

  it("saves only what changed with the version it opened on, then reports the saved deal", async () => {
    const saved = { ...TERMS[0], dailyVideos: 3, updatedAt: "2026-10-28T12:00:00.000Z" };
    const calls = installDealFetch(() => new Response(JSON.stringify({ deal: saved }), { status: 200 }));
    const onDealSaved = vi.fn();
    render(<CreatorIdentityBlock {...props({ ...twoDeals, dealTerms: TERMS, onDealSaved })} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Mohammed Studies" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit UGC deal" });
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Mohammed Studies");
    expect(within(dialog).getByLabelText("Description")).toHaveValue("Hooks first");
    expect(within(dialog).getByLabelText("Posts per day")).toHaveValue(2);
    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "More posts per day" }));
    expect(within(dialog).getByLabelText("Posts per day")).toHaveValue(3);
    fireEvent.click(save);
    await waitFor(() => expect(onDealSaved).toHaveBeenCalledWith(saved));
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toBe("/api/org/members/c1/deals/d1?orgKind=community");
    expect(JSON.parse(patch.body!)).toEqual({ dailyVideos: 3, expectedUpdatedAt: V1 });
    expect(toast.success).toHaveBeenCalledWith("UGC deal saved");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the stepper stays inside 1-30", async () => {
    installFetch();
    render(
      <CreatorIdentityBlock {...props({ ...twoDeals, dealTerms: [{ ...TERMS[0], dailyVideos: 30 }] })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit Mohammed Studies" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "More posts per day" })).toBeDisabled();
    const input = within(dialog).getByLabelText("Posts per day");
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.blur(input);
    expect(input).toHaveValue(1);
    expect(within(dialog).getByRole("button", { name: "Fewer posts per day" })).toBeDisabled();
  });

  it("an empty name cannot be saved", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ ...twoDeals, dealTerms: TERMS })} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Mohammed Studies" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "   " } });
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("a 409 shows the server's sentence, asks for a reload, and takes the newer version when it arrives", async () => {
    installDealFetch(
      () => new Response(JSON.stringify({ error: "This UGC deal changed since you opened it." }), { status: 409 }),
    );
    const onDealsStale = vi.fn();
    const { rerender } = render(
      <CreatorIdentityBlock {...props({ ...twoDeals, dealTerms: TERMS, onDealsStale })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit Mohammed Studies" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Mine" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This UGC deal changed since you opened it.");
    expect(onDealsStale).toHaveBeenCalledTimes(1);
    rerender(
      <CreatorIdentityBlock
        {...props({
          ...twoDeals,
          dealTerms: [{ ...TERMS[0], name: "Theirs", dailyVideos: 5, updatedAt: "2026-10-28T09:00:00.000Z" }],
          onDealsStale,
        })}
      />,
    );
    const again = screen.getByRole("dialog");
    expect(within(again).getByLabelText("Name")).toHaveValue("Theirs");
    expect(within(again).getByLabelText("Posts per day")).toHaveValue(5);
    expect(within(again).getByRole("alert")).toHaveTextContent("This UGC deal changed since you opened it.");
  });

  it("a duplicate name keeps the dialog open with the server's sentence", async () => {
    installDealFetch(
      () => new Response(JSON.stringify({ error: "A UGC deal with this name already exists" }), { status: 409 }),
    );
    render(<CreatorIdentityBlock {...props({ ...twoDeals, dealTerms: TERMS })} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Mohammed Studies" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Acme Q4" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("A UGC deal with this name already exists");
  });

  // Verifier, 2026-10-29: at 390 the row scrolls sideways and the editable chip
  // sat past its right edge, pencil unseen. The row now scrolls to show it.
  it("phone scroller: the row scrolls just far enough to show the first editable chip", () => {
    installFetch();
    const rect = (left: number, right: number) => ({ left, right, top: 0, bottom: 20, width: right - left, height: 20, x: left, y: 0, toJSON() {} }) as DOMRect;
    const sw = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(600);
    const cw = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
    const br = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === "identity-chips") return rect(0, 390);
      if (this.dataset.dealId === "d1") return rect(380, 500);
      return rect(0, 0);
    });
    try {
      render(<CreatorIdentityBlock {...props({ ...twoDeals, dealTerms: TERMS })} />);
      // 500 (chip right) - 390 (row right) = 110; jsdom's computed padding is 0.
      expect(screen.getByTestId("identity-chips").scrollLeft).toBe(110);
    } finally {
      sw.mockRestore();
      cw.mockRestore();
      br.mockRestore();
    }
  });

  it("wrapping row (no overflow): the row is never scrolled", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ ...twoDeals, dealTerms: TERMS })} />);
    expect(screen.getByTestId("identity-chips").scrollLeft).toBe(0);
  });

  it("Escape closes the editor", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ ...twoDeals, dealTerms: TERMS })} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Mohammed Studies" }));
    await screen.findByRole("dialog");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
