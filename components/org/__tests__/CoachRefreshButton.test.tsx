// @vitest-environment jsdom
/**
 * The coach's Refresh on a student's page (owner, 2026-11-05: "allow me to
 * refresh the accounts and videos of each student ... It should just refresh
 * all of the videos across all of the accounts attached to that student").
 * Contract: POST /api/org/members/[id]/refresh?orgKind=community (200 / 429),
 * GET the same path for the day's budget.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { retryAfterLabel } from "@/components/org/coach-api";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));

import { CreatorIdentityBlock, type CreatorIdentityBlockProps } from "@/components/org/CreatorIdentityBlock";
import { MATCH_POLL_MS, MATCH_WAIT_MS } from "@/components/org/coach-api";

const REFRESH_URL = "/api/org/members/c%201/refresh?orgKind=community";
const JOB = "match-refresh-c 1-1-0a1b2c3d";
const MATCH_URL = `${REFRESH_URL}&match=${encodeURIComponent(JOB)}`;

function props(over: Partial<CreatorIdentityBlockProps> = {}): CreatorIdentityBlockProps {
  return {
    orgKind: "community",
    creatorId: "c 1",
    name: "Maya Chen",
    username: "maya.chen",
    image: null,
    joinedAt: "2026-10-14T15:00:00.000Z",
    totalViews: 4400,
    publicProfileUrl: "/portfolio/maya",
    accounts: [],
    deals: [],
    now: null,
    readOnly: false,
    ...over,
  };
}

type Answer = () => Promise<Response> | Response;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function installFetch(
  post: Answer,
  get: Answer = () => json({ remainingToday: 3, lastRefreshedAt: null }),
  match: Answer = () => json({ match: "pending" }),
) {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (url === REFRESH_URL) return method === "POST" ? post() : get();
      if (url === MATCH_URL) return match();
      return json({ statuses: [] });
    }),
  );
  return calls;
}

const OK = { synced: 42, accounts: 6, refreshedAt: new Date().toISOString(), remainingToday: 2 };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Refresh — only on the community coach view", () => {
  it("the coach view has it beside View portfolio", () => {
    installFetch(() => json(OK));
    render(<CreatorIdentityBlock {...props()} />);
    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button.nextElementSibling).toHaveTextContent("View portfolio");
  });

  it.each([
    ["View-as", { readOnly: true }],
    ["the brand twin", { orgKind: "brand" as const }],
  ])("%s has none, and never reads the refresh budget", (_label, over) => {
    const calls = installFetch(() => json(OK));
    render(<CreatorIdentityBlock {...props(over)} />);
    expect(screen.queryByTestId("refresh-student")).toBeNull();
    expect(calls.some((c) => c.url.includes("/refresh"))).toBe(false);
  });

  it("is icon-only on a phone: the label is sr-only below sm, so the name stays", () => {
    installFetch(() => json(OK));
    render(<CreatorIdentityBlock {...props()} />);
    const label = screen.getByText("Refresh");
    expect(label.className).toContain("max-sm:sr-only");
  });
});

// 2026-11-05 review: the phone button was 32x24. Its ::before is a 44x44 hit
// area that does not change how it looks (measured in the browser: all four
// corners of a 44px box land on it, and none reaches View portfolio).
describe("Refresh — the phone hit areas", () => {
  it("Refresh and View portfolio carry an invisible hit area inside a 44px row", () => {
    installFetch(() => json(OK));
    render(<CreatorIdentityBlock {...props()} />);
    const refresh = screen.getByTestId("refresh-student").className.split(/\s+/);
    for (const k of ["relative", "max-sm:before:absolute", "max-sm:before:-inset-y-[11px]", "max-sm:before:-inset-x-[7px]"]) {
      expect(refresh).toContain(k);
    }
    const portfolio = screen.getByRole("link", { name: /View portfolio/ });
    expect(portfolio.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["relative", "max-sm:before:absolute", "max-sm:before:-inset-y-[11px]", "max-sm:before:inset-x-0"]),
    );
    expect(portfolio.parentElement!.className.split(/\s+/)).toContain("max-sm:min-h-11");
  });
});

describe("Refresh — the request and its states", () => {
  it("the title gives the last refresh time and the day's budget from the GET", async () => {
    installFetch(
      () => json(OK),
      () => json({ remainingToday: 3, lastRefreshedAt: new Date(Date.now() - 5 * 60_000).toISOString() }),
    );
    render(<CreatorIdentityBlock {...props()} />);
    const button = screen.getByTestId("refresh-student");
    await waitFor(() => expect(button.title).toBe("Last refreshed 5 minutes ago · 3 refreshes left today"));
  });

  it("POSTs to the student's refresh path; while it runs it is disabled, aria-busy and says Refreshing…", async () => {
    let answer!: (r: Response) => void;
    const calls = installFetch(() => new Promise<Response>((r) => (answer = r)));
    const onRefreshed = vi.fn();
    render(<CreatorIdentityBlock {...props({ onRefreshed })} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const button = await screen.findByRole("button", { name: "Refreshing…" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(calls.filter((c) => c.method === "POST")).toEqual([{ url: REFRESH_URL, method: "POST" }]);
    // A second click while it runs sends nothing.
    fireEvent.click(button);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(onRefreshed).not.toHaveBeenCalled();

    answer(json(OK));
    const idle = await screen.findByRole("button", { name: "Refresh" });
    expect(idle).toBeEnabled();
    expect(idle).not.toHaveAttribute("aria-busy");
  });

  it("success: the Updated toast, then onRefreshed once, and the title moves on", async () => {
    installFetch(() => json(OK));
    const onRefreshed = vi.fn();
    render(<CreatorIdentityBlock {...props({ onRefreshed })} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(onRefreshed).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("Updated 42 videos across 6 accounts");
    expect(screen.getByTestId("refresh-student").title).toMatch(/^Last refreshed .* · 2 refreshes left today$/);
  });

  // Owner, 2026-11-12: "make sure right after refresh of any creator the
  // matching algorithm is working".
  // Owner, 2026-11-16: "when I reload it doesnt autoatmically match the vids
  // for some reason instantly, it should do that, I shouldnt have to refresh".
  // The page used to read the videos ONE more time, 30 s later, and matching
  // that outran that showed unmatched videos until a browser reload.
  describe("matched: false — polls the matching, then reads the videos once", () => {
    const matchReads = (calls: { url: string }[]) => calls.filter((c) => c.url === MATCH_URL).length;

    it("says Matching… while it runs, and reads the videos once it is done", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        let state = "pending";
        const calls = installFetch(() => json({ ...OK, matched: false, matchJobId: JOB }), undefined, () => json({ match: state }));
        const onRefreshed = vi.fn();
        render(<CreatorIdentityBlock {...props({ onRefreshed })} />);
        fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
        // The synced videos show at once; the matching is still running.
        await waitFor(() => expect(onRefreshed).toHaveBeenCalledTimes(1));
        expect(toast.success).toHaveBeenCalledWith("Updated 42 videos across 6 accounts. Matching the copies now.");
        const button = await screen.findByRole("button", { name: "Matching…" });
        expect(button).toHaveAttribute("aria-busy", "true");
        // Seen on a phone too, not only by a screen reader.
        expect(screen.getByText("Matching…").className).not.toContain("max-sm:sr-only");
        expect(button).toBeDisabled();
        // Two minutes of pending reads: no refetch, the hint stays.
        await vi.advanceTimersByTimeAsync(120_000);
        expect(matchReads(calls)).toBeGreaterThanOrEqual(120_000 / MATCH_POLL_MS - 1);
        expect(onRefreshed).toHaveBeenCalledTimes(1);
        expect(screen.getByRole("button", { name: "Matching…" })).toBeInTheDocument();
        state = "done";
        await vi.advanceTimersByTimeAsync(MATCH_POLL_MS);
        await waitFor(() => expect(onRefreshed).toHaveBeenCalledTimes(2));
        expect(await screen.findByRole("button", { name: "Refresh" })).toBeEnabled();
        const reads = matchReads(calls);
        await vi.advanceTimersByTimeAsync(MATCH_POLL_MS * 5);
        expect(matchReads(calls)).toBe(reads);
        expect(onRefreshed).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("failed matching ends the wait the same way: one read, then idle", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        installFetch(() => json({ ...OK, matched: false, matchJobId: JOB }), undefined, () => json({ match: "failed" }));
        const onRefreshed = vi.fn();
        render(<CreatorIdentityBlock {...props({ onRefreshed })} />);
        fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
        await vi.advanceTimersByTimeAsync(MATCH_POLL_MS);
        await waitFor(() => expect(onRefreshed).toHaveBeenCalledTimes(2));
        expect(await screen.findByRole("button", { name: "Refresh" })).toBeEnabled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops at 4 minutes: one last read of the videos, and no more polling", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const calls = installFetch(() => json({ ...OK, matched: false, matchJobId: JOB }));
        const onRefreshed = vi.fn();
        render(<CreatorIdentityBlock {...props({ onRefreshed })} />);
        fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
        await screen.findByRole("button", { name: "Matching…" });
        // The server now waits only ~8 s inline (was 45 s), so the page keeps
        // polling past the old 3 minutes to cover the same ~225 s.
        await vi.advanceTimersByTimeAsync(3.5 * 60_000);
        expect(onRefreshed).toHaveBeenCalledTimes(1);
        expect(screen.getByRole("button", { name: "Matching…" })).toBeInTheDocument();
        await vi.advanceTimersByTimeAsync(MATCH_WAIT_MS - 3.5 * 60_000 + MATCH_POLL_MS);
        await waitFor(() => expect(onRefreshed).toHaveBeenCalledTimes(2));
        expect(await screen.findByRole("button", { name: "Refresh" })).toBeEnabled();
        const reads = matchReads(calls);
        expect(reads).toBeLessThanOrEqual(MATCH_WAIT_MS / MATCH_POLL_MS + 1);
        await vi.advanceTimersByTimeAsync(MATCH_WAIT_MS);
        expect(matchReads(calls)).toBe(reads);
        expect(onRefreshed).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops on unmount: no more status reads, no refetch", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const calls = installFetch(() => json({ ...OK, matched: false, matchJobId: JOB }));
        const onRefreshed = vi.fn();
        const { unmount } = render(<CreatorIdentityBlock {...props({ onRefreshed })} />);
        fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
        await screen.findByRole("button", { name: "Matching…" });
        await vi.advanceTimersByTimeAsync(MATCH_POLL_MS * 2);
        unmount();
        const reads = matchReads(calls);
        await vi.advanceTimersByTimeAsync(MATCH_WAIT_MS);
        expect(matchReads(calls)).toBe(reads);
        expect(onRefreshed).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("matched: true — one read, no follow-up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      installFetch(() => json({ ...OK, matched: true }));
      const onRefreshed = vi.fn();
      render(<CreatorIdentityBlock {...props({ onRefreshed })} />);
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await waitFor(() => expect(onRefreshed).toHaveBeenCalledTimes(1));
      expect(toast.success).toHaveBeenCalledWith("Updated 42 videos across 6 accounts");
      await vi.advanceTimersByTimeAsync(MATCH_WAIT_MS);
      expect(onRefreshed).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("success with one of each says it in the singular", async () => {
    installFetch(() => json({ ...OK, synced: 1, accounts: 1 }));
    render(<CreatorIdentityBlock {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Updated 1 video across 1 account"));
  });

  it("429: the server's sentence plus when to try again; the button stays enabled and says none are left", async () => {
    installFetch(() => json({ error: "Maya's accounts were refreshed 5 times today", retryAfterSec: 6_900, remainingToday: 0 }, 429));
    const onRefreshed = vi.fn();
    render(<CreatorIdentityBlock {...props({ onRefreshed })} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith("Maya's accounts were refreshed 5 times today. Try again in 2 hours."),
    );
    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button).toBeEnabled();
    expect(button.title).toContain("No refreshes left today");
    expect(onRefreshed).not.toHaveBeenCalled();
  });

  // Backend #1889: a 429 also comes from the spacing between two refreshes,
  // with the real count left today.
  it("429 on the spacing limit: the server's sentence, and the title keeps the real count left", async () => {
    installFetch(() => json({ error: "Wait a few minutes between refreshes", retryAfterSec: 420, remainingToday: 3 }, 429));
    const onRefreshed = vi.fn();
    render(<CreatorIdentityBlock {...props({ onRefreshed })} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith("Wait a few minutes between refreshes. Try again in 7 minutes."),
    );
    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button).toBeEnabled();
    expect(button.title).toContain("3 refreshes left today");
    expect(button.title).not.toContain("No refreshes left today");
    expect(onRefreshed).not.toHaveBeenCalled();
  });

  it.each([
    ["a 500", () => json({ error: "boom" }, 500)],
    // A student not on the roster gets 403 from the shared member gate; 404 is the race.
    ["a 403 (not a coach, or not on the roster)", () => json({ error: "Forbidden" }, 403)],
    ["a 404 (left the roster mid-request)", () => json({ error: "Not found" }, 404)],
    ["a network failure", () => Promise.reject(new TypeError("offline"))],
    ["a malformed 200", () => json({ ok: true })],
  ])("%s: the plain error toast, no refetch", async (_label, post) => {
    installFetch(post as Answer);
    const onRefreshed = vi.fn();
    render(<CreatorIdentityBlock {...props({ onRefreshed })} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't refresh. Try again."));
    expect(onRefreshed).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
  });
});

describe("retryAfterLabel", () => {
  it("rounds up to minutes under an hour, hours from an hour", () => {
    expect(retryAfterLabel(1)).toBe("1 minute");
    expect(retryAfterLabel(61)).toBe("2 minutes");
    expect(retryAfterLabel(3_540)).toBe("59 minutes");
    expect(retryAfterLabel(3_599)).toBe("1 hour");
    expect(retryAfterLabel(3_600)).toBe("1 hour");
    expect(retryAfterLabel(6_900)).toBe("2 hours");
  });
});
