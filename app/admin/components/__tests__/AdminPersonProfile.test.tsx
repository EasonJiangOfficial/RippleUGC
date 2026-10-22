// @vitest-environment jsdom
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AdminPersonProfile } from "../AdminPersonProfile";
import { AdminPersonProfilesHarness } from "@/app/review/harness/admin-person-profiles/AdminPersonProfilesHarness";

vi.mock("../AdminUserCreditsPanel", () => ({ AdminUserCreditsPanel: () => <div>Guarded adjustment form</div> }));
vi.mock("@/app/admin/components/AdminPersonSheet", () => ({ AdminPersonSheet: ({ person }: { person: { id: string } | null }) => <div data-testid="fixture-sheet">{person?.id}</div> }));

const page = <T,>(rows: T[], total = rows.length, pageNumber = 1) => ({ rows, total, page: pageNumber, pageSize: 25 as const, hasMore: pageNumber * 25 < total });
const editor = (name: string) => ({
  view: "editor", user: { id: name === "Alex" ? "a" : "b", name, email: `${name}@example.com` },
  totals: { jobsAll: 1, marketplaceJobs: 1, orgVideos: 0, legacyJobs: 0, earnedCents: 10000, recordedCents: 10000, providerPaidCents: 2000, failedSendCents: 300, forfeitedCents: 0, withdrawalRequestedCents: 5000, withdrawalSettledCents: 2000, withdrawalCancelledCents: 0, outstandingCents: 8000, reservedCents: 3000, availableCents: 5000 },
  jobs: page([{ id: "job", source: "marketplace", status: "DONE", title: "Cut video", creatorUserId: "creator-a", creatorName: "Maya Chen", orgId: null, at: "2026-09-01T00:00:00Z", earningCents: 10000, earningStatus: "RECORDED" }, { id: "old", source: "legacy", status: "DONE", title: null, creatorUserId: null, creatorName: null, orgId: null, at: "2026-09-01T00:00:00Z", earningCents: null, earningStatus: null }], 26),
  withdrawals: page([]), orgPayNote: "Org rates are current rates, not recorded earnings.",
});
const creator = () => ({
  view: "creator", user: { id: "c", name: "Creator", email: "c@example.com" },
  credits: { balanceCredits: 8, derivedBalanceCredits: 8, inSync: true, grossUsedCredits: 5, refundedCredits: 1, netUsedCredits: 4, byPurpose: [{ purpose: "EDITING", grossUsedCredits: 3, refundedCredits: 0, netUsedCredits: 3 }, { purpose: "PREMIUM_POST", grossUsedCredits: 2, refundedCredits: 1, netUsedCredits: 1 }, { purpose: "BOOSTED_CAMPAIGN", grossUsedCredits: 60, refundedCredits: 0, netUsedCredits: 60 }] },
  ledger: page([{ id: "e", type: "SPEND", action: "PREMIUM_POST", amountCredits: -1, balanceAfterCredits: 8, refType: "POST", refId: "post_123", createdAt: "2026-09-01T00:00:00Z" }]), boosted: { dealCount: 1, activeAccountCount: 2 }, deals: page([{ id: "d", name: "Deal", fulfilment: "BOOSTED", archived: false, boostedAt: null, activeAccountCount: 2 }, { id: "n", name: "Normal deal", fulfilment: "NORMAL", archived: false, boostedAt: null, activeAccountCount: 1 }]),
});
afterEach(() => vi.unstubAllGlobals());

