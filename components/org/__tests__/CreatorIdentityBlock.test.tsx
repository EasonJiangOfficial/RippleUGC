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
import { activeDeal, brandDeal, coachDeal } from "./coach-fixtures";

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

// The handle chips are line 2 of the View-as and brand-twin views. Since
// 2026-11-04 the coach's own view shows deals only (see the coach describe).
const viewAs = { readOnly: true } as const;

describe("CreatorIdentityBlock — identity", () => {
  it("shows total views once, the handle chip, the UGC deal chip and Day N with the join date on hover", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props(viewAs)} />);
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
          ...viewAs,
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
    const { rerender } = render(<CreatorIdentityBlock {...props(viewAs)} />);
    expect(screen.queryByText("Acme")).not.toBeInTheDocument();
    rerender(<CreatorIdentityBlock {...props({ ...viewAs, brands: ["Acme"] })} />);
    expect(screen.getByText("Acme")).toBeInTheDocument();
  });

  // 2026-10-25 (review leftovers c/d). jsdom has no layout, so these pin the
  // classes; the measured proof is the 1200/1440/390 harness capture (first
  // tile top < 300 under the View-as banner, identity <= 240 at 390).
  it("View-as: the chip row scrolls sideways on a phone instead of wrapping, and indents only from xl", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ ...viewAs, brands: ["Acme"] })} />);
    const chips = screen.getByTestId("identity-chips");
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

