// @vitest-environment jsdom
/**
 * The coach's student page says how and when each account syncs (owner,
 * 2026-11-05: "I feel like sometimes it's inaccurate in terms of the videos,
 * the views, and the syncing ... Please make sure all the information on there
 * is accurate, including: how things sync up; when things sync up").
 *
 *   - one freshness line: "Data as of 3h ago · next sync <local hour>"
 *   - every account row: "Synced 3h ago" / "Not synced yet", or why it fails
 *   - the program row's account is on no UGC deal, locked, never a chip
 *   - twins (one twinGroup) are one entry, "Connected twice"
 *   - boosted accounts: "Boosted · no longer synced", read-only
 * Every new field is optional: the brand twin sends none of them.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import type { AccountSyncHealth, StudentAccount } from "@/components/org/coach-api";
import { syncNote, twinEntries } from "@/components/org/CreatorAccountsPanel";
import { nextSyncLabel } from "@/components/org/CreatorIdentityBlock";
import { activeDeal, coachDeal } from "./coach-fixtures";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));

import { CreatorIdentityBlock, type CreatorIdentityBlockProps } from "@/components/org/CreatorIdentityBlock";

const HOUR = 3_600_000;
const ago = (h: number) => new Date(Date.now() - h * HOUR).toISOString();
const ok = (h: number | null): AccountSyncHealth => ({
  lastSyncedAt: h === null ? null : ago(h),
  failingSince: null,
  errorKind: null,
  failCount: 0,
});
const failing = (errorKind: AccountSyncHealth["errorKind"], since: string, lastH: number | null = null): AccountSyncHealth => ({
  lastSyncedAt: lastH === null ? null : ago(lastH),
  failingSince: since,
  errorKind,
  failCount: 3,
});
/** Noon UTC: the same calendar day in every US time zone. */
const NOV_2 = `${new Date().getFullYear()}-11-02T12:00:00.000Z`;

const SPRING = coachDeal({ id: "d1", name: "Spring Push" });
const STUDY = coachDeal({ id: "d2", name: "Study Content" });

function props(over: Partial<CreatorIdentityBlockProps> = {}): CreatorIdentityBlockProps {
  return {
    orgKind: "community",
    creatorId: "maya-1",
    name: "Maya Chen",
    username: "maya.chen",
    image: null,
    joinedAt: "2026-10-07T15:00:00.000Z",
    totalViews: 48_200,
    publicProfileUrl: null,
    accounts: [],
    deals: [],
    brands: [],
    now: null,
    readOnly: false,
    dealTerms: [SPRING, STUDY],
    activeDeals: [activeDeal(SPRING, { accountCount: 1 }), activeDeal(STUDY)],
    archivedDeals: [],
    studentAccounts: [],
    ...over,
  };
}

const row = (over: Partial<StudentAccount> & Pick<StudentAccount, "id" | "username">): StudentAccount => ({
  platform: "INSTAGRAM",
  kind: "LOGIN",
  campaignId: "d1",
  ...over,
});

type Call = { url: string; method: string; body: unknown };
function installFetch(answer: (c: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = { url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null };
      calls.push(call);
      if (call.url.startsWith("/api/org/member-statuses")) return new Response(JSON.stringify({ statuses: [] }));
      return answer(call) ?? new Response("{}", { status: 404 });
    }),
  );
  return calls;
}

