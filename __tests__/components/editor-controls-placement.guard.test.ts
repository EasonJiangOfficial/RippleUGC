/**
 * WHERE the editor controls live — a source guard.
 *
 * Owner, 2026-08-18, verbatim: *"dont have cards for editors at the bottom of
 * post planner, they should be in the post planner slideout and in the
 * planning flow itself"*. Their screenshot showed the "Your editors" roster
 * card rendered TWICE at the bottom of the planner, once per org, because
 * CreatorEditorRoster maps over `orgs`.
 *
 * This is a source grep for the same reason
 * `send-clips-surfaces.guard.test.ts` is: a placement regression is a
 * one-line JSX change that no behavioural test in this repo would catch, and
 * this exact card has been re-added by a well-meaning refactor before.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const PLANNER_PAGE = "app/posts/create/page.tsx";
const SLIDEOUT = "components/posts/PlannerSlideout.tsx";
const COMPOSER = "components/posts/composer/NewVideoComposer.tsx";

describe("the roster cards are OFF the bottom of the post planner", () => {
  it("app/posts/create/page.tsx neither imports nor mounts CreatorEditorRoster", () => {
    const page = src(PLANNER_PAGE);
    expect(page).not.toMatch(/^import .*CreatorEditorRoster/m);
    expect(page).not.toContain("<CreatorEditorRoster");
  });

  it("the component itself is still in the tree — the API and harness use it", () => {
    // Deleting it is NOT the ask; un-mounting it is. Keep the distinction so
    // nobody "finishes the job" by removing a component two other things need.
    expect(() => src("components/editor/CreatorEditorRoster.tsx")).not.toThrow();
  });
});

describe("the controls live where the work happens", () => {
  it("the slide-out renders the hand-off in BOTH branches", () => {
    const s = src(SLIDEOUT);
    // renderExistingPost (a planned row) and renderCreateForm (a blank draft).
    const mounts = s.match(/<SendClipsToEditorButton/g) ?? [];
    expect(mounts.length).toBeGreaterThanOrEqual(2);
  });

  it("neither slide-out mount is re-gated on there being a video", () => {
    // The gate that caused the owner's bug. `hasVideo` is now a PROP that
    // decides enabled-vs-explained inside the control — it must never come
    // back as an outer `&&` that makes the control vanish again.
    const s = src(SLIDEOUT);
    expect(s).not.toContain("{existingPost.video && (\n          <SendClipsToEditorButton");
    expect(s).not.toContain("{persistedVideoId && (\n            <SendClipsToEditorButton");
  });

  it("the planning flow says where the upload lives", () => {
    const c = src(COMPOSER);
    expect(c).toContain("PlanFlowEditorHandoffNote");
    // Plan path only — the Post path has a real video step and needs no note.
    //
    // …and only when the Plan flow has NO clips step. The note points at the
    // Planner for a screen the creator would otherwise never see; once the
    // `clips` step is in their flow (owner 2026-08-18: *"for the plan flow I
    // still dont see the page for uploading clips"*) they have just walked it,
    // and sending them elsewhere for it would be wrong.
    expect(c).toContain('path === "plan" && !flowOptions.autoEditingAvailable');
    expect(c).toContain("<PlanFlowEditorHandoffNote />");
    // Gated on the ASSIGNMENT, not the plan.
    expect(c).toContain("canSeeAutoEditingUi");
  });
});

describe("the assigned-editor gate is not secretly a plan gate", () => {
  it("no surface re-derives eligibility from a plan string", () => {
    for (const f of [SLIDEOUT, COMPOSER, "components/posts/SendClipsToEditorButton.tsx"]) {
      const s = src(f);
      expect(s).not.toMatch(/plan\s*===\s*["'](PRO|MAX|ULTRA|ADMIN|FREE)["']/);
      // LITE is a V2-only tier and must never appear on main.
      expect(s).not.toMatch(/["']LITE["']/);
    }
  });
});