it("loads editor totals and moves through full job history", async () => {
  const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify({ ...editor("Alex"), jobs: String(url).includes("jobsPage=2") ? page([], 26, 2) : editor("Alex").jobs }), { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
  render(<AdminPersonProfile userId="a" view="editor" />);
  expect(await screen.findByText("Alex@example.com")).toBeInTheDocument();
  expect(screen.getByText("Cut video")).toBeInTheDocument();
  expect(screen.getByText("Creator: Maya Chen")).toBeInTheDocument();
  expect(screen.getByText("Creator: Unavailable")).toBeInTheDocument();
  expect(screen.getByText("100", { selector: "dd" })).toBeInTheDocument();
  expect(screen.getByText("$100.00")).toBeInTheDocument();
  expect(screen.getAllByText("$50.00")).toHaveLength(2);
  expect(screen.queryByText("Payout requests", { selector: "h3" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Payout requests" }));
  expect(screen.getByText("Payout requests", { selector: "h3" })).toBeInTheDocument();
  expect(screen.queryByText("Cut video")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Jobs" }));
  expect(screen.getByText("Cut video")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Accounting notes"));
  expect(screen.getByText(/Provider marked paid:/)).toHaveTextContent("20 credits");
  fireEvent.click(screen.getByRole("button", { name: "Next jobs page" }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("jobsPage=2"), expect.anything()));
});

it("clears the old person while switching identities", async () => {
  let resolveSecond!: (value: Response) => void;
  const fetcher = vi.fn((url: string) => String(url).includes("/b?") ? new Promise<Response>((resolve) => { resolveSecond = resolve; }) : Promise.resolve(new Response(JSON.stringify(editor("Alex")))));
  vi.stubGlobal("fetch", fetcher);
  const result = render(<AdminPersonProfile userId="a" view="editor" />);
  expect(await screen.findByText("Alex@example.com")).toBeInTheDocument();
  result.rerender(<AdminPersonProfile userId="b" view="editor" />);
  expect(screen.queryByText("Alex@example.com")).toBeNull();
  resolveSecond(new Response(JSON.stringify(editor("Blair"))));
  expect(await screen.findByText("Blair@example.com")).toBeInTheDocument();
});

it("shows creator usage, deals, and guarded adjustment on demand", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(creator()))));
  render(<AdminPersonProfile userId="c" view="creator" />);
  expect(await screen.findByText("c@example.com")).toBeInTheDocument();
  expect(screen.getByText("Editing")).toBeInTheDocument();
  expect(screen.getByText("Posting")).toBeInTheDocument();
  // SPEC CHANGE 2026-10-22 (review UI-4): history of a retired boosted deal
  // reads as ended, never "Boosted".
  expect(screen.getByText("Deal setup (ended)")).toBeInTheDocument();
  expect(screen.queryByText(/boosted/i)).toBeNull();
  expect(screen.queryByText("Deal")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Ledger" }));
  expect(screen.getByText(/post_123/)).toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole("tab", { name: "Ledger" }), { key: "ArrowRight" });
  expect(screen.getByRole("tab", { name: "UGC deals" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByText("Deal")).toBeInTheDocument();
  // SPEC CHANGE 2026-10-22 (review UI-4): no "partner" accounts any more.
  expect(screen.getByText("2 connected accounts")).toBeInTheDocument();
  expect(screen.queryByText(/partner/i)).toBeNull();
  expect(screen.getByText("1 connected account")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Usage" }));
  fireEvent.click(screen.getByText("Adjust credits"));
  expect(screen.getByText("Guarded adjustment form")).toBeInTheDocument();
});

it("offers a retry after a failed report request", async () => {
  const fetcher = vi.fn()
    .mockRejectedValueOnce(new Error("Network unavailable"))
    .mockResolvedValueOnce(new Response(JSON.stringify(creator())));
  vi.stubGlobal("fetch", fetcher);
  render(<AdminPersonProfile userId="c" view="creator" />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Network unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("c@example.com")).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("installs the visual fixture before its sheet and restores fetch on cleanup", async () => {
  const originalFetch = vi.fn(async () => { throw new Error("Real fetch reached"); });
  vi.stubGlobal("fetch", originalFetch);
  const result = render(<StrictMode><AdminPersonProfilesHarness view="creator" state="ready" dark={false} tab={null} /></StrictMode>);
  expect(await screen.findByTestId("fixture-sheet")).toHaveTextContent("visual-person");
  const response = await fetch("/api/admin/people/visual-person?view=creator");
  expect(response.ok).toBe(true);
  await expect(fetch("/api/admin/people/visual-person", { method: "POST" })).rejects.toThrow("Fixture blocks mutations");
  result.unmount();
  expect(window.fetch).toBe(originalFetch);
  expect(originalFetch).not.toHaveBeenCalled();
});
