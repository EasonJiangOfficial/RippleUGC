/**
 * A FAILED LOAD MUST NOT RENDER AS AN EMPTY PLANNER.
 *
 * The owner reported "Nothing planned yet" on an account holding 5,055
 * scheduled posts. The planner was fine; `/api/posts` was returning 500
 * (S3_BUCKET_NAME unset in that runtime) and the poll swallowed it with a bare
 * `return`, leaving `posts` at its initial []. The empty state then rendered
 * over a full planner.
 *
 * That failure mode is worse than a plain error: it tells someone their work
 * is gone and invites them to re-create it. This is a source guard rather than
 * a render test because PostPlannerTable is a very heavy client component
 * (drag-and-drop, polling, SSE, framer-motion) and the repo already uses
 * static-source guards for exactly that reason — see
 * app/__tests__/landing-pricing-lite-tier.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const source = readFileSync(
  new URL("../PostPlannerTable.tsx", import.meta.url),
  "utf8",
);

describe("planner: a failed load is distinguishable from an empty planner", () => {
  it("read a non-trivial source file (guards the guard)", () => {
    // If the path ever moves, every assertion below would vacuously pass
    // against an empty string.
    expect(source.length).toBeGreaterThan(5000);
    // INVERTED 2026-08. This anchored on the literal "Nothing planned yet",
    // which was the headline of the ui/EmptyState PLATE the empty planner used
    // to render. The owner had that plate removed ("i just want the people to
    // see the post planner empty and ready to add more rows"), so the anchor
    // now points at the branch that replaced it. Same job — prove the file was
    // really read and still contains an empty-planner branch — against markup
    // that actually exists.
    expect(source).toContain('data-testid="planner-empty-grid"');
  });

  it("tracks the failure instead of returning silently", () => {
    expect(source).toContain("loadFailed");
    // The bare `if (!campaignsRes.ok || !postsRes.ok) return;` is the exact bug.
    // Anything that swallows a non-ok response with no state change brings it
    // back, so assert the one-line form is gone.
    expect(source).not.toMatch(
      /if \(!campaignsRes\.ok \|\| !postsRes\.ok\) return;/,
    );
    expect(source).toContain("setLoadFailed(true)");
  });

  it("clears the failure on a successful poll, so the error is not sticky", () => {
    expect(source).toContain("setLoadFailed(false)");
  });

  it("suppresses the EMPTY state while the load is failed", () => {
    // The empty-state branch must be gated on !loadFailed. Without this the two
    // could render together, or the empty one could win.
    expect(source).toMatch(/\{!loadFailed && groupMode === "none"/);
  });

  it("shows the error ONLY when there is genuinely nothing on screen", () => {
    // A blip mid-session must not blow away rows that are already rendered —
    // the next poll recovers. So the error branch is guarded on an empty list.
    expect(source).toMatch(/\{loadFailed && posts\.length === 0 &&/);
  });

  it("offers a retry rather than a dead end, and says the posts are safe", () => {
    expect(source).toContain('data-testid="planner-load-failed"');
    expect(source).toContain("Couldn't load your planner");
    expect(source).toMatch(/your posts are safe/i);
    // A retry that calls nothing is the dead end this replaces.
    expect(source).toMatch(/onClick=\{\(\) => void fetchData\(\)\}/);
  });

  it("never CLAIMS emptiness — it explicitly denies it", () => {
    const start = source.indexOf('data-testid="planner-load-failed"');
    const end = source.indexOf('{!loadFailed && groupMode === "none"');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const branch = source.slice(start, end);

    // The headline must never assert the planner is empty…
    expect(branch).not.toContain("Nothing planned yet");
    // …nor may it quietly become the EMPTY branch. The empty planner now
    // renders the grid's own chrome rather than a titled plate, so "does not
    // say 'Nothing planned yet'" is no longer sufficient on its own: a failed
    // load must not render the ready-to-add grid either, because an add-row
    // over posts we simply failed to fetch invites the same re-create-my-work
    // mistake the whole file exists to prevent.
    expect(branch).not.toContain('data-testid="planner-empty-grid"');
    expect(branch).not.toContain("EmptyStatusRow");
    // …but the BODY says "not an empty planner" on purpose, which is the whole
    // point of the copy. A blanket /empty/i ban failed on that sentence — the
    // contract is that the word appears only as a DENIAL.
    expect(branch).toMatch(/not an empty planner/i);
  });
});