async function openDeal(name: RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
  return screen.findByRole("dialog");
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("syncNote", () => {
  it("healthy: when it last synced, or that it never has", () => {
    expect(syncNote({ kind: "LOGIN", sync: ok(3) }, "@a")).toEqual({ text: "Synced 3h ago", failing: false });
    expect(syncNote({ kind: "TRACKING", sync: ok(null) }, "@a")).toEqual({ text: "Not synced yet", failing: false });
  });

  it("failing: a login on auth asks for a reconnect; any other failure says since when", () => {
    expect(syncNote({ kind: "LOGIN", sync: failing("auth", NOV_2) }, "@a")).toEqual({
      text: "Sync failing since Nov 2 — ask the student to reconnect",
      failing: true,
    });
    for (const kind of ["provider", "deferred", "unknown", "payload"] as const) {
      expect(syncNote({ kind: "LOGIN", sync: failing(kind, NOV_2) }, "@a")?.text, kind).toBe("Sync failing since Nov 2");
    }
  });

  it("failing: a tracking-only handle that can't be read says to check it", () => {
    for (const kind of ["payload", "not-found"] as const) {
      expect(syncNote({ kind: "TRACKING", sync: failing(kind, NOV_2) }, "@maya.clips")?.text).toBe(
        "Couldn't read @maya.clips — check the username or privacy",
      );
    }
    expect(syncNote({ kind: "TRACKING", sync: failing("provider", NOV_2) }, "@a")?.text).toBe("Sync failing since Nov 2");
    // Auth on a tracking-only row is not the student's login to reconnect.
    expect(syncNote({ kind: "TRACKING", sync: failing("auth", NOV_2) }, "@a")?.text).toBe("Sync failing since Nov 2");
  });

  it("no health in the payload (the brand twin, a write's row): no line", () => {
    expect(syncNote({ kind: "LOGIN" }, "@a")).toBeNull();
  });
});

describe("twinEntries", () => {
  const r = (id: string, twinGroup: string | null, sync: AccountSyncHealth) => ({ id, platform: "TIKTOK", username: id, twinGroup, sync });

  it("folds a twin group into its newest-synced row, at the first one's place", () => {
    const rows = [r("a", "a", ok(30)), r("b", null, ok(1)), r("c", "a", ok(2)), { ...r("d", null, ok(5)), twinGroup: undefined }];
    expect(twinEntries(rows).map((e) => [e.primary.id, e.members.map((m) => m.id)])).toEqual([
      ["c", ["a", "c"]],
      ["b", ["b"]],
      ["d", ["d"]],
    ]);
  });

  // Round 2: a healthy pair hides a dead twin's failure, and payload order never decides.
  it("shows a healthy row over a failing one, then the newest, then the lowest id, in any order", () => {
    const dead = r("t1", "g", failing("auth", NOV_2, 1)); // newer, but failing
    const live = r("t2", "g", ok(20));
    expect(twinEntries([dead, live])[0].primary.id).toBe("t2");
    expect(twinEntries([live, dead])[0].primary.id).toBe("t2");
    const x = r("x", "h", ok(null));
    const y = r("y", "h", ok(null));
    expect(twinEntries([y, x])[0].primary.id).toBe("x");
    expect(twinEntries([x, y])[0].primary.id).toBe("x");
  });
});

describe("nextSyncLabel", () => {
  const local = (d: Date) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

  it("today's hour while it is still ahead, in the viewer's time", () => {
    const now = new Date("2026-11-05T08:00:00.000Z");
    const next = new Date("2026-11-05T09:00:00.000Z");
    const sameDay = next.toDateString() === now.toDateString();
    expect(nextSyncLabel(9, now)).toBe(sameDay ? local(next) : `tomorrow ${local(next)}`);
  });

  it("tomorrow's once today's has passed, and says so", () => {
    const now = new Date("2026-11-05T09:30:00.000Z");
    const next = new Date("2026-11-06T09:00:00.000Z");
    const sameDay = next.toDateString() === now.toDateString();
    expect(nextSyncLabel(9, now)).toBe(sameDay ? local(next) : `tomorrow ${local(next)}`);
    // This box's zone (America/Chicago in CI and here): 3:30 AM now, 3:00 AM tomorrow.
    if (now.getTimezoneOffset() === 360) expect(nextSyncLabel(9, now)).toBe("tomorrow 3:00 AM");
  });

  it("is built from the real instant, so a DST change moves the local hour", () => {
    // US DST ends 2026-11-01 07:00 UTC: 09:00 UTC is 4 AM Chicago before it, 3 AM after.
    const before = nextSyncLabel(9, new Date("2026-10-31T10:00:00.000Z"));
    const after = nextSyncLabel(9, new Date("2026-11-01T10:00:00.000Z"));
    expect(before).toBe(`tomorrow ${local(new Date("2026-11-01T09:00:00.000Z"))}`);
    expect(after).toBe(`tomorrow ${local(new Date("2026-11-02T09:00:00.000Z"))}`);
  });
});

describe("the freshness line (one home)", () => {
  it("says how fresh the numbers are and the next daily sync in the viewer's time", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ dataAsOf: ago(3), dailySyncHourUtc: 9 })} />);
    const line = screen.getByTestId("identity-freshness");
    expect(line).toHaveTextContent(`Data as of 3h ago · next sync ${nextSyncLabel(9)}`);
    // The next-sync half wraps whole (375px left a lone "AM" on its own line).
    expect(line.querySelector(".whitespace-nowrap")?.textContent).toBe(`· next sync ${nextSyncLabel(9)}`);
    expect(screen.getAllByText(/Data as of/)).toHaveLength(1);
  });

  it("hides the next sync without an hour, says only the next sync before any data, and is absent on the brand twin", () => {
    installFetch();
    const { rerender } = render(<CreatorIdentityBlock {...props({ dataAsOf: ago(3), dailySyncHourUtc: null })} />);
    expect(screen.getByTestId("identity-freshness").textContent).toBe("Data as of 3h ago");
    rerender(<CreatorIdentityBlock {...props({ dataAsOf: null, dailySyncHourUtc: 9 })} />);
    expect(screen.getByTestId("identity-freshness")).toHaveTextContent(`Next sync ${nextSyncLabel(9)}`);
    rerender(<CreatorIdentityBlock {...props({ orgKind: "brand" })} />);
    expect(screen.queryByTestId("identity-freshness")).toBeNull();
  });
});

