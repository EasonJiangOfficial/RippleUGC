// @vitest-environment jsdom
/**
 * A coach's controls on a student's page (owner, 2026-11-03: "I want to be
 * able to change whatever for them, add deals, change info about deals,
 * connecting accounts via username instead of connecting via oatuh"), driven
 * through the real CreatorIdentityBlock over a stubbed fetch (contract K3):
 *
 *   - the deal panel's compare-and-set: a 409 reloads and the newer version wins
 *   - Add UGC deal: see AddDealPanel.test.tsx (join or create, one slideout)
 *   - Add by username (in a deal's "Link an account"): checked with
 *     normalizeHandle before any request; the server's warning and refusals
 *     show as written
 *   - link, move, delete (tracking-only only), archive, restore
 *   - View-as: every chip, no control
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import type { StudentAccount } from "@/components/org/coach-api";
import { activeDeal, coachDeal } from "./coach-fixtures";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));

import {
  CreatorIdentityBlock,
  type CreatorIdentityBlockProps,
} from "@/components/org/CreatorIdentityBlock";

const V1 = "2026-11-01T10:00:00.000Z";
const V2 = "2026-11-02T09:00:00.000Z";
const SPRING = coachDeal({ id: "d1", name: "Spring Push", description: "Hooks first", dailyVideos: 2, updatedAt: V1 });
const STUDY = coachDeal({ id: "d2", name: "Study Content", updatedAt: V1 });
const ACCOUNTS: StudentAccount[] = [
  { id: "a-ig", platform: "INSTAGRAM", username: "maya.chen", kind: "LOGIN", campaignId: "d1" },
  { id: "a-tt", platform: "TIKTOK", username: "maya.clips", kind: "TRACKING", campaignId: null },
];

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
    deals: [{ id: "d1", name: "Spring Push" }],
    brands: [],
    now: null,
    readOnly: false,
    dealTerms: [SPRING, STUDY],
    activeDeals: [activeDeal(SPRING, { accountCount: 1 }), activeDeal(STUDY)],
    archivedDeals: [{ id: "d-old", name: "Summer Reels", archivedAt: V1 }],
    studentAccounts: ACCOUNTS,
    ...over,
  };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };
type Answer = (call: Call) => Response | undefined;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

/** Every write goes to `answer`; GETs the components make on their own get an empty 404. */
function installFetch(answer: Answer = () => undefined) {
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
      return answer(call) ?? json({ error: "not stubbed" }, 404);
    }),
  );
  return { calls, writes: () => calls.filter((c) => c.method !== "GET") };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the deal editor's compare-and-set", () => {
  it("a 409 shows the sentence, reloads, takes the newer version, and the next save sends it", async () => {
    const { writes } = installFetch((c) => {
      if (c.method !== "PATCH") return undefined;
      return c.body?.expectedUpdatedAt === V1
        ? json({ error: "This UGC deal changed since you opened it." }, 409)
        : json({ deal: { ...SPRING, description: "Theirs", dailyVideos: 4, updatedAt: "2026-11-02T10:00:00.000Z" } });
    });
    const onStale = vi.fn();
    const { rerender } = render(<CreatorIdentityBlock {...props({ onStale })} />);
    fireEvent.click(screen.getByRole("button", { name: /^Spring Push,/ }));
    const dialog = await screen.findByRole("dialog", { name: "Spring Push" });
    const target = within(dialog).getByTestId("budget-target-card");
    fireEvent.click(within(target).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(target).getByLabelText("Posting target"), { target: { value: "5" } });
    fireEvent.click(within(target).getByRole("button", { name: "Save" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "This UGC deal changed since you opened it. We loaded the latest version. Make your change again.",
    );
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(writes()[0].body).toEqual({ dailyVideos: 5, expectedUpdatedAt: V1 });

    // The reload brings the other save's version: the editor takes it.
    const theirs = { ...SPRING, description: "Theirs", dailyVideos: 3, updatedAt: V2 };
    rerender(
      <CreatorIdentityBlock
        {...props({ onStale, dealTerms: [theirs, STUDY], activeDeals: [activeDeal(theirs, { accountCount: 1 }), activeDeal(STUDY)] })}
      />,
    );
    const again = screen.getByRole("dialog", { name: "Spring Push" });
    expect(within(again).getByLabelText("Description")).toHaveValue("Theirs");
    expect(within(again).getByText("3 videos per day")).toBeInTheDocument();
    expect(within(again).getByRole("alert")).toHaveTextContent("This UGC deal changed since you opened it.");

    const target2 = within(again).getByTestId("budget-target-card");
    fireEvent.click(within(target2).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(target2).getByLabelText("Posting target"), { target: { value: "4" } });
    fireEvent.click(within(target2).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1].body).toEqual({ dailyVideos: 4, expectedUpdatedAt: V2 });
    await waitFor(() => expect(within(again).queryByRole("alert")).toBeNull());
  });

  it("revenue tracking saves through the student's pay form, with the version", async () => {
    const { writes } = installFetch((c) =>
      c.method === "PATCH" ? json({ deal: { ...SPRING, paymentPerVideo: 30, updatedAt: V2 } }) : undefined,
    );
    render(<CreatorIdentityBlock {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: /^Spring Push,/ }));
    const revenue = within(await screen.findByRole("dialog")).getByTestId("revenue-tracking-card");
    fireEvent.click(within(revenue).getByRole("button", { name: "Edit" }));
    fireEvent.click(within(revenue).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    const body = writes()[0].body!;
    expect(writes()[0].url).toBe("/api/org/members/maya-1/deals/d1?orgKind=community");
    expect(body.expectedUpdatedAt).toBe(V1);
    expect(body).toHaveProperty("paymentPerVideo");
    expect(body).not.toHaveProperty("name");
  });

  it("Archive asks first, then archives and closes", async () => {
    const { writes } = installFetch((c) => (c.url.endsWith("/archive?orgKind=community") ? json({ ok: true }) : undefined));
    const onDealsChanged = vi.fn();
    render(<CreatorIdentityBlock {...props({ onDealsChanged })} />);
    fireEvent.click(screen.getByRole("button", { name: /^Spring Push,/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Archive UGC deal" }));
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(onDealsChanged).toHaveBeenCalledTimes(1));
    expect(writes()[0]).toMatchObject({ method: "POST", url: "/api/org/members/maya-1/deals/d1/archive?orgKind=community" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

// Adding a deal (join or create) is AddDealPanel.test.tsx.
describe("Archived UGC deals", () => {
  it("the Archived sheet shows when each deal was archived", async () => {
    installFetch();
    render(<CreatorIdentityBlock {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Archived (1)" }));
    const sheet = await screen.findByRole("dialog", { name: "Archived UGC deals" });
    expect(within(sheet).getByText(/^Archived Nov 1/)).toBeInTheDocument();
  });

  it("Archived (n) restores a deal", async () => {
    const { writes } = installFetch((c) => (c.method === "DELETE" ? json({ ok: true }) : undefined));
    const onDealsChanged = vi.fn();
    render(<CreatorIdentityBlock {...props({ onDealsChanged })} />);
    fireEvent.click(screen.getByRole("button", { name: "Archived (1)" }));
    const sheet = await screen.findByRole("dialog", { name: "Archived UGC deals" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Restore Summer Reels" }));
    await waitFor(() => expect(onDealsChanged).toHaveBeenCalledTimes(1));
    expect(writes()[0]).toMatchObject({ method: "DELETE", url: "/api/org/members/maya-1/deals/d-old/archive?orgKind=community" });
  });
});

describe("A deal's accounts: link, move, delete, add by username", () => {
  async function openDeal(name: RegExp) {
    fireEvent.click(screen.getByRole("button", { name }));
    return screen.findByRole("dialog");
  }
  async function openUsernameAdd(name: RegExp = /^Study Content,/) {
    const panel = await openDeal(name);
    fireEvent.click(within(panel).getByTestId("add-by-username"));
    return { panel, form: within(panel).getByTestId("add-by-username-form") };
  }

  it("an invalid username is refused here, before any request", async () => {
    const { writes } = installFetch();
    render(<CreatorIdentityBlock {...props()} />);
    const { form } = await openUsernameAdd();
    expect(within(form).getByText("Tracks posts and views. To post from Ripple, the student logs in to this account.")).toBeInTheDocument();
    fireEvent.click(within(form).getByRole("button", { name: "Add account" }));
    expect(within(form).getByTestId("handle-error")).toHaveTextContent("Enter a username.");
    fireEvent.change(within(form).getByLabelText("Username"), { target: { value: "maya chen!" } });
    expect(within(form).getByTestId("handle-error")).toHaveTextContent(
      "Instagram usernames use only letters, numbers, periods and underscores.",
    );
    expect(within(form).getByRole("button", { name: "Add account" })).toBeDisabled();
    fireEvent.change(within(form).getByLabelText("Username"), { target: { value: "https://www.tiktok.com/@maya.ugc" } });
    expect(within(form).getByTestId("handle-error")).toHaveTextContent("That is not a profile link for Instagram.");
    expect(writes()).toHaveLength(0);
  });

  // Owner, 2026-11-10: "allow me to add youtube ... by username too". It was a
  // dropdown option; every platform is a visible button now.
  it("Add by username shows every trackable platform as a button, Instagram first", async () => {
    installFetch(() => undefined);
    render(<CreatorIdentityBlock {...props({})} />);
    const { form } = await openUsernameAdd();
    const group = within(form).getByRole("group", { name: "Platform" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Instagram", "TikTok", "YouTube"]);
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    fireEvent.click(buttons[2]);
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
  });

  it("a pasted profile link adds the username onto this deal; the server's warning sits on the new row", async () => {
    const warning = "We couldn't find @maya.ugc on TikTok. Check the spelling.";
    const { writes } = installFetch((c) =>
      c.method === "POST"
        ? json({ account: { id: "a-new", platform: "TIKTOK", username: "maya.ugc", kind: "TRACKING", campaignId: "d2" }, warning }, 201)
        : undefined,
    );
    const onStale = vi.fn();
    render(<CreatorIdentityBlock {...props({ onStale })} />);
    const { panel, form } = await openUsernameAdd();
    fireEvent.click(within(within(form).getByRole("group", { name: "Platform" })).getByRole("button", { name: "TikTok" }));
    fireEvent.change(within(form).getByLabelText("Username"), { target: { value: "https://www.tiktok.com/@maya.ugc" } });
    expect(within(form).getByText("Adds @maya.ugc.")).toBeInTheDocument();
    fireEvent.click(within(form).getByRole("button", { name: "Add account" }));

    const rowWarning = await within(panel).findByTestId("account-row-warning");
    expect(rowWarning).toHaveTextContent(warning);
    expect(writes()[0]).toEqual({
      url: "/api/org/members/maya-1/accounts?orgKind=community",
      method: "POST",
      body: { platform: "TIKTOK", handle: "maya.ugc", campaignId: "d2" },
    });
    const rows = within(within(panel).getByTestId("deal-accounts")).getAllByTestId("deal-account-row");
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByText("@maya.ugc")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Tracking only")).toBeInTheDocument();
    expect(within(rows[0]).getByTestId("account-row-warning")).toBe(rowWarning);
    // The form closes once the account is on the deal.
    expect(within(panel).queryByTestId("add-by-username-form")).toBeNull();
    expect(onStale).toHaveBeenCalledTimes(1);
  });

  it("an account on a deal the coach can't change says why, in words, not only a hover title", async () => {
    installFetch();
    render(
      <CreatorIdentityBlock
        {...props({
          studentAccounts: [{ id: "a-yt", platform: "YOUTUBE", username: "maya.studio", kind: "LOGIN", campaignId: "d-program" }],
          deals: [{ id: "d1", name: "Spring Push" }, { id: "d-program", name: "UGM Program" }],
        })}
      />,
    );
    const panel = await openDeal(/^Spring Push,/);
    const row = within(panel).getByTestId("link-account-row");
    expect(row).toHaveAttribute("data-state", "locked");
    expect(row).toHaveTextContent("On UGM Program. Only the student can move it.");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("an account on an ARCHIVED personal deal is not locked: the coach links it here", async () => {
    const { writes } = installFetch((c) =>
      c.method === "PATCH"
        ? json({ account: { id: "a-old", platform: "INSTAGRAM", username: "maya.old", kind: "LOGIN", campaignId: "d2" } })
        : undefined,
    );
    render(
      <CreatorIdentityBlock
        {...props({
          studentAccounts: [{ id: "a-old", platform: "INSTAGRAM", username: "maya.old", kind: "LOGIN", campaignId: "d-old" }],
        })}
      />,
    );
    // It is not on a UGC deal: the line under the chips counts it.
    expect(screen.getByRole("button", { name: "1 account not on a UGC deal" })).toBeInTheDocument();
    const panel = await openDeal(/^Study Content,/);
    const row = within(panel).getByTestId("link-account-row");
    // On an archived deal it is on no UGC deal, as the line above counts it.
    expect(row).toHaveTextContent("Not on a UGC deal (was on Summer Reels, archived)");
    fireEvent.click(within(row).getByRole("button", { name: "Link @maya.old" }));
    await waitFor(() => expect(writes()[0]).toMatchObject({ method: "PATCH", body: { campaignId: "d2" } }));
  });

  it("a handle already connected shows the server's sentence", async () => {
    installFetch((c) =>
      c.method === "POST" ? json({ error: "@maya.chen is already connected.", code: "ALREADY_CONNECTED" }, 409) : undefined,
    );
    render(<CreatorIdentityBlock {...props()} />);
    const { form } = await openUsernameAdd();
    fireEvent.change(within(form).getByLabelText("Username"), { target: { value: "@maya.chen" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add account" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("@maya.chen is already connected.");
  });

  it("links an account to a deal; only a tracking-only account on no deal can be deleted, after a confirm", async () => {
    const { writes } = installFetch((c) => {
      if (c.method === "PATCH") return json({ account: { ...ACCOUNTS[1], campaignId: "d2" } });
      if (c.method === "DELETE") return json({ ok: true });
      return undefined;
    });
    const { rerender } = render(<CreatorIdentityBlock {...props()} />);
    let panel = await openDeal(/^Spring Push,/);
    // The logged-in account is on this deal: Remove from deal, never Delete.
    const login = within(within(panel).getByTestId("deal-accounts")).getByTestId("deal-account-row");
    expect(within(login).queryByRole("button", { name: /Delete/ })).toBeNull();
    expect(within(login).queryByText("Tracking only")).toBeNull();

    const tracking = within(panel).getByTestId("link-account-row");
    fireEvent.click(within(tracking).getByRole("button", { name: "Delete @maya.clips" }));
    expect(within(tracking).getByText("Delete @maya.clips? Its posts and views stay.")).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(tracking).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(within(panel).queryByTestId("link-account-row")).toBeNull());
    expect(writes()[0]).toMatchObject({ method: "DELETE", url: "/api/org/members/maya-1/accounts/a-tt?orgKind=community" });

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    rerender(<CreatorIdentityBlock {...props({ studentAccounts: [...ACCOUNTS] })} />);
    panel = await openDeal(/^Study Content,/);
    fireEvent.click(within(panel).getByRole("button", { name: "Link @maya.clips" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]).toEqual({
      url: "/api/org/members/maya-1/accounts/a-tt?orgKind=community",
      method: "PATCH",
      body: { campaignId: "d2" },
    });
  });
});

describe("View-as (readOnly)", () => {
  it("shows every chip and no control", () => {
    installFetch();
    render(<CreatorIdentityBlock {...props({ readOnly: true, studentAccounts: ACCOUNTS })} />);
    const chips = screen.getByRole("list", { name: "Accounts and UGC deals" });
    expect(within(chips).queryAllByRole("button")).toHaveLength(0);
    // The no-account deal and the tracking-only label still show.
    expect(within(chips).getByText("Study Content")).toBeInTheDocument();
    expect(within(chips).getByText("Spring Push")).toBeInTheDocument();
    expect(within(chips).getByText(/Tracking only/)).toBeInTheDocument();
    for (const id of ["deal-chip", "add-deal", "archived-deals", "unlinked-accounts"]) {
      expect(screen.queryByTestId(id), id).toBeNull();
    }
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
