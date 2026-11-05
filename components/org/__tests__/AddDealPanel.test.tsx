// @vitest-environment jsdom
/**
 * A coach adds a UGC deal for a student (owner, 2026-11-04: "why isn't there a
 * selector of pre-existing open deals? It should just match the same type of
 * flow as when you create a normal UGC campaign traditionally on the creator
 * side"). Driven through the real CreatorIdentityBlock over a stubbed fetch:
 *
 *   - Join a UGC deal (default) / Create your own, in one slideout
 *   - the open deals the student can join, searchable
 *   - brand-sponsored: the brand's terms, read-only; tracking-only accounts off
 *   - not sponsored: editable and prefilled; only what the coach changed is sent
 *   - Create: every field, pay and accounts in ONE POST; the plan cap's sentence
 *   - success: the new chip is selected and its deal panel opens (a brand's
 *     deal once the refetch lists it); accounts the server did not move are listed
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import { PREVIEW_LOAD_TIMEOUT_MS } from "@/components/campaigns/wizard/join-wizard-core";
import { DEFAULT_COLOR } from "@/components/ui/ColorPicker";
import { DEAL_EDITABLE_FIELDS } from "@/lib/campaigns/deal-fields";
import type { JoinableDeal, StudentAccount } from "@/components/org/coach-api";
import { activeDeal, brandDeal, coachDeal } from "./coach-fixtures";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));

import { CreatorIdentityBlock, type CreatorIdentityBlockProps } from "@/components/org/CreatorIdentityBlock";

const V1 = "2026-11-01T10:00:00.000Z";
const V2 = "2026-11-02T09:00:00.000Z";
const SPRING = coachDeal({ id: "d1", name: "Spring Push", updatedAt: V1 });
const ACME = brandDeal({ id: "d-brand", name: "Acme Q4 Launch", updatedAt: V1 });

const ACCOUNTS: StudentAccount[] = [
  { id: "a-ig", platform: "INSTAGRAM", username: "maya.chen", kind: "LOGIN", campaignId: "d1" },
  { id: "a-tt", platform: "TIKTOK", username: "maya.clips", kind: "TRACKING", campaignId: null },
  // On the community's own program row: only the student moves it.
  { id: "a-yt", platform: "YOUTUBE", username: "maya.studio", kind: "LOGIN", campaignId: "d-program" },
];

function joinable(over: Partial<JoinableDeal> & Pick<JoinableDeal, "id" | "name">): JoinableDeal {
  return {
    description: null,
    color: "#7c3aed",
    logoUrl: null,
    brandLabel: "Ripple UGC deal",
    niche: null,
    brandSponsored: false,
    paymentPerVideo: null,
    basePayMinViews: 0,
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    viewBonuses: [],
    viewBonusMode: "REPLACE",
    cpmTiers: [],
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    viewAggregationMode: "HIGHEST",
    viewFreezeDays: null,
    retainerEnabled: false,
    retainerAmount: null,
    flatRateEnabled: false,
    flatRateAmount: null,
    defaultHashtags: null,
    dailyVideos: 1,
    ...over,
  };
}

const GLOW = joinable({
  id: "m-glow",
  name: "Glow Serum Launch",
  brandLabel: "Lumi Skin",
  niche: "Beauty",
  brandSponsored: true,
  paymentPerVideo: 30,
  basePayMinViews: 1000,
  viewBonuses: [
    { views: 50_000, bonus: 20 },
    { views: 250_000, bonus: 75 },
  ],
  defaultHashtags: "#lumiskin #ad",
  dailyVideos: 2,
});
const CAMPUS = joinable({
  id: "m-campus",
  name: "Campus Creators",
  niche: "Education",
  cpmRate: 1.5,
  cpmCapViews: 500_000,
  defaultHashtags: "#studytok #campus",
});
// A retainer and a 30-day freeze: neither is on the creator card, both are the master's.
const PAID = joinable({
  id: "m-paid",
  name: "Retainer Crew",
  paymentPerVideo: 12,
  retainerEnabled: true,
  retainerAmount: 500,
  viewFreezeDays: 30,
  defaultHashtags: "#crew",
});
const SNACK = joinable({ id: "m-snack", name: "Snack Swap", brandLabel: "Crunchly", brandSponsored: true });
const JOINABLE = [GLOW, CAMPUS, SNACK];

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
    accounts: [{ platform: "INSTAGRAM", username: "maya.chen", profileUrl: null }],
    deals: [
      { id: "d1", name: "Spring Push" },
      { id: "d-brand", name: "Acme Q4 Launch" },
      { id: "d-program", name: "UGM Program" },
    ],
    brands: [],
    now: null,
    readOnly: false,
    dealTerms: [SPRING],
    activeDeals: [ACME, activeDeal(SPRING, { accountCount: 1 })],
    archivedDeals: [],
    studentAccounts: ACCOUNTS,
    ...over,
  };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };
type Answer = (call: Call) => Response | undefined;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

const JOINABLE_URL = "/api/org/members/maya-1/joinable?orgKind=community";
const JOIN_URL = "/api/org/members/maya-1/deals/join?orgKind=community";
const CREATE_URL = "/api/org/members/maya-1/deals?orgKind=community";

/** The joinable list answers by default; every write goes to `answer`. */
function installFetch(answer: Answer = () => undefined, deals: JoinableDeal[] = JOINABLE) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = {
        url: String(input),
        method: init?.method ?? "GET",
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      };
      calls.push(call);
      if (call.url.startsWith("/api/org/member-statuses")) return json({ statuses: [] });
      const answered = answer(call);
      if (answered) return answered;
      if (call.url === JOINABLE_URL && call.method === "GET") return json({ deals });
      return json({ error: "not stubbed" }, 404);
    }),
  );
  return { calls, writes: () => calls.filter((c) => c.method !== "GET") };
}