describe("the deal panel's account rows", () => {
  const ROWS: StudentAccount[] = [
    row({ id: "a-ok", username: "maya.chen", sync: ok(3) }),
    row({ id: "a-auth", username: "maya.studio", needsReauth: true, sync: failing("auth", NOV_2, 96) }),
    row({ id: "a-yt", platform: "YOUTUBE", username: "mayamakes", kind: "TRACKING", sync: failing("payload", NOV_2) }),
    row({ id: "a-new", platform: "TIKTOK", username: "maya.clips", kind: "TRACKING", campaignId: null, sync: ok(null) }),
  ];

  it("each says how it syncs; a failing one says why, in the warning token", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ studentAccounts: ROWS })} />);
    const panel = await openDeal(/^Spring Push/);
    const rows = within(within(panel).getByTestId("deal-accounts")).getAllByTestId("deal-account-row");
    expect(rows.map((r) => r.querySelector("p")?.textContent)).toEqual([
      "Synced 3h ago",
      "Sync failing since Nov 2 — ask the student to reconnect",
      "Couldn't read @mayamakes — check the username or privacy",
    ]);
    const warn = within(rows[1]).getByTestId("account-sync-failing");
    expect(warn.className).toContain("text-[var(--color-warning)]");
    // The failing line replaces "Synced", it never sits beside it.
    expect(rows[1]).not.toHaveTextContent("Synced");
    const link = within(within(panel).getByTestId("deal-link")).getByTestId("link-account-row");
    expect(link).toHaveTextContent("Not on a UGC deal · Not synced yet");
    // Round 2: the separator wraps WITH the sync half, never alone at a line's end.
    const unit = link.querySelector("p .whitespace-nowrap");
    expect(unit?.textContent).toBe("· Not synced yet");
  });

  it("the deal chip and the unlinked line carry the warning mark when an account on them fails", () => {
    installFetch();
    const stuck = row({ id: "a-x", platform: "TIKTOK", username: "maya.x", kind: "TRACKING", campaignId: null, sync: failing("payload", NOV_2) });
    render(
      <CreatorIdentityBlock
        {...props({ studentAccounts: [...ROWS, stuck], activeDeals: [activeDeal(SPRING, { accountCount: 3 }), activeDeal(STUDY)] })}
      />,
    );
    expect(screen.getByRole("button", { name: "Spring Push, 3 accounts, an account's sync is failing" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Study Content, 0 accounts" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "2 accounts not on a UGC deal, an account's sync is failing" })).toBeInTheDocument();
  });

  it("a payload with no health shows no sync line (absent-safe)", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ studentAccounts: [row({ id: "a1", username: "maya.chen" })] })} />);
    const panel = await openDeal(/^Spring Push/);
    expect(panel.textContent).not.toMatch(/Synced|Not synced|failing/);
    expect(screen.queryByTestId("identity-freshness")).toBeNull();
  });
});