// Owner, 2026-11-03: "I want to be able to change whatever for them, add
// deals, change info about deals". Owner, 2026-11-04: "this ui is so messy,
// just have their ugc deals show up and then each ugc deal when I clikck into
// it has their accounts or lets me link their accounts". On the coach view
// line 2 is one chip per active deal (with its account count), "+ UGC deal"
// and "Archived (n)"; a chip opens that deal's panel (CreatorDealEditor).
describe("CreatorIdentityBlock — the coach's deal chips and deal panel", () => {
  const V1 = "2026-10-27T10:00:00.000Z";
  const MOHAMMED = coachDeal({ id: "d1", name: "Mohammed Studies", description: "Hooks first", dailyVideos: 2, updatedAt: V1 });
  const TERMS = [MOHAMMED];
  const ACME = brandDeal({ id: "d2", name: "Acme Q4", defaultHashtags: "#acme #ad", dailyVideos: 3, paymentPerVideo: 40 }, 1);
  const STUDY = activeDeal(coachDeal({ id: "d3", name: "Study Content" }));
  const ACCOUNTS = [
    { id: "a1", platform: "TIKTOK", username: "francis.cedro", kind: "LOGIN" as const, campaignId: "d1" },
    { id: "a2", platform: "INSTAGRAM", username: "francis.ig", kind: "LOGIN" as const, campaignId: "d2" },
    { id: "a3", platform: "YOUTUBE", username: "francismakes", kind: "TRACKING" as const, campaignId: null },
    // The community's own program row: only the student moves it.
    { id: "a4", platform: "TIKTOK", username: "francis.ugm", kind: "LOGIN" as const, campaignId: "d-program" },
  ];
  const coachProps = (over: Partial<CreatorIdentityBlockProps> = {}) =>
    props({
      deals: [
        { id: "d1", name: "Mohammed Studies" },
        { id: "d2", name: "Acme Q4" },
        // The Videos filter lists the program row; the coach's chips never do.
        { id: "d-program", name: "UGM Program" },
      ],
      brands: ["Acme"],
      dealTerms: TERMS,
      activeDeals: [ACME, activeDeal(MOHAMMED, { accountCount: 1 }), STUDY],
      archivedDeals: [
        { id: "d9", name: "Old", archivedAt: V1 },
        { id: "d8", name: "Older", archivedAt: V1 },
      ],
      studentAccounts: ACCOUNTS,
      ...over,
    });

  function installDealFetch(answer: (body: Record<string, unknown>, url: string, method: string) => Response | undefined) {
    const calls: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ url, method, body: init?.body as string | undefined });
        if (url.startsWith("/api/org/member-statuses")) return new Response(JSON.stringify({ statuses: [] }));
        if (method !== "GET") {
          const res = answer(init?.body ? JSON.parse(String(init.body)) : {}, url, method);
          if (res) return res;
        }
        return new Response("{}", { status: 404 });
      }),
    );
    return calls;
  }
  const patchAnswer = (deal: unknown) => (_b: Record<string, unknown>, _u: string, method: string) =>
    method === "PATCH" ? new Response(JSON.stringify({ deal }), { status: 200 }) : undefined;

  async function openDeal(name: RegExp) {
    fireEvent.click(screen.getByRole("button", { name }));
    return screen.findByRole("dialog");
  }

  it("line 2 is ONLY the deal chips with their account counts, + UGC deal and Archived (n)", () => {
    installFetch();
    render(<CreatorIdentityBlock {...coachProps()} />);
    const chips = screen.getByRole("list", { name: "UGC deals" });
    const items = within(chips).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["Acme Q4" + "1", "Mohammed Studies" + "1", "Study Content" + "0", "UGC deal", "Archived (2)"]);
    expect(within(chips).getByRole("button", { name: "Mohammed Studies, 1 account" })).toHaveAttribute("aria-haspopup", "dialog");
    expect(within(chips).getByRole("button", { name: "Study Content, 0 accounts" })).toBeInTheDocument();
    // A brand's deal is a chip too.
    expect(within(chips).getByRole("button", { name: "Acme Q4, 1 account" })).toBeInTheDocument();
    // Never the community's own program row, no handle chip, no brand chip, no Manage accounts.
    expect(within(chips).queryByText("UGM Program")).toBeNull();
    expect(within(chips).queryByText(/@francis/)).toBeNull();
    expect(within(chips).queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryByTestId("manage-accounts")).toBeNull();
  });

  it("'n accounts not on a UGC deal' counts accounts on no deal and on an archived one, then picks the deal to link to", async () => {
    installFetch();
    const onArchived = { id: "a5", platform: "FACEBOOK", username: "Francis Page", kind: "LOGIN" as const, campaignId: "d9" };
    render(<CreatorIdentityBlock {...coachProps({ studentAccounts: [...ACCOUNTS, onArchived] })} />);
    fireEvent.click(screen.getByRole("button", { name: "2 accounts not on a UGC deal" }));
    const sheet = await screen.findByRole("dialog", { name: "Link to a UGC deal" });
    expect(within(sheet).getAllByRole("button", { name: /accounts?/ }).length).toBeGreaterThan(0);
    fireEvent.click(within(sheet).getByRole("button", { name: /Study Content/ }));
    const panel = await screen.findByRole("dialog", { name: "Study Content" });
    const link = within(panel).getByTestId("deal-link");
    expect(within(link).getByRole("button", { name: "Link @francismakes" })).toBeInTheDocument();
    expect(within(link).getByRole("button", { name: "Link Francis Page" })).toBeInTheDocument();
    // The line and the list agree: the account left on an archived deal is on no UGC deal.
    const page = within(link).getByText("Francis Page").closest("li")!;
    expect(page).toHaveTextContent("Not on a UGC deal (was on Old, archived)");
    expect(page).not.toHaveTextContent("Moves from");
  });

  // Coordinator, 2026-11-04: the server lets a coach move an account off an
  // archived BRAND deal; the panel must not call it locked.
  it("an account left on an archived BRAND deal is on no UGC deal and linkable; that deal is never in Archived (n)", async () => {
    installFetch();
    const onFall = { id: "a6", platform: "INSTAGRAM", username: "francis.fall", kind: "LOGIN" as const, campaignId: "d-fall" };
    render(
      <CreatorIdentityBlock
        {...coachProps({
          studentAccounts: [...ACCOUNTS, onFall],
          archivedBrandDeals: [{ id: "d-fall", name: "Fall Brand Push" }],
        })}
      />,
    );
    // The line counts it with the account on no deal.
    expect(screen.getByRole("button", { name: "2 accounts not on a UGC deal" })).toBeInTheDocument();
    // Restore stays personal-only: the brand deal is not in the Archived count.
    expect(screen.getByRole("button", { name: "Archived (2)" })).toBeInTheDocument();
    const panel = await openDeal(/^Mohammed Studies/);
    const row = within(panel).getByText("@francis.fall").closest("li")!;
    expect(row).toHaveAttribute("data-state", "free");
    expect(row).toHaveTextContent("Not on a UGC deal (was on Fall Brand Push, archived)");
    expect(within(row).getByRole("button", { name: "Link @francis.fall" })).toBeEnabled();
    // The community's program row stays locked.
    expect(within(panel).getByText("@francis.ugm").closest("li")).toHaveAttribute("data-state", "locked");
  });

  it("the line tells a screen reader whether its sheet is open", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...coachProps()} />);
    const line = screen.getByRole("button", { name: "1 account not on a UGC deal" });
    expect(line).toHaveAttribute("aria-haspopup", "dialog");
    expect(line).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(line);
    await screen.findByRole("dialog", { name: "Link to a UGC deal" });
    expect(line).toHaveAttribute("aria-expanded", "true");
  });

  it("two provider-id TikTok accounts never read the same, on screen or to a screen reader", async () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...coachProps({
          studentAccounts: [
            { id: "a8", platform: "TIKTOK", username: "spc_tclXIrbK3fRx", kind: "LOGIN", campaignId: "d1" },
            { id: "a9", platform: "TIKTOK", username: "spc_9QwErTy7uIoP", kind: "LOGIN", campaignId: null },
          ],
        })}
      />,
    );
    const panel = await openDeal(/^Mohammed Studies/);
    expect(within(panel).getByTestId("deal-account-row")).toHaveTextContent("TikTok account · 3fRx");
    expect(within(panel).getByRole("button", { name: "Remove TikTok account · 3fRx from this UGC deal" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Link TikTok account · uIoP" })).toBeInTheDocument();
    expect(panel.textContent).not.toMatch(/spc_/);
  });

  it("one provider-id account stays plain 'TikTok account'; a profile URL built from the id is never linked", async () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...coachProps({
          studentAccounts: [
            { id: "a8", platform: "TIKTOK", username: "spc_tclXIrbK3fRx", kind: "LOGIN", campaignId: "d1", profileUrl: "https://www.tiktok.com/@spc_tclXIrbK3fRx" },
          ],
        })}
      />,
    );
    const row = within(await openDeal(/^Mohammed Studies/)).getByTestId("deal-account-row");
    expect(row).toHaveTextContent("TikTok account");
    expect(row).not.toHaveTextContent("·");
    expect(within(row).queryByRole("link")).toBeNull();
  });



  it("no line when every account is on a deal; with no deal at all it opens Add a UGC deal", async () => {
    installFetch();
    const { rerender } = render(<CreatorIdentityBlock {...coachProps({ studentAccounts: [ACCOUNTS[0]] })} />);
    expect(screen.queryByTestId("unlinked-accounts")).toBeNull();
    rerender(<CreatorIdentityBlock {...coachProps({ activeDeals: [], studentAccounts: [ACCOUNTS[2]] })} />);
    fireEvent.click(screen.getByRole("button", { name: "1 account not on a UGC deal" }));
    expect(await screen.findByRole("dialog", { name: "Add a UGC deal for Francis" })).toBeInTheDocument();
  });

  it("View-as: the old line 2, every handle and deal chip, no control", () => {
    installFetch();
    render(<CreatorIdentityBlock {...coachProps({ readOnly: true })} />);
    const chips = screen.getByRole("list", { name: "Accounts and UGC deals" });
    expect(within(chips).queryAllByRole("button")).toHaveLength(0);
    expect(within(chips).getByText("@francis.cedro")).toBeInTheDocument();
    expect(within(chips).getByText("Mohammed Studies")).toBeInTheDocument();
    for (const id of ["deal-chip", "add-deal", "archived-deals", "unlinked-accounts"]) expect(screen.queryByTestId(id), id).toBeNull();
  });

  it("the brand twin never edits, even if handed every coach list", () => {
    installFetch();
    render(<CreatorIdentityBlock {...coachProps({ orgKind: "brand" })} />);
    const chips = screen.getByRole("list", { name: "Accounts and UGC deals" });
    expect(within(chips).queryAllByRole("button")).toHaveLength(0);
    expect(within(chips).getByText("@francis.cedro")).toBeInTheDocument();
    expect(screen.queryByText(/Tracking only/)).toBeNull();
    expect(screen.queryByTestId("unlinked-accounts")).toBeNull();
  });

  it("a tracking-only account's chip says so (View-as); one the account list lacks is added", () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...props({
          ...viewAs,
          studentAccounts: [
            { id: "a1", platform: "TIKTOK", username: "Francis.Cedro", kind: "TRACKING", campaignId: null },
            { id: "a2", platform: "YOUTUBE", username: "francismakes", kind: "TRACKING", campaignId: null },
          ],
        })}
      />,
    );
    const chips = screen.getByRole("list", { name: "Accounts and UGC deals" });
    expect(within(chips).getByRole("link", { name: /@francis\.cedro on TikTok, tracking only/ })).toBeInTheDocument();
    expect(within(chips).getByRole("link", { name: /@francismakes on YouTube, tracking only/ })).toBeInTheDocument();
    expect(within(chips).getAllByText(/Tracking only/)).toHaveLength(2);
  });

  it("a raw spc_ provider id is never shown as a handle, in a chip or in a deal panel", async () => {
    installFetch();
    const raw = { platform: "TIKTOK", username: "spc_tclXIrbK3fRx", profileUrl: "https://www.tiktok.com/@francis.daily" };
    const { unmount } = render(<CreatorIdentityBlock {...props({ ...viewAs, accounts: [raw] })} />);
    const chip = screen.getByRole("link", { name: /TikTok account on TikTok/ });
    expect(chip).toHaveAttribute("href", "https://www.tiktok.com/@francis.daily");
    expect(document.body.textContent).not.toMatch(/spc_/);
    unmount();

    render(
      <CreatorIdentityBlock
        {...coachProps({
          studentAccounts: [{ id: "a9", ...raw, kind: "LOGIN", campaignId: "d1" }],
        })}
      />,
    );
    const panel = await openDeal(/^Mohammed Studies/);
    const row = within(panel).getByTestId("deal-account-row");
    expect(within(row).getByRole("link", { name: "TikTok account" })).toHaveAttribute("href", "https://www.tiktok.com/@francis.daily");
    expect(panel.textContent).not.toMatch(/spc_/);
  });

  it("a chip opens ONE panel for that deal: its accounts, Link an account, then its editable terms and Archive", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...coachProps()} />);
    const dialog = await openDeal(/^Mohammed Studies/);
    expect(dialog).toHaveAccessibleName("Mohammed Studies");
    const sections = Array.from(dialog.querySelectorAll("[data-testid]"))
      .map((el) => el.getAttribute("data-testid"))
      .filter((id) => ["deal-accounts", "deal-link", "deal-details-card", "deal-settings-card"].includes(id!));
    expect(sections).toEqual(["deal-accounts", "deal-link", "deal-details-card", "deal-settings-card"]);
    const rows = within(within(dialog).getByTestId("deal-accounts")).getAllByTestId("deal-account-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("@francis.cedro");
    expect(within(rows[0]).getByRole("button", { name: "Remove @francis.cedro from this UGC deal" })).toHaveTextContent(
      "Remove from deal",
    );
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Mohammed Studies");
    expect(within(dialog).getByText("2 videos per day")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Archive UGC deal" })).toBeInTheDocument();
  });

  it("Link an account: free ones link, another deal's account moves, the program row's is shown and never offered", async () => {
    const calls = installDealFetch((b, url, method) =>
      method === "PATCH" && url.includes("/accounts/")
        ? new Response(JSON.stringify({ account: { ...ACCOUNTS[1], campaignId: "d1" } }), { status: 200 })
        : undefined,
    );
    const onStale = vi.fn();
    render(<CreatorIdentityBlock {...coachProps({ onStale })} />);
    const dialog = await openDeal(/^Mohammed Studies/);
    const link = within(dialog).getByTestId("deal-link");
    const rows = within(link).getAllByTestId("link-account-row");
    // Linkable first, then the ones that move here, then the one that can't.
    expect(rows.map((r) => r.getAttribute("data-state"))).toEqual(["free", "moves", "locked"]);
    expect(rows[0]).toHaveTextContent("Not on a UGC deal");
    expect(rows[1]).toHaveTextContent("Moves from Acme Q4");
    expect(rows[2]).toHaveTextContent("On UGM Program. Only the student can move it.");
    expect(within(rows[2]).queryByRole("button")).toBeNull();

    fireEvent.click(within(rows[1]).getByRole("button", { name: "Link @francis.ig" }));
    await waitFor(() => expect(onStale).toHaveBeenCalledTimes(1));
    expect(calls.find((c) => c.method === "PATCH")).toEqual({
      url: "/api/org/members/c1/accounts/a2?orgKind=community",
      method: "PATCH",
      body: JSON.stringify({ campaignId: "d1" }),
    });
    // It answers at once: the account is on this deal now.
    expect(within(within(dialog).getByTestId("deal-accounts")).getAllByTestId("deal-account-row")).toHaveLength(2);
  });

  it("Remove from deal takes the account off (campaignId null); a refusal stays on its row", async () => {
    let refuse = false;
    const calls = installDealFetch((_b, url, method) =>
      method === "PATCH" && url.includes("/accounts/")
        ? refuse
          ? new Response(JSON.stringify({ error: "This account changed since you opened it." }), { status: 409 })
          : new Response(JSON.stringify({ account: { ...ACCOUNTS[0], campaignId: null } }), { status: 200 })
        : undefined,
    );
    render(<CreatorIdentityBlock {...coachProps()} />);
    const dialog = await openDeal(/^Mohammed Studies/);
    refuse = true;
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove @francis.cedro from this UGC deal" }));
    expect(await within(dialog).findByTestId("account-row-error")).toHaveTextContent("This account changed since you opened it.");
    expect(within(within(dialog).getByTestId("deal-accounts")).getAllByTestId("deal-account-row")).toHaveLength(1);
    refuse = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove @francis.cedro from this UGC deal" }));
    await waitFor(() => expect(within(dialog).getByTestId("deal-accounts-empty")).toBeInTheDocument());
    expect(JSON.parse(calls.filter((c) => c.method === "PATCH")[1].body!)).toEqual({ campaignId: null });
  });

  it("Add by username creates the tracking-only account straight onto this deal", async () => {
    const calls = installDealFetch((_b, url, method) =>
      method === "POST" && url.startsWith("/api/org/members/c1/accounts")
        ? new Response(
            JSON.stringify({ account: { id: "a-new", platform: "TIKTOK", username: "francis.ugc", kind: "TRACKING", campaignId: "d3" } }),
            { status: 201 },
          )
        : undefined,
    );
    render(<CreatorIdentityBlock {...coachProps()} />);
    const dialog = await openDeal(/^Study Content/);
    expect(within(dialog).getByTestId("deal-accounts-empty")).toHaveTextContent("No accounts on this UGC deal yet.");
    fireEvent.click(within(dialog).getByTestId("add-by-username"));
    const form = within(dialog).getByTestId("add-by-username-form");
    // No deal picker: it goes on this deal.
    expect(within(form).queryByLabelText(/UGC deal/)).toBeNull();
    fireEvent.click(within(within(form).getByRole("group", { name: "Platform" })).getByRole("button", { name: "TikTok" }));
    fireEvent.change(within(form).getByLabelText("Username"), { target: { value: "@francis.ugc" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add account" }));
    const row = await within(within(dialog).getByTestId("deal-accounts")).findByTestId("deal-account-row");
    expect(row).toHaveTextContent("@francis.ugc");
    expect(row).toHaveTextContent("Tracking only");
    expect(JSON.parse(calls.find((c) => c.method === "POST")!.body!)).toEqual({
      platform: "TIKTOK",
      handle: "francis.ugc",
      campaignId: "d3",
    });
  });

  it("a brand-sponsored deal: read-only terms, no Details, no Archive, and tracking-only accounts are off with the reason", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...coachProps()} />);
    const dialog = await openDeal(/^Acme Q4/);
    const terms = within(dialog).getByTestId("deal-terms-readonly");
    expect(terms).toHaveTextContent("The brand sets these terms.");
    expect(terms).toHaveTextContent("#acme #ad");
    expect(terms).toHaveTextContent("3 videos per day");
    expect(within(terms).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(dialog).queryByTestId("deal-details-card")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Archive UGC deal" })).toBeNull();

    const link = within(dialog).getByTestId("deal-link");
    expect(within(link).getByTestId("tracking-blocked-note")).toHaveTextContent(
      "Tracking-only accounts can't go on a brand-sponsored UGC deal.",
    );
    const tracking = within(link).getByText("@francismakes").closest("li")!;
    expect(tracking).toHaveAttribute("data-state", "tracking-blocked");
    expect(within(tracking).queryByRole("button")).toBeNull();
    // Add by username is tracking only: not offered on a brand's deal.
    expect(within(link).queryByTestId("add-by-username")).toBeNull();
    // A logged-in account still links onto it.
    expect(within(link).getByRole("button", { name: "Link @francis.cedro" })).toBeEnabled();
  });

  it("a section saves only its own fields with the version it opened on", async () => {
    const saved = { ...TERMS[0], dailyVideos: 3, updatedAt: "2026-10-28T12:00:00.000Z" };
    const calls = installDealFetch(patchAnswer(saved));
    const onDealsChanged = vi.fn();
    render(<CreatorIdentityBlock {...coachProps({ onDealsChanged })} />);
    const target = within(await openDeal(/^Mohammed Studies/)).getByTestId("budget-target-card");
    fireEvent.click(within(target).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(target).getByLabelText("Posting target"), { target: { value: "3" } });
    fireEvent.click(within(target).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onDealsChanged).toHaveBeenCalledTimes(1));
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toBe("/api/org/members/c1/deals/d1?orgKind=community");
    expect(JSON.parse(patch.body!)).toEqual({ dailyVideos: 3, expectedUpdatedAt: V1 });
    expect(toast.success).toHaveBeenCalledWith("UGC deal saved");
    expect(await within(screen.getByRole("dialog")).findByText("3 videos per day")).toBeInTheDocument();
  });

  it("details save only what changed; an empty name cannot be saved", async () => {
    const saved = { ...TERMS[0], name: "Mohammed Reels", updatedAt: "2026-10-28T12:00:00.000Z" };
    const calls = installDealFetch(patchAnswer(saved));
    render(<CreatorIdentityBlock {...coachProps()} />);
    const details = within(await openDeal(/^Mohammed Studies/)).getByTestId("deal-details-card");
    expect(within(details).queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.change(within(details).getByLabelText("Name"), { target: { value: "   " } });
    expect(within(details).getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(within(details).getByLabelText("Name"), { target: { value: " Mohammed Reels " } });
    fireEvent.click(within(details).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(JSON.parse(calls.find((c) => c.method === "PATCH")!.body!)).toEqual({
      name: "Mohammed Reels",
      expectedUpdatedAt: V1,
    });
  });

  it("a duplicate name keeps the panel open with the server's sentence", async () => {
    installDealFetch(() => new Response(JSON.stringify({ error: "A UGC deal with this name already exists" }), { status: 409 }));
    render(<CreatorIdentityBlock {...coachProps()} />);
    const dialog = await openDeal(/^Mohammed Studies/);
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Acme Q4" } });
    fireEvent.click(within(within(dialog).getByTestId("deal-details-card")).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByTestId("deal-editor-error")).toHaveTextContent("A UGC deal with this name already exists");
  });

  // Verifier, 2026-11-04: in the sideways scroller "+ UGC deal" and
  // "Archived (n)" sat off-screen at 375. The coach row has no handle chips
  // now, so it WRAPS on a phone too; a long name truncates inside its chip.
  it("the coach row wraps on a phone: no sideways scroll, no edge fade, every control on screen", () => {
    installFetch();
    render(<CreatorIdentityBlock {...coachProps()} />);
    const chips = screen.getByTestId("identity-chips");
    expect(chips.className).toMatch(/(^|\s)flex-wrap(\s|$)/);
    for (const cls of [/max-sm:flex-nowrap/, /overflow-x-auto/, /mask-image/, /max-sm:-mx-4/]) {
      expect(chips.className).not.toMatch(cls);
    }
    for (const li of within(chips).getAllByRole("listitem")) {
      // A chip may shrink to the row and truncate; it never forces a scroll.
      expect(li.className).not.toMatch(/shrink-0/);
      expect(li.className).toMatch(/max-w-full/);
    }
    const name = within(chips).getByText("Mohammed Studies");
    expect(name.className).toMatch(/truncate/);
  });

  it("wrapping row (no overflow): the row is never scrolled", () => {
    installFetch();
    render(<CreatorIdentityBlock {...coachProps()} />);
    expect(screen.getByTestId("identity-chips").scrollLeft).toBe(0);
  });

  it("Escape closes the panel", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...coachProps()} />);
    await openDeal(/^Mohammed Studies/);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