beforeEach(() => {
  vi.clearAllMocks();
});

async function openPanel() {
  fireEvent.click(screen.getByRole("button", { name: "Add UGC deal" }));
  return screen.findByRole("dialog", { name: "Add a UGC deal for Maya" });
}

async function joinTab(dialog: HTMLElement) {
  const tab = within(dialog).getByRole("tabpanel", { name: "Join a UGC deal" });
  await within(tab).findAllByTestId("joinable-row");
  return tab;
}

function pick(tab: HTMLElement, name: string) {
  fireEvent.click(within(tab).getByRole("button", { name: new RegExp(name) }));
}

describe("one slideout, the creator's two tabs", () => {
  it("opens on Join a UGC deal; Create your own keeps what was typed across switches", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...props()} />);
    const dialog = await openPanel();
    const tabs = within(dialog).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Join a UGC deal", "Create your own"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    const panelOf = (name: string) => dialog.querySelector<HTMLElement>(`[role="tabpanel"][aria-label="${name}"]`)!;
    expect(panelOf("Create your own")).not.toBeVisible();

    fireEvent.click(tabs[1]);
    const create = within(dialog).getByRole("tabpanel", { name: "Create your own" });
    expect(create).toBeVisible();
    expect(panelOf("Join a UGC deal")).not.toBeVisible();
    fireEvent.change(within(create).getByLabelText("Name"), { target: { value: "Back to School" } });

    fireEvent.click(tabs[0]);
    fireEvent.click(tabs[1]);
    expect(within(create).getByLabelText("Name")).toHaveValue("Back to School");
  });

  it("lists the open deals the student can join, each with the creator's pay line, and search filters them", async () => {
    const { calls } = installFetch();
    render(<CreatorIdentityBlock {...props()} />);
    const tab = await joinTab(await openPanel());
    expect(calls.some((c) => c.url === JOINABLE_URL && c.method === "GET")).toBe(true);
    const rows = within(tab).getAllByTestId("joinable-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("Glow Serum Launch");
    expect(rows[0]).toHaveTextContent("Beauty");
    expect(rows[0]).toHaveTextContent("Lumi Skin");
    expect(rows[0]).toHaveTextContent("$30/video · min 1K views");
    expect(rows[1]).toHaveTextContent("$1.5 per 1K views · cap 500K");
    expect(rows[2]).toHaveTextContent("No base pay set");
    // The creator's card shows the view bonuses in the list too.
    expect(rows[0]).toHaveTextContent("Bonuses: 50K → +$20 · 250K → +$75");
    expect(rows[1]).not.toHaveTextContent("Bonuses");

    const search = within(tab).getByRole("searchbox", { name: "Search open UGC deals" });
    fireEvent.change(search, { target: { value: "beauty" } });
    expect(within(tab).getAllByTestId("joinable-row").map((r) => r.textContent)).toEqual([
      expect.stringContaining("Glow Serum Launch"),
    ]);
    fireEvent.change(search, { target: { value: "crunch" } });
    expect(within(tab).getAllByTestId("joinable-row")).toHaveLength(1);
    expect(within(tab).getByTestId("joinable-row")).toHaveTextContent("Snack Swap");
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(within(tab).queryAllByTestId("joinable-row")).toHaveLength(0);
    expect(within(tab).getByText(/No UGC deals match/)).toBeInTheDocument();
  });

  it("no open deals: says so, and the link opens Create your own", async () => {
    installFetch(undefined, []);
    render(<CreatorIdentityBlock {...props()} />);
    const dialog = await openPanel();
    const tab = within(dialog).getByRole("tabpanel", { name: "Join a UGC deal" });
    expect(await within(tab).findByText("No open UGC deals to join right now.")).toBeInTheDocument();
    fireEvent.click(within(tab).getByRole("button", { name: "create your own" }));
    expect(within(dialog).getByRole("tab", { name: "Create your own" })).toHaveAttribute("aria-selected", "true");
  });

  it("a failed list says so, and Retry loads it again", async () => {
    let fail = true;
    installFetch((c) => (c.url === JOINABLE_URL && fail ? json({ error: "boom" }, 500) : undefined));
    render(<CreatorIdentityBlock {...props()} />);
    const dialog = await openPanel();
    const tab = within(dialog).getByRole("tabpanel", { name: "Join a UGC deal" });
    expect(await within(tab).findByText("Couldn't load open UGC deals.")).toBeInTheDocument();
    fail = false;
    fireEvent.click(within(tab).getByRole("button", { name: "Retry" }));
    expect(await within(tab).findAllByTestId("joinable-row")).toHaveLength(3);
  });
});

