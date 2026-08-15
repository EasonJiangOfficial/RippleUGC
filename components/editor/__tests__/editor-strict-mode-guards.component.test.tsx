// @vitest-environment jsdom
/**
 * STRICT MODE POISONS TEARDOWN-ONLY GUARDS. This is the regression test.
 *
 * ═══ THE BUG THIS EXISTS FOR ═══════════════════════════════════════════════
 * An unmount guard was added to stop `setState` landing on a dead component,
 * and it was written teardown-only:
 *
 *     const mounted = useRef(true);
 *     useEffect(() => () => { mounted.current = false }, []);
 *
 * React Strict Mode runs every effect mount -> unmount -> remount in
 * development. That cleanup latches the ref FALSE on the simulated unmount and
 * NOTHING restores it, because the effect has no setup body. The component
 * stays mounted, its fetch resolves, and every commit is skipped — the page
 * sits on its loading state forever. The "fix" was worse than the leak it
 * replaced, and it would only have shown up in dev.
 *
 * ⚠️ WHY A DEDICATED FILE. Every other test in this suite renders bare, so
 * none of them double-invoke effects and none of them could catch this. The
 * whole point here is the `<StrictMode>` wrapper.
 *
 * The dashboard's guard is included too, because it looks like the same
 * pattern and is NOT: it bumps a monotonic token rather than latching a
 * boolean, so a remount simply takes a fresh, higher token. That is a
 * genuine difference and it deserves a test that proves it rather than a
 * comment asserting it.
 */
import { StrictMode } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { EditorEarningsView } from "@/components/editor/EditorEarningsView";
import { EditorDashboardView } from "@/components/workspace/dashboard/EditorDashboardView";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { name: "Test Editor" } }, status: "authenticated" }),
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

const WITHDRAWAL_SUMMARY = {
  availableCents: 3150,
  availableCredits: "31.50",
  recordedCents: 3150,
  committedCents: 0,
  minimumCents: 1000,
  shortfallCents: 0,
  canRequest: true,
  hasDestination: true,
  paypalEmailMasked: "ed****@example.com",
  usPerson: false,
  hasTaxForm: true,
  taxFormLabel: "W-8BEN",
  taxFormFiledAt: "2026-08-01T00:00:00.000Z",
  discord: {
    allowed: true,
    reason: "ok",
    message: "",
    joinUrl: "https://discord.gg/x",
    actionLabel: "Join",
    userActionable: true,
  },
  openRequest: null,
  // The withdrawal HISTORY the route now always sends (`summaryBody` in
  // app/api/editor/withdrawals/route.ts). Required, not optional: the view
  // maps over it unconditionally, so a fixture missing it models a server
  // response that cannot happen and would fail this file for the wrong reason.
  history: [],
};

describe("Strict Mode double-invoke does not poison the unmount guards", () => {
  it("EditorEarningsView still commits its load after the simulated remount", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.includes("/api/editor/withdrawals")) {
          return { ok: true, json: async () => WITHDRAWAL_SUMMARY } as unknown as Response;
        }
        return {
          ok: true,
          json: async () => ({ usPerson: false, onFile: true, satisfied: true, forms: [], allowedFormTypes: [] }),
        } as unknown as Response;
      }),
    );

    render(
      <StrictMode>
        <EditorEarningsView />
      </StrictMode>,
    );

    // With a teardown-only guard this never appears: `mounted.current` is false
    // by the time the fetch resolves, so the component never leaves its
    // loading state. The balance rendering IS the proof the commit happened.
    // getAllByText, not getByText: this screen renders the amount in BOTH
    // units on purpose ("$31.50" and "31.50 credits"), which its own docblock
    // calls part of the safety. One match would be the bug.
    await waitFor(() => {
      expect(screen.getAllByText(/31\.50/).length).toBeGreaterThan(0);
    });
  });

  it("the ABANDONED first load never commits, even though the remount re-arms", async () => {
    // The trap a re-armed boolean falls into: load#1 is dropped at Strict
    // Mode's simulated unmount, the remount makes the guard permissive again,
    // and load#1 then paints its now-stale answer over load#2's.
    //
    // Distinct balances per call make that provable rather than coincidental —
    // with one shared fixture both loads write the same thing and the bug is
    // invisible. Call #1 also resolves SLOWER, so it lands last if unguarded.
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.includes("/api/editor/withdrawals")) {
          call += 1;
          const first = call === 1;
          if (first) await new Promise((r) => setTimeout(r, 30));
          return {
            ok: true,
            json: async () => ({
              ...WITHDRAWAL_SUMMARY,
              // 99.99 = the abandoned request. It must never reach the screen.
              availableCredits: first ? "99.99" : "31.50",
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          json: async () => ({ usPerson: false, onFile: true, satisfied: true, forms: [], allowedFormTypes: [] }),
        } as unknown as Response;
      }),
    );

    render(
      <StrictMode>
        <EditorEarningsView />
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getAllByText(/31\.50/).length).toBeGreaterThan(0);
    });

    // Give the slow abandoned response time to land before asserting absence —
    // otherwise this passes for the wrong reason (it simply had not arrived).
    await new Promise((r) => setTimeout(r, 60));
    expect(screen.queryAllByText(/99\.99/)).toHaveLength(0);
  });

  it("EditorDashboardView's token guard survives a remount (it is not the same pattern)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.includes("/api/editor/dashboard")) {
          return {
            ok: true,
            json: async () => ({
              period: "30d",
              overview: {
                videosEdited: 13,
                avgEditMs: null,
                avgRevisionsPerVideo: null,
                inEditingNow: 0,
                assignedStudents: 3,
                queueTotal: 0,
                completedThisWeek: 3,
              },
              trend: [],
              byStudent: [],
              queue: [],
              activity: [],
            }),
          } as unknown as Response;
        }
        return { ok: true, json: async () => ({ videos: [], hasOrgRelationship: true }) } as unknown as Response;
      }),
    );

    render(
      <StrictMode>
        <EditorDashboardView />
      </StrictMode>,
    );

    // The remounted load takes a FRESH, higher token than the teardown bumped
    // to, so it is current and commits. A boolean latch here would have failed.
    await waitFor(() => {
      expect(screen.getByText("13")).toBeTruthy();
    });
  });
});
