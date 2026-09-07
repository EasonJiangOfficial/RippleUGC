// @vitest-environment jsdom
/**
 * EditorDashboardView — the "Handed back" card must print a REAL percentage.
 *
 * Owner, testing on 2026-08-29, screenshotted the card reading:
 *
 *     0 of 9 jobs
 *     undefined% of the jobs you finished or handed back in the last 30 days.
 *
 * `getEditorReleaseStats` (lib/alerts/editor-releases.ts) returns `rate` — a
 * FRACTION 0..1. The view's own hand-written `EditorReleaseStats` interface
 * declared `ratePct` and read `stats.ratePct`, so the token resolved to
 * `undefined` and the sentence rendered the literal string "undefined%".
 *
 * ⚠️ WHY NOTHING CAUGHT IT, which is the part worth remembering:
 *   1. The payload crosses a `fetch` boundary as JSON, so TypeScript was
 *      checking the view against its own wrong interface, not against what the
 *      server sends. A wrong field name type-checks perfectly.
 *   2. The review harness fixture (app/review/harness/editor-dashboard) ALSO
 *      said `ratePct`, because it was written to satisfy the same interface. So
 *      the harness rendered a healthy "7%" while every real editor saw
 *      "undefined%". A mock that agrees with the bug hides the bug.
 *   3. This card had NO test at all. That is what actually let it ship.
 *
 * So this file asserts against the SERVER's shape (`rate`), and asserts the
 * rendered string, not the props.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { EditorDashboardView } from "@/components/workspace/dashboard/EditorDashboardView";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { name: "Eason Jiang" } }, status: "authenticated" }),
}));
vi.mock("next/dynamic", () => ({
  default: () =>
    function Stub() {
      return null;
    },
}));
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * `releaseStats` exactly as `buildEditorReleaseStats` builds it — `rate` as a
 * fraction, no `ratePct`. If someone reintroduces `ratePct` on the server this
 * fixture stops matching reality and these tests are the ones that should be
 * updated, deliberately.
 */
function stubFetch(releaseStats: unknown) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/editor/dashboard")) {
      return {
        ok: true,
        json: async () => ({
          period: "30d",
          overview: {
            videosEdited: 1,
            avgEditMs: null,
            avgRevisionsPerVideo: null,
            inEditingNow: 0,
            assignedStudents: 0,
            queueTotal: 0,
            completedThisWeek: 0,
          },
          trend: [],
          byStudent: [],
          queue: [],
          activity: [],
          hasOrgRelationship: false,
          earnedCentsForPeriod: 0,
          releaseStats,
        }),
      } as Response;
    }
    if (url.startsWith("/api/editor/videos")) {
      return { ok: true, json: async () => ({ students: [], hasOrgRelationship: false }) } as Response;
    }
    if (url.startsWith("/api/editor/planner")) {
      return { ok: true, json: async () => ({ campaigns: [], posts: [] }) } as Response;
    }
    throw new Error(`unexpected fetch in test: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("the handed-back card prints a real percentage", () => {
  it("⛔ never renders the string 'undefined' — the exact bug the owner saw", async () => {
    // The owner's own numbers: 0 released of 9 decided.
    stubFetch({ releases: 0, completions: 9, decided: 9, rate: 0, windowDays: 30 });
    render(<EditorDashboardView />);

    const card = await screen.findByTestId("editor-release-stat");
    expect(card.textContent).not.toMatch(/undefined/i);
    expect(card.textContent).toMatch(/0 of 9 jobs/);
    expect(card.textContent).toMatch(/0% of the jobs you finished or handed back/);
  });

  it("converts the server's FRACTION to a percent, rather than printing it raw", async () => {
    // rate 0.25 must read "25%", never "0.25%" and never "25.000000000004%".
    stubFetch({ releases: 3, completions: 9, decided: 12, rate: 0.25, windowDays: 30 });
    render(<EditorDashboardView />);

    const card = await screen.findByTestId("editor-release-stat");
    expect(card.textContent).toMatch(/3 of 12 jobs/);
    expect(card.textContent).toMatch(/25% of the jobs/);
    expect(card.textContent).not.toMatch(/0\.25%/);
  });

  it("rounds a repeating fraction to a whole number", async () => {
    // 1/3 — the case that renders 33.33333333333333% if nobody rounds.
    stubFetch({ releases: 1, completions: 2, decided: 3, rate: 1 / 3, windowDays: 30 });
    render(<EditorDashboardView />);

    const card = await screen.findByTestId("editor-release-stat");
    expect(card.textContent).toMatch(/33% of the jobs/);
    expect(card.textContent).not.toMatch(/33\.3/);
  });

  it("says nothing was decided rather than claiming a 0% rate over no jobs", async () => {
    // A rate over an empty denominator is not 0% — it does not exist. The card
    // already had this right; pinning it so the fix above cannot regress it.
    stubFetch({ releases: 0, completions: 0, decided: 0, rate: 0, windowDays: 30 });
    render(<EditorDashboardView />);

    const card = await screen.findByTestId("editor-release-stat");
    await waitFor(() =>
      expect(card.textContent).toMatch(/No jobs finished or handed back yet\./),
    );
    expect(card.textContent).not.toMatch(/% of the jobs/);
    expect(card.textContent).not.toMatch(/undefined/i);
  });
});