describe("the open list never hangs, and a prefill over the hashtag limit can be trimmed", () => {
  it("a list request that never answers ends in the error card with Retry", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      installFetch((c) => (c.url === JOINABLE_URL ? (new Promise<Response>(() => {}) as unknown as Response) : undefined));
      render(<CreatorIdentityBlock {...props()} />);
      const dialog = await openPanel();
      const tab = within(dialog).getByRole("tabpanel", { name: "Join a UGC deal" });
      expect(within(tab).getByText("Loading open UGC deals…")).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(PREVIEW_LOAD_TIMEOUT_MS);
      });
      expect(within(tab).getByText("Couldn't load open UGC deals.")).toBeInTheDocument();
      expect(within(tab).getByRole("button", { name: "Retry" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a master with more than 5 hashtags: removing one is allowed, adding one is not", async () => {
    const many = joinable({ id: "m-many", name: "Many Tags", defaultHashtags: "#aa #bb #cc #dd #ee #ff" });
    installFetch(undefined, [many]);
    render(<CreatorIdentityBlock {...props()} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Many Tags");
    const input = within(tab).getByLabelText("Hashtags & @mentions");
    fireEvent.change(input, { target: { value: "#aa #bb #cc #dd #ee #ff #gg" } });
    expect(input).toHaveValue("#aa #bb #cc #dd #ee #ff");
    // One character at a time: still six tags, but not more than before.
    fireEvent.change(input, { target: { value: "#aa #bb #cc #dd #ee #f" } });
    expect(input).toHaveValue("#aa #bb #cc #dd #ee #f");
    fireEvent.change(input, { target: { value: "#aa #bb #cc #dd #ee" } });
    expect(input).toHaveValue("#aa #bb #cc #dd #ee");
  });
});

describe("joining a brand-sponsored deal", () => {
  it("shows the brand's terms read-only and sends no edits", async () => {
    const { writes } = installFetch((c) =>
      c.url === JOIN_URL
        ? json({ deal: { id: "r-glow", name: "Glow Serum Launch", brandSponsored: true, updatedAt: V2 } }, 201)
        : undefined,
    );
    render(<CreatorIdentityBlock {...props()} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Glow Serum Launch");

    const terms = within(tab).getByTestId("sponsored-terms");
    expect(terms).toHaveTextContent("The brand sets these terms.");
    expect(terms).toHaveTextContent("#lumiskin #ad");
    // The whole pay structure, read-only, once: not on the picked row as well.
    const pay = within(tab).getByTestId("sponsored-pay");
    expect(pay).toHaveTextContent("$30.00 / video · from 1,000 views");
    expect(pay).toHaveTextContent("50K");
    expect(within(pay).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(pay).queryAllByRole("spinbutton")).toHaveLength(0);
    const row = within(tab).getByTestId("joinable-picked");
    expect(row).not.toHaveTextContent("$30");
    expect(row).not.toHaveTextContent("50K");
    expect(within(terms).getByText("Posts per day").nextSibling).toHaveTextContent("2");
    // Nothing to edit: no name, no pay form, no inputs in the terms.
    expect(within(tab).queryByLabelText("Name")).toBeNull();
    expect(within(tab).queryByTestId("add-deal-revenue")).toBeNull();
    expect(within(terms).queryAllByRole("textbox")).toHaveLength(0);

    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ url: JOIN_URL, method: "POST", body: { masterId: "m-glow" } });
  });

  it("tracking-only accounts are off with the reason; a locked one says why; another deal's account moves", async () => {
    const { writes } = installFetch((c) =>
      c.url === JOIN_URL
        ? json({ deal: { id: "r-glow", name: "Glow Serum Launch", brandSponsored: true, updatedAt: V2 } }, 201)
        : undefined,
    );
    render(<CreatorIdentityBlock {...props()} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Glow Serum Launch");
    const accounts = within(tab).getByTestId("add-deal-accounts");

    expect(within(accounts).getByTestId("tracking-blocked-note")).toHaveTextContent(
      "Tracking-only accounts can't go on a brand-sponsored UGC deal.",
    );
    const tracking = within(accounts).getByRole("checkbox", { name: /@maya\.clips/ });
    expect(tracking).toBeDisabled();
    const locked = within(accounts).getByRole("checkbox", { name: /@maya\.studio/ });
    expect(locked).toBeDisabled();
    expect(within(accounts).getByText("On UGM Program. Only the student can move it.")).toBeInTheDocument();

    const moves = within(accounts).getByRole("checkbox", { name: /@maya\.chen/ });
    expect(moves).toBeEnabled();
    expect(within(accounts).getByText("On Spring Push")).toBeInTheDocument();
    fireEvent.click(moves);
    expect(within(accounts).getByText("On Spring Push; it will move here.")).toBeInTheDocument();

    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ masterId: "m-glow", accountIds: ["a-ig"] });
  });

  it("a retainer and tiered CPM the brand pays are shown, not 'No base pay set'", async () => {
    const tiered = joinable({
      id: "m-tier",
      name: "Tiered Brand",
      brandSponsored: true,
      cpmTiers: [{ views: 1000, ratePerUnit: 2 }],
      retainerEnabled: true,
      retainerAmount: 500,
    });
    installFetch(undefined, [tiered]);
    render(<CreatorIdentityBlock {...props()} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Tiered Brand");
    const pay = within(tab).getByTestId("sponsored-pay");
    expect(pay).toHaveTextContent("$500.00");
    expect(pay).toHaveTextContent(/CPM/);
  });

  it("an account picked while usable but no longer usable at send is dropped", async () => {
    const { writes } = installFetch((c) =>
      c.url === JOIN_URL
        ? json({ deal: { id: "r-glow", name: "Glow Serum Launch", brandSponsored: true, updatedAt: V2 } }, 201)
        : undefined,
    );
    const free: StudentAccount = { id: "a-new", platform: "INSTAGRAM", username: "maya.new", kind: "LOGIN", campaignId: null };
    const { rerender } = render(<CreatorIdentityBlock {...props({ studentAccounts: [...ACCOUNTS, free] })} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Glow Serum Launch");
    fireEvent.click(within(tab).getByRole("checkbox", { name: /@maya\.chen/ }));
    fireEvent.click(within(tab).getByRole("checkbox", { name: /@maya\.new/ }));
    // A refetch: the new account is now tracking-only (re-added by handle).
    rerender(<CreatorIdentityBlock {...props({ studentAccounts: [...ACCOUNTS, { ...free, kind: "TRACKING" }] })} />);
    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ masterId: "m-glow", accountIds: ["a-ig"] });
  });

  it("a tracking-only account on another deal still says which one", async () => {
    installFetch();
    const onDeal: StudentAccount = { ...ACCOUNTS[1], campaignId: "d1" };
    render(<CreatorIdentityBlock {...props({ studentAccounts: [ACCOUNTS[0], onDeal, ACCOUNTS[2]] })} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Glow Serum Launch");
    const accounts = within(tab).getByTestId("add-deal-accounts");
    const row = within(accounts).getByRole("checkbox", { name: /@maya\.clips/ }).closest("li")!;
    expect(row).toHaveAttribute("data-state", "tracking-blocked");
    expect(row).toHaveTextContent("On Spring Push");
  });

  it("success: the panel closes; once the refetch lists it, its chip is selected and its read-only panel opens", async () => {
    installFetch((c) =>
      c.url === JOIN_URL
        ? json({ deal: { id: "r-glow", name: "Glow Serum Launch", brandSponsored: true, updatedAt: V2 } }, 201)
        : undefined,
    );
    const onDealsChanged = vi.fn();
    const { rerender } = render(<CreatorIdentityBlock {...props({ onDealsChanged })} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Glow Serum Launch");
    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));

    await waitFor(() => expect(onDealsChanged).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("UGC deal joined");
    // A brand's join answers with no terms: nothing opens until the payload has it.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const glow = brandDeal({ id: "r-glow", name: "Glow Serum Launch", updatedAt: V2 });
    rerender(<CreatorIdentityBlock {...props({ onDealsChanged, activeDeals: [ACME, glow, activeDeal(SPRING, { accountCount: 1 })] })} />);
    const chip = screen.getByRole("button", { name: "Glow Serum Launch, 0 accounts" });
    expect(chip).toHaveAttribute("data-deal-id", "r-glow");
    expect(chip).toHaveAttribute("data-selected", "true");
    const panel = await screen.findByRole("dialog", { name: "Glow Serum Launch" });
    expect(within(panel).getByTestId("deal-terms-readonly")).toHaveTextContent("The brand sets these terms.");
  });
});