describe("the program row", () => {
  const PROGRAM = "d-ugm";
  const ugm = row({ id: "a-ugm", platform: "TIKTOK", username: "maya.ugm", campaignId: PROGRAM, onProgramRow: true, sync: ok(4) });

  it("another community's program row: not on a UGC deal, and locked in Link an account", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ studentAccounts: [row({ id: "a1", username: "maya.chen" }), ugm] })} />);
    expect(screen.getByRole("button", { name: "1 account not on a UGC deal" })).toBeInTheDocument();
    const panel = await openDeal(/^Spring Push/);
    const locked = within(within(panel).getByTestId("deal-link")).getByText("@maya.ugm").closest("li")!;
    expect(locked).toHaveAttribute("data-state", "locked");
    // The payload no longer names the row: it says what it is.
    expect(locked).toHaveTextContent("On another community's program. Only the student can move it. · Synced 4h ago");
    expect(within(locked).queryByRole("button")).toBeNull();
  });

  // Owner, 2026-11-10: "for students attaching accounts on their side ... i
  // should be able to move it". THIS community's program row (ownProgramRow).
  it("on THIS community's program row: it moves onto the deal, still never a chip", async () => {
    const calls = installFetch((c) => (c.method === "PATCH" ? new Response(JSON.stringify({ account: {} })) : undefined));
    const onStale = vi.fn();
    render(
      <CreatorIdentityBlock
        {...props({ studentAccounts: [row({ id: "a1", username: "maya.chen" }), { ...ugm, ownProgramRow: true }], onStale })}
      />,
    );
    // Still not on a UGC deal, and the program row is still no chip.
    expect(screen.getByRole("button", { name: "1 account not on a UGC deal" })).toBeInTheDocument();
    const chips = within(screen.getByRole("list", { name: "UGC deals" })).getAllByTestId("deal-chip");
    expect(chips.map((c) => c.textContent).join(" ")).not.toMatch(/program/i);
    const panel = await openDeal(/^Spring Push/);
    const moves = within(within(panel).getByTestId("deal-link")).getByText("@maya.ugm").closest("li")!;
    expect(moves).toHaveAttribute("data-state", "moves");
    expect(moves).toHaveTextContent("Moves from your community's program");
    fireEvent.click(within(moves).getByRole("button", { name: "Link @maya.ugm" }));
    await waitFor(() => expect(onStale).toHaveBeenCalledTimes(1));
    expect(calls.filter((c) => c.method === "PATCH").map((c) => [c.url, c.body])).toEqual([
      ["/api/org/members/maya-1/accounts/a-ugm?orgKind=community", { campaignId: "d1" }],
    ]);
  });

  it("is never a chip, even from a stale payload that lists it as a deal (whose name it then uses)", async () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...props({
          studentAccounts: [row({ id: "a1", username: "maya.chen" }), ugm],
          activeDeals: [activeDeal(SPRING, { accountCount: 1 }), activeDeal(coachDeal({ id: PROGRAM, name: "UGM Program" }), { accountCount: 1 })],
        })}
      />,
    );
    const chips = screen.getByRole("list", { name: "UGC deals" });
    expect(within(chips).queryByText("UGM Program")).toBeNull();
    expect(within(chips).getAllByTestId("deal-chip")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "1 account not on a UGC deal" })).toBeInTheDocument();
    const panel = await openDeal(/^Spring Push/);
    expect(within(panel).getByText("@maya.ugm").closest("li")).toHaveTextContent("On UGM Program. Only the student can move it.");
  });

  it("View-as: never a deal chip either", () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...props({ readOnly: true, studentAccounts: [ugm], deals: [{ id: PROGRAM, name: "UGM Program" }, { id: "d1", name: "Spring Push" }] })}
      />,
    );
    const chips = screen.getByRole("list", { name: "Accounts and UGC deals" });
    expect(within(chips).queryByText("UGM Program")).toBeNull();
    expect(within(chips).getByText("Spring Push")).toBeInTheDocument();
  });
});

