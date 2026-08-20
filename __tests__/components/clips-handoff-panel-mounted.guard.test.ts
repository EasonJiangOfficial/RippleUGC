import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

function src(rel: string): string {
  return readFileSync(resolve(rel), "utf8");
}

/**
 * PR #1368 built the many-files hand-off panel and could NOT mount it: the
 * files belonged to other agents at the time. A panel nobody renders is a
 * panel that does not exist, so this pins every place it must appear.
 *
 * `RawClipsArea` renders the whole panel when it is given a `postId`, so on the
 * slide-out the proof is that BOTH branches pass one. There are two branches
 * (an existing post and the blank-draft create form) and a previous defect in
 * this exact area was fixed in only one of them.
 */
describe("the multi-asset hand-off panel is actually mounted", () => {
  it("the slide-out passes postId to RawClipsArea in BOTH branches", () => {
    const s = src("components/posts/PlannerSlideout.tsx");
    const uses = s.match(/<RawClipsArea\b[^>]*>/g) ?? [];
    expect(uses.length).toBe(2);
    for (const use of uses) expect(use).toContain("postId=");
  });

  it("RawClipsArea renders ClipsHandoffPanel once it has a post", () => {
    const s = src("components/posts/RawClipsArea.tsx");
    expect(s).toContain("<ClipsHandoffPanel");
  });

  it("the Plan flow's clips step renders the panel, not the one-video picker", () => {
    const s = src("components/posts/composer/NewVideoComposer.tsx");
    const step = s.slice(s.indexOf('testId="composer-clips-step-area"'));
    const stepEnd = step.indexOf("</UploadArea>");
    const clipsStep = step.slice(0, stepEnd);
    expect(clipsStep).toContain("<ClipsHandoffPanel");
    // `videoIdToAttach` is the single-video hand-off the assets replace.
    expect(clipsStep).not.toContain("videoIdToAttach");
    expect(clipsStep).not.toContain("<VideoStep");
  });

  it("clips stay OUT of the Post flow's video step (owner: plan flow only)", () => {
    const s = src("components/posts/composer/NewVideoComposer.tsx");
    const postStep = s.slice(
      s.indexOf('testId="composer-video-step-area"'),
      s.indexOf('testId="composer-clips-step-area"'),
    );
    expect(postStep).not.toContain("ClipsHandoffPanel");
    expect(postStep).not.toContain("SendClipsToEditorButton");
  });

  it("the hand-off control counts ASSETS as well as videoId", () => {
    // Mounting the panel made `hasVideo` alone the wrong question: the files it
    // uploads are EditAssets, not ScheduledPost.videoId, so a creator who
    // dropped six clips would still be told to attach their clips first. It has
    // to WIDEN, not replace: a legacy post whose footage IS the attached video
    // must still hand off.
    const s = src("components/posts/SendClipsToEditorButton.tsx");
    expect(s).toContain("useHasEditAssets");
    expect(s).toContain("hasVideo || panelHasAssets === true");
  });
});