describe("joining a deal that is not sponsored", () => {
  it("prefills every field; sends only what the coach changed, with the accounts; then opens the editor", async () => {
    const replica = coachDeal({
      id: "r-campus",
      name: "Campus Creators (Maya)",
      dailyVideos: 2,
      cpmRate: 1.5,
      cpmCapViews: 500_000,
      updatedAt: V2,
    });
    const { writes } = installFetch((c) =>
      c.url === JOIN_URL ? json({ deal: { ...replica, brandSponsored: false } }, 201) : undefined,
    );
    const onDealsChanged = vi.fn();
    render(<CreatorIdentityBlock {...props({ onDealsChanged })} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Campus Creators");

    expect(within(tab).getByLabelText("Name")).toHaveValue("Campus Creators");
    expect(within(tab).getByLabelText("Posts per day")).toHaveValue(1);
    expect(within(tab).getByLabelText("Hashtags & @mentions")).toHaveValue("#studytok #campus");
    expect(within(tab).getByLabelText("CPM rate")).toHaveValue("1.5");
    expect(within(tab).getByLabelText("CPM cap views")).toHaveValue("500000");

    fireEvent.change(within(tab).getByLabelText("Name"), { target: { value: "Campus Creators (Maya)" } });
    fireEvent.click(within(tab).getByRole("button", { name: "More posts per day" }));
    fireEvent.click(within(tab).getByRole("checkbox", { name: /@maya\.clips/ }));
    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    // Exact: the untouched pay form (bonus mode, retainer, flat rate...) is
    // never sent, so it can't overwrite the deal's own values.
    expect(writes()[0]).toEqual({
      url: JOIN_URL,
      method: "POST",
      body: { masterId: "m-campus", edits: { name: "Campus Creators (Maya)", dailyVideos: 2 }, accountIds: ["a-tt"] },
    });

    expect(await screen.findByRole("dialog", { name: "Campus Creators (Maya)" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add a UGC deal for Maya" })).toBeNull());
    expect(onDealsChanged).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith("UGC deal joined");
  });

  it("a changed hashtag line is sent as defaultHashtags; clearing it sends null", async () => {
    const { writes } = installFetch((c) => (c.url === JOIN_URL ? json({ error: "nope" }, 400) : undefined));
    render(<CreatorIdentityBlock {...props()} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Campus Creators");
    fireEvent.change(within(tab).getByLabelText("Hashtags & @mentions"), { target: { value: "#finals #campus" } });
    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ masterId: "m-campus", edits: { defaultHashtags: "#finals #campus" } });

    fireEvent.change(within(tab).getByLabelText("Hashtags & @mentions"), { target: { value: "" } });
    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1].body).toEqual({ masterId: "m-campus", edits: { defaultHashtags: null } });
  });

  it("shows the master's REAL pay, sends nothing when left alone, and sends a choice that equals the form default", async () => {
    const { writes } = installFetch((c) => (c.url === JOIN_URL ? json({ error: "nope" }, 400) : undefined), [PAID]);
    render(<CreatorIdentityBlock {...props()} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Retainer Crew");

    // Not the form's defaults: the master's retainer and freeze window.
    expect(within(tab).getByRole("button", { name: "Retainer" })).toHaveAttribute("aria-pressed", "true");
    expect(within(tab).getByLabelText("Retainer amount")).toHaveValue("500");
    expect(within(tab).getByLabelText("View freeze days")).toHaveValue("30");

    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ masterId: "m-paid" });

    // Retainer off IS the form's default value. It must still be sent, or the
    // replica silently keeps the master's retainer.
    fireEvent.click(within(tab).getByRole("button", { name: "Retainer" }));
    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1].body).toEqual({ masterId: "m-paid", edits: { retainerEnabled: false, retainerAmount: null } });
  });

  it("a changed pay field is sent", async () => {
    const { writes } = installFetch((c) => (c.url === JOIN_URL ? json({ error: "nope" }, 400) : undefined));
    render(<CreatorIdentityBlock {...props()} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Campus Creators");
    fireEvent.change(within(tab).getByLabelText("Base pay per video"), { target: { value: "20" } });
    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ masterId: "m-campus", edits: { paymentPerVideo: 20 } });
    // A refusal stays on screen as the server wrote it.
    expect(await within(tab).findByRole("alert")).toHaveTextContent("nope");
  });

  it("already joined: the server's sentence", async () => {
    installFetch((c) => (c.url === JOIN_URL ? json({ error: "They already have this UGC deal." }, 409) : undefined));
    render(<CreatorIdentityBlock {...props()} />);
    const tab = await joinTab(await openPanel());
    pick(tab, "Campus Creators");
    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));
    expect(await within(tab).findByTestId("add-deal-error")).toHaveTextContent("They already have this UGC deal.");
    expect(screen.getByRole("dialog", { name: "Add a UGC deal for Maya" })).toBeInTheDocument();
  });

  it("accounts the server did not move are listed; Done closes and opens the editor", async () => {
    const replica = coachDeal({ id: "r-campus", name: "Campus Creators", updatedAt: V2 });
    installFetch((c) =>
      c.url === JOIN_URL
        ? json(
            {
              deal: { ...replica, brandSponsored: false },
              bindErrors: [{ accountId: "a-ig", error: "This account changed since you opened it." }],
            },
            201,
          )
        : undefined,
    );
    const onDealsChanged = vi.fn();
    render(<CreatorIdentityBlock {...props({ onDealsChanged })} />);
    const dialog = await openPanel();
    const tab = await joinTab(dialog);
    pick(tab, "Campus Creators");
    fireEvent.click(within(tab).getByRole("checkbox", { name: /@maya\.chen/ }));
    fireEvent.click(within(tab).getByRole("button", { name: "Join for Maya" }));

    const result = await within(dialog).findByTestId("add-deal-bind-errors");
    expect(result).toHaveTextContent("Campus Creators is joined.");
    // A partial add says so in the panel; no success toast beside it.
    expect(toast.success).not.toHaveBeenCalled();
    expect(result).toHaveTextContent("@maya.chen: This account changed since you opened it.");
    // The deal exists: the page refetches now, before Done.
    expect(onDealsChanged).toHaveBeenCalledTimes(1);
    fireEvent.click(within(result).getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("dialog", { name: "Campus Creators" })).toBeInTheDocument();
  });
});