describe("twins: one platform account connected twice", () => {
  const fresh = row({ id: "t1", platform: "TIKTOK", username: "maya.daily", twinGroup: "t1", sync: ok(2) });
  const stale = row({ id: "t2", platform: "TIKTOK", username: "maya.daily2", twinGroup: "t1", sync: failing("auth", NOV_2, 50) });

  it("is ONE entry, shown as the row synced last, with the hint; the chip counts it once", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ studentAccounts: [stale, fresh], activeDeals: [activeDeal(SPRING, { accountCount: 2 })] })} />);
    // The newest row is healthy, so the chip carries no warning.
    const chip = screen.getByRole("button", { name: "Spring Push, 1 account" });
    const panel = await openDeal(/^Spring Push/);
    expect(chip).toBeInTheDocument();
    const rows = within(within(panel).getByTestId("deal-accounts")).getAllByTestId("deal-account-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("@maya.daily");
    expect(rows[0]).not.toHaveTextContent("@maya.daily2");
    expect(within(rows[0]).getByTestId("twin-hint")).toHaveTextContent("Connected twice");
    expect(rows[0]).toHaveTextContent("Synced 2h ago");
  });

  it("the unlinked line counts a group once, and not at all when either row is on a deal", () => {
    installFetch();
    const { rerender } = render(
      <CreatorIdentityBlock {...props({ studentAccounts: [{ ...fresh, campaignId: null }, { ...stale, campaignId: null }] })} />,
    );
    expect(screen.getByRole("button", { name: "1 account not on a UGC deal" })).toBeInTheDocument();
    rerender(<CreatorIdentityBlock {...props({ studentAccounts: [{ ...fresh, campaignId: null }, stale] })} />);
    expect(screen.queryByTestId("unlinked-accounts")).toBeNull();
  });

  it("Remove takes every row of it off this deal; Link brings every row onto it", async () => {
    const calls = installFetch((c) => (c.method === "PATCH" ? new Response(JSON.stringify({ account: {} })) : undefined));
    const onStale = vi.fn();
    const { unmount } = render(<CreatorIdentityBlock {...props({ studentAccounts: [stale, fresh], onStale })} />);
    let panel = await openDeal(/^Spring Push/);
    fireEvent.click(within(panel).getByRole("button", { name: "Remove @maya.daily from this UGC deal" }));
    await waitFor(() => expect(onStale).toHaveBeenCalledTimes(1));
    expect(calls.filter((c) => c.method === "PATCH").map((c) => [c.url, c.body])).toEqual([
      ["/api/org/members/maya-1/accounts/t2?orgKind=community", { campaignId: null }],
      ["/api/org/members/maya-1/accounts/t1?orgKind=community", { campaignId: null }],
    ]);
    unmount();

    calls.length = 0;
    render(<CreatorIdentityBlock {...props({ studentAccounts: [{ ...stale, campaignId: null }, { ...fresh, campaignId: null }], onStale })} />);
    panel = await openDeal(/^Spring Push/);
    fireEvent.click(within(panel).getByRole("button", { name: "Link @maya.daily" }));
    await waitFor(() => expect(onStale).toHaveBeenCalledTimes(2));
    expect(calls.filter((c) => c.method === "PATCH").map((c) => [c.url, c.body])).toEqual([
      ["/api/org/members/maya-1/accounts/t2?orgKind=community", { campaignId: "d1" }],
      ["/api/org/members/maya-1/accounts/t1?orgKind=community", { campaignId: "d1" }],
    ]);
  });

  // Round 2, verifier probe: t1 on d2 + t2 free read "Not on a UGC deal" and
  // Link moved t2 only, leaving one account on d1 AND d2.
  it("its state comes from every row: a row on another deal makes it move from there, and Link moves both", async () => {
    const calls = installFetch((c) => (c.method === "PATCH" ? new Response(JSON.stringify({ account: {} })) : undefined));
    const onStudy = { ...stale, sync: ok(40), campaignId: "d2" };
    const free = { ...fresh, campaignId: null };
    render(<CreatorIdentityBlock {...props({ studentAccounts: [onStudy, free], onStale: vi.fn() })} />);
    const panel = await openDeal(/^Spring Push/);
    const entry = within(within(panel).getByTestId("deal-link")).getByTestId("link-account-row");
    expect(entry).toHaveAttribute("data-state", "moves");
    expect(entry).toHaveTextContent("Moves from Study Content");
    fireEvent.click(within(entry).getByRole("button", { name: "Link @maya.daily" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(2));
    expect(calls.filter((c) => c.method === "PATCH").map((c) => [c.url, c.body])).toEqual([
      ["/api/org/members/maya-1/accounts/t2?orgKind=community", { campaignId: "d1" }],
      ["/api/org/members/maya-1/accounts/t1?orgKind=community", { campaignId: "d1" }],
    ]);
  });

  it("a locked row (another community's program row) locks the whole entry, with the locked reason", async () => {
    installFetch();
    const onProgram = { ...stale, sync: ok(40), campaignId: "d-ugm", onProgramRow: true };
    render(<CreatorIdentityBlock {...props({ studentAccounts: [onProgram, { ...fresh, campaignId: null }] })} />);
    const panel = await openDeal(/^Spring Push/);
    const entry = within(within(panel).getByTestId("deal-link")).getByTestId("link-account-row");
    expect(entry).toHaveAttribute("data-state", "locked");
    expect(entry).toHaveTextContent("On another community's program. Only the student can move it.");
    expect(within(entry).queryByRole("button")).toBeNull();
  });

  it("the add-deal panel lists it once, judges it on every row, and binds every row", async () => {
    const calls = installFetch((c) =>
      c.method === "POST" && c.url.includes("/deals?")
        ? new Response(JSON.stringify({ deal: { ...coachDeal({ id: "d-new", name: "Back to School" }) } }), { status: 201 })
        : undefined,
    );
    const onStudy = { ...stale, sync: ok(40), campaignId: "d2" };
    const onProgram = row({ id: "p1", platform: "INSTAGRAM", username: "maya.p", twinGroup: "p1", campaignId: "d-ugm", onProgramRow: true });
    const programTwin = row({ id: "p2", platform: "INSTAGRAM", username: "maya.p2", twinGroup: "p1", campaignId: null, sync: ok(1) });
    render(<CreatorIdentityBlock {...props({ studentAccounts: [onStudy, { ...fresh, campaignId: null }, onProgram, programTwin] })} />);
    fireEvent.click(screen.getByRole("button", { name: "Add UGC deal" }));
    const dialog = await screen.findByRole("dialog", { name: /^Add a UGC deal for/ });
    fireEvent.click(within(dialog).getByRole("tab", { name: "Create your own" }));
    const tab = within(dialog).getByRole("tabpanel", { name: "Create your own" });
    const rows = within(tab).getAllByTestId("pick-account-row");
    expect(rows.map((r) => r.getAttribute("data-state"))).toEqual(["moves", "locked"]);
    expect(within(tab).getByRole("checkbox", { name: /@maya\.p2/ })).toBeDisabled();
    fireEvent.change(within(tab).getByLabelText("Name"), { target: { value: "Back to School" } });
    fireEvent.click(within(tab).getByRole("checkbox", { name: /@maya\.daily/ }));
    fireEvent.click(within(tab).getByRole("button", { name: "Add UGC deal" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(1));
    expect((calls.find((c) => c.method === "POST")!.body as { accountIds: string[] }).accountIds).toEqual(["t2", "t1"]);
  });

  it("Delete removes every tracking-only row of it, never a login row", async () => {
    const calls = installFetch((c) => (c.method === "DELETE" ? new Response(JSON.stringify({ ok: true })) : undefined));
    const a = row({ id: "k1", platform: "TIKTOK", username: "maya.k", kind: "TRACKING", twinGroup: "k", campaignId: null, sync: ok(1) });
    const b = row({ id: "k2", platform: "TIKTOK", username: "maya.k2", kind: "TRACKING", twinGroup: "k", campaignId: null, sync: ok(5) });
    const login = row({ id: "k3", platform: "TIKTOK", username: "maya.k3", kind: "LOGIN", twinGroup: "k", campaignId: null, sync: ok(9) });
    render(<CreatorIdentityBlock {...props({ studentAccounts: [a, b, login], onStale: vi.fn() })} />);
    const panel = await openDeal(/^Spring Push/);
    const entry = within(within(panel).getByTestId("deal-link")).getByTestId("link-account-row");
    expect(within(entry).getByTestId("twin-hint")).toHaveTextContent("Connected 3 times");
    fireEvent.click(within(entry).getByRole("button", { name: "Delete @maya.k" }));
    fireEvent.click(within(entry).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(2));
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual([
      "/api/org/members/maya-1/accounts/k1?orgKind=community",
      "/api/org/members/maya-1/accounts/k2?orgKind=community",
    ]);
  });

  it("a healthy row hides a dead twin's failure: no warning mark, no failing line", async () => {
    installFetch();
    const dead = { ...stale, sync: failing("auth", NOV_2, 1) }; // synced more recently, now failing
    render(<CreatorIdentityBlock {...props({ studentAccounts: [dead, { ...fresh, sync: ok(20) }] })} />);
    expect(screen.getByRole("button", { name: "Spring Push, 1 account" })).toBeInTheDocument();
    const panel = await openDeal(/^Spring Push/);
    const entry = within(within(panel).getByTestId("deal-accounts")).getByTestId("deal-account-row");
    expect(entry).toHaveTextContent("@maya.daily");
    expect(entry).toHaveTextContent("Synced 20h ago");
    expect(within(entry).queryByTestId("account-sync-failing")).toBeNull();
  });

  it("View-as: one chip", () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...props({
          readOnly: true,
          accounts: [
            { platform: "TIKTOK", username: "maya.daily2", twinGroup: "t1", sync: stale.sync },
            { platform: "TIKTOK", username: "maya.daily", twinGroup: "t1", sync: fresh.sync },
          ],
        })}
      />,
    );
    const chips = screen.getByRole("list", { name: "Accounts and UGC deals" });
    expect(within(chips).getAllByRole("link").map((a) => a.textContent)).toEqual(["@maya.daily· Connected twice"]);
  });

  // Round 2: the server folds a same-handle pair into ONE creator.accounts entry.
  it("View-as: a lone entry with a twinGroup still says it is connected twice", () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...props({ readOnly: true, accounts: [{ platform: "TIKTOK", username: "maya.daily", twinGroup: "t1", sync: fresh.sync }] })}
      />,
    );
    const chip = within(screen.getByRole("list", { name: "Accounts and UGC deals" })).getByRole("link");
    expect(chip).toHaveTextContent("@maya.daily· Connected twice");
  });
});

