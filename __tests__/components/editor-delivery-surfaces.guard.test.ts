import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

function src(rel: string): string {
  return readFileSync(resolve(rel), "utf8");
}

/**
 * `lib/posts/editor-hold.ts` tells a creator whose post is held: *"Open the
 * post and press 'Use this video'"*. That sentence was FALSE — the delivery
 * card was rendered on exactly ONE surface (the planner slide-out), and
 * /posts/[id] did not import it at all. A held creator followed the
 * instruction to a page with no such control.
 */
describe("the held-post instruction is true wherever it points", () => {
  it("names the post page, so the post page renders the acceptance control", () => {
    expect(src("lib/posts/editor-hold.ts")).toContain('press \\"Use this video\\"');
    expect(src("app/posts/[id]/page.tsx")).toContain("EditorDeliveryCard");
  });

  it("the planner slide-out renders it on BOTH its branches", () => {
    // A planner row with no targets yet renders `renderCreateForm`, not
    // `renderExistingPost` (isBlankDraftMode). A row whose editor had already
    // delivered therefore showed the hand-off control and no way to accept the
    // cut. Two call sites plus the import = three occurrences.
    const slideout = src("components/posts/PlannerSlideout.tsx");
    expect(slideout.split("EditorDeliveryCard").length - 1).toBeGreaterThanOrEqual(3);
  });

  it("the acceptance control is the one that repoints videoId, nothing else", () => {
    // `footageApprovedAt` is deliberately NOT acceptance (editor-hold.ts). If a
    // second control ever starts PATCHing videoId this test is the place to
    // notice.
    expect(src("components/posts/EditorDeliveryCard.tsx")).toContain(
      "{ videoId: editedVideo.id }",
    );
  });
});

/**
 * A plan-created row has NO video by design (lib/planner/composer-steps.ts has
 * no video step). `SendClipsToEditorButton` was rewritten to never return null
 * for a fixable state — it renders DISABLED with a visible reason instead. Two
 * callers re-added the `hasVideo` gate that fix removed, so the planner row and
 * the post detail page showed NOTHING for exactly the rows the Plan flow makes.
 */
describe("no caller re-adds the hasVideo gate the shared control removed", () => {
  it("the planner row hands the video state to the control instead of gating on it", () => {
    const row = src("components/posts/FootageWorkflowActions.tsx");
    // Pre-fix: `if ((phase === "FILMING" || phase === "NOT_STARTED") && hasVideo)`.
    expect(row).toContain(
      'if (creativePhase === "FILMING" || creativePhase === "NOT_STARTED") {',
    );
  });

  it("the post detail page hands it over too, instead of `{post.video && (`", () => {
    const page = src("app/posts/[id]/page.tsx");
    expect(page).toContain("hasVideo={Boolean(post.video)}");
    expect(page).not.toContain("                hasVideo\n");
  });
});