describe("Create your own", () => {
  async function createTab() {
    const dialog = await openPanel();
    fireEvent.click(within(dialog).getByRole("tab", { name: "Create your own" }));
    return within(dialog).getByRole("tabpanel", { name: "Create your own" });
  }

  it("ONE POST carries every field, the pay terms and the accounts; then the editor opens on the chip", async () => {
    const created = coachDeal({ id: "d-new", name: "Back to School", dailyVideos: 2, paymentPerVideo: 25, updatedAt: V2 });
    const { writes } = installFetch((c) => (c.url === CREATE_URL ? json({ deal: created }, 201) : undefined));
    const onDealsChanged = vi.fn();
    const { rerender } = render(<CreatorIdentityBlock {...props({ onDealsChanged })} />);
    const tab = await createTab();

    const add = within(tab).getByRole("button", { name: "Add UGC deal" });
    expect(add).toBeDisabled();
    const consoleError = vi.spyOn(console, "error");
    fireEvent.change(within(tab).getByLabelText("Name"), { target: { value: " Back to School " } });
    fireEvent.click(within(tab).getByRole("button", { name: "More posts per day" }));
    fireEvent.change(within(tab).getByLabelText("Hashtags & @mentions"), { target: { value: "#bts" } });
    fireEvent.change(within(tab).getByLabelText("Base pay per video"), { target: { value: "25" } });
    // Tracking-only is fine on the student's own deal.
    expect(within(tab).getByRole("checkbox", { name: /@maya\.clips/ })).toBeEnabled();
    expect(within(tab).queryByTestId("tracking-blocked-note")).toBeNull();
    fireEvent.click(within(tab).getByRole("checkbox", { name: /@maya\.chen/ }));
    fireEvent.click(within(tab).getByRole("checkbox", { name: /@maya\.clips/ }));
    expect(within(tab).getByRole("checkbox", { name: /@maya\.studio/ })).toBeDisabled();
    fireEvent.click(add);

    await waitFor(() => expect(writes()).toHaveLength(1));
    const call = writes()[0];
    expect(call.url).toBe(CREATE_URL);
    expect(call.method).toBe("POST");
    expect(call.body).toMatchObject({
      name: "Back to School",
      color: DEFAULT_COLOR,
      dailyVideos: 2,
      defaultHashtags: "#bts",
      paymentPerVideo: 25,
      basePayMinViews: 0,
      viewBonuses: [],
      retainerEnabled: false,
      flatRateEnabled: false,
      accountIds: ["a-ig", "a-tt"],
    });
    // The route is strict: nothing outside the deal's editable fields and accountIds.
    const allowed = new Set<string>([...DEAL_EDITABLE_FIELDS, "accountIds"]);
    expect(Object.keys(call.body!).filter((k) => !allowed.has(k))).toEqual([]);

    expect(await screen.findByRole("dialog", { name: "Back to School" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add a UGC deal for Maya" })).toBeNull());
    expect(onDealsChanged).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith("UGC deal added");
    // The editor and the add panel are siblings: their keys never collide.
    expect(consoleError.mock.calls.flat().join(" ")).not.toMatch(/same key/);
    consoleError.mockRestore();
    // The reload brings the new deal: its chip is selected.
    rerender(
      <CreatorIdentityBlock
        {...props({
          onDealsChanged,
          dealTerms: [SPRING, created],
          activeDeals: [ACME, activeDeal(created, { accountCount: 2 }), activeDeal(SPRING)],
        })}
      />,
    );
    const chip = screen.getByRole("button", { name: "Back to School, 2 accounts" });
    expect(chip).toHaveAttribute("data-selected", "true");
    expect(screen.getByRole("button", { name: "Spring Push, 0 accounts" })).not.toHaveAttribute("data-selected");
  });

  it("no accounts picked and no hashtags: neither key is sent", async () => {
    const { writes } = installFetch((c) =>
      c.url === CREATE_URL ? json({ deal: coachDeal({ id: "d-new", name: "Solo" }) }, 201) : undefined,
    );
    render(<CreatorIdentityBlock {...props()} />);
    const tab = await createTab();
    fireEvent.change(within(tab).getByLabelText("Name"), { target: { value: "Solo" } });
    fireEvent.click(within(tab).getByRole("button", { name: "Add UGC deal" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).not.toHaveProperty("accountIds");
    expect(writes()[0].body).not.toHaveProperty("defaultHashtags");
  });

  it("the pay write was lost: the deal is added, but the panel says the pay did not save", async () => {
    const created = coachDeal({ id: "d-new", name: "Back to School", updatedAt: V2 });
    const sentence = "This UGC deal changed since you opened it.";
    installFetch((c) => (c.url === CREATE_URL ? json({ deal: created, bindErrors: [], payError: sentence }, 201) : undefined));
    const onDealsChanged = vi.fn();
    render(<CreatorIdentityBlock {...props({ onDealsChanged })} />);
    const tab = await createTab();
    fireEvent.change(within(tab).getByLabelText("Name"), { target: { value: "Back to School" } });
    fireEvent.change(within(tab).getByLabelText("Base pay per video"), { target: { value: "25" } });
    fireEvent.click(within(tab).getByRole("button", { name: "Add UGC deal" }));

    const dialog = screen.getByRole("dialog", { name: "Add a UGC deal for Maya" });
    const result = await within(dialog).findByTestId("add-deal-bind-errors");
    expect(result).toHaveTextContent("Back to School is added, but its pay did not save.");
    expect(within(result).getByTestId("add-deal-pay-error")).toHaveTextContent(sentence);
    expect(result).not.toHaveTextContent("These accounts did not move");
    // The deal exists: the page refetches now, and the panel did not close as a success.
    expect(onDealsChanged).toHaveBeenCalledTimes(1);
    // No "UGC deal added" toast beside a result that says the pay did not save.
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Add a UGC deal for Maya" })).toBeInTheDocument();
    // Done opens the editor, where the pay can be set.
    fireEvent.click(within(result).getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("dialog", { name: "Back to School" })).toBeInTheDocument();
  });

  it("the student's plan cap keeps the panel open with the server's sentence and turns the button off", async () => {
    const sentence = "Maya is on Lite, which includes 1 UGC deal, and they have 1. They can upgrade, or you can archive one.";
    installFetch((c) => (c.url === CREATE_URL ? json({ error: sentence, code: "DEAL_CAP" }, 403) : undefined));
    const onDealsChanged = vi.fn();
    render(<CreatorIdentityBlock {...props({ onDealsChanged })} />);
    const tab = await createTab();
    fireEvent.change(within(tab).getByLabelText("Name"), { target: { value: "Back to School" } });
    fireEvent.click(within(tab).getByRole("button", { name: "Add UGC deal" }));
    expect(await within(tab).findByTestId("add-deal-error")).toHaveTextContent(sentence);
    expect(onDealsChanged).not.toHaveBeenCalled();
    // Another press can only fail the same way.
    expect(within(tab).getByRole("button", { name: "Add UGC deal" })).toBeDisabled();
    expect(within(tab).getByTestId("add-deal-cap-hint")).toHaveTextContent("open that UGC deal from its chip");
  });
});