describe("boosted (partner) accounts", () => {
  const partnerAccounts = [{ id: "p1", platform: "INSTAGRAM", username: "maya.boosted", lastSyncedAt: ago(900) }];

  it("are listed under Link an account, read-only", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ studentAccounts: [row({ id: "a1", username: "maya.chen", sync: ok(3) })], partnerAccounts })} />);
    const panel = await openDeal(/^Spring Push/);
    const link = within(panel).getByTestId("deal-link");
    const partner = within(link).getByTestId("partner-account-row");
    expect(partner).toHaveTextContent("@maya.boosted");
    expect(partner).toHaveTextContent("Boosted · no longer synced");
    expect(within(partner).queryByRole("button")).toBeNull();
    expect(within(link).queryByText("Every one of their accounts is on this UGC deal.")).toBeNull();
  });

  it("View-as: the chip says so and goes last", () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...props({
          readOnly: true,
          partnerAccounts,
          accounts: [
            { platform: "INSTAGRAM", username: "maya.boosted" },
            { platform: "INSTAGRAM", username: "maya.chen", sync: ok(3) },
          ],
        })}
      />,
    );
    const links = within(screen.getByRole("list", { name: "Accounts and UGC deals" })).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual(["@maya.chen", "@maya.boosted· Boosted · no longer synced"]);
    expect(links[0]).toHaveAttribute("title", "Synced 3h ago");
  });

  // Round 2: a live failing @x and a legacy partner @x must read as the live row.
  it("View-as: a handle a live row also holds is never marked boosted", () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...props({
          readOnly: true,
          partnerAccounts: [{ id: "p1", platform: "INSTAGRAM", username: "maya.studio", lastSyncedAt: null }],
          studentAccounts: [row({ id: "a1", username: "maya.studio", sync: failing("provider", NOV_2) })],
          accounts: [{ platform: "INSTAGRAM", username: "maya.studio", sync: failing("provider", NOV_2) }],
        })}
      />,
    );
    const chip = screen.getByRole("link", { name: /@maya\.studio on Instagram, sync failing/ });
    expect(chip).toHaveTextContent("@maya.studio· Sync failing");
    expect(chip).not.toHaveTextContent("Boosted");
  });

  it("View-as: a failing account's chip is amber and says so", () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...props({ readOnly: true, accounts: [{ platform: "INSTAGRAM", username: "maya.studio", sync: failing("provider", NOV_2) }] })}
      />,
    );
    const chip = screen.getByRole("link", { name: /@maya\.studio on Instagram, sync failing/ });
    expect(chip).toHaveTextContent("@maya.studio· Sync failing");
    expect(chip).toHaveAttribute("title", "Sync failing since Nov 2");
  });
});
