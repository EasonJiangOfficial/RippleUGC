import { isOutAtEditor, hasUnacceptedEdit } from "@/lib/posts/editor-hold";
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

  it("the shared picker explicitly accepts multiple files for every mounted surface", () => {
    const panel = src("components/posts/ClipsHandoffPanel.tsx");
    expect(panel).toMatch(/type="file"\s+multiple/);
    expect(panel).toContain("Choose multiple files");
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
    expect(s).toContain("!panelAssets.hasPendingUploads");
    expect(s).toContain("hasVideo || panelAssets.hasStoredAssets");
  });
});

/**
 * Owner, 2026-08-19: *"the raw clips section to editor section should be above
 * the final vid section"*. Source ORDER is the only thing that decides this and
 * nothing else in the suite reads it, so a later edit that moves either block
 * would otherwise land silently.
 */
describe("raw clips sit ABOVE the final video in both slide-out branches", () => {
  const s = () => src("components/posts/PlannerSlideout.tsx");

  it("existing-post branch: the clips area precedes the video preview", () => {
    const t = s();
    expect(t.indexOf("<RawClipsArea postId={existingPost.id}>")).toBeLessThan(
      t.indexOf("{/* Video preview */}"),
    );
  });

  it("create-form branch: the clips area precedes the final-video upload", () => {
    const t = s();
    const clips = t.indexOf(
      "<RawClipsArea postId={existingPost?.id ?? existingPostId ?? null}>",
    );
    expect(clips).toBeGreaterThan(-1);
    expect(clips).toBeLessThan(t.indexOf("{/* Video upload */}"));
  });
});

/**
 * Owner, 2026-08-19: *"when the editor returns it back in that same post
 * planner row it should just attach it as final vid"*, then, on whether the
 * creator still decides: *"Yeah attach it as the final video but then have the
 * creator either accept it or deny it and send feedback"*.
 *
 * ⚠️ THE TRAP. "Attach as the final video" must stay a RENDERING position, not
 * a write to `videoId`. `lib/posts/editor-hold.ts` holds the row exactly while
 * `videoId !== editedVideoId`, so repointing the column on delivery would
 * release the hold and publish an unreviewed cut on schedule. A prior agent
 * released this hold by accident and raw clips reached the publish path.
 */
describe("the delivered cut fills the final-video slot without releasing the hold", () => {
  it("the delivery card renders at the TOP of the final-video slot", () => {
    const t = src("components/posts/PlannerSlideout.tsx");
    const card = t.indexOf("<EditorDeliveryCard");
    expect(card).toBeGreaterThan(-1);
    expect(card).toBeLessThan(t.indexOf("{/* Video preview */}"));
  });

  it("acceptance is still a PRESS: nothing writes videoId from editedVideoId", () => {
    for (const f of [
      "components/posts/PlannerSlideout.tsx",
      "components/posts/EditorDeliveryCard.tsx",
    ]) {
      const t = src(f);
      expect(t).not.toMatch(/videoId:\s*\w*[eE]ditedVideoId/);
      expect(t).not.toMatch(/videoId:\s*existingPost\??\.editedVideo/);
    }
    // The one write that exists is the creator's own button, and it sends the
    // delivered video's id because they pressed it.
    expect(src("components/posts/EditorDeliveryCard.tsx")).toContain(
      "{ videoId: editedVideo.id }",
    );
  });

  it("acceptance still compares video pointers while active jobs remain held", () => {
    expect(isOutAtEditor({ creativePhase: "FILMING", editClaimDueAt: new Date(0) })).toBe(true);
    expect(hasUnacceptedEdit({ videoId: "raw", editedVideoId: "cut" })).toBe(true);
    expect(hasUnacceptedEdit({ videoId: "cut", editedVideoId: "cut" })).toBe(false);
  });

  it("accepting surfaces the review link instead of leaving it to be hunted", () => {
    // PR #1371 mints and rotates the link already; this only has to SHOW it.
    const t = src("components/posts/PlannerSlideout.tsx");
    expect(t).toContain("setJustAcceptedEdit(true)");
    expect(t).toContain('data-testid="edit-accepted-share-note"');
    expect(t).toContain("reviewLinkRef.current?.scrollIntoView");
  });
});

/**
 * ⚠️ SPEC CHANGE, owner 2026-10-22: *"make require approval off by defualt
 * instead of on"* — supersedes the 2026-08-19 default-ON ruling. The toggle now
 * starts from `NEW_POST_REQUIRE_APPROVAL` (false). Placement is unchanged.
 *
 * Owner, 2026-08-19 (default part superseded): *"this option should be on by
 * defualt, make it opt out instead of opt in"*, and on placement: *"It should only appear in the post
 * flow not the planning flow ... Just put it in the step that requires you to
 * upload the final video"*.
 *
 * 🚨 THE `creatorRequireApproval` TRAP. The column is `Boolean?` with NO schema
 * default, on purpose: a `@default(true)` backfills every existing row and
 * retro-arms approval on live posts that nobody made that decision for, which
 * silently stops them publishing. The default is therefore a CLIENT default for
 * a post being created, and an existing row's stored value always wins.
 */
describe("require-approval takes the shared OFF default for NEW posts only", () => {
  it("the Post flow's video step carries the toggle, defaulted off", () => {
    const t = src("components/posts/composer/NewVideoComposer.tsx");
    expect(t).toContain('testId="composer-require-approval"');
    expect(t).toContain("const [requireApproval, setRequireApproval] = useState(NEW_POST_REQUIRE_APPROVAL)");
    expect(t).not.toContain("setRequireApproval(true)");
    const step = t.slice(
      t.indexOf('testId="composer-final-video-area"'),
      t.indexOf('testId="composer-clips-step-area"'),
    );
    expect(step).toContain('testId="composer-require-approval"');
  });

  it("the PLAN path never sends it, because it never asks", () => {
    const t = src("components/posts/composer/NewVideoComposer.tsx");
    // POST path only; and even there it is omitted until the creator or the
    // Settings default decides (newPostApprovalToSend), so the server applies it.
    expect(t).toContain('if (path === "post") {\n        const send = newPostApprovalToSend(requireApproval, approvalTouchedRef.current, requireApprovalDefault);\n        if (send !== undefined) body.creatorRequireApproval = send;');
    expect(t.match(/body\.creatorRequireApproval =/g)).toHaveLength(1);
  });

  it("an EXISTING row's stored value wins, so a NULL row is unaffected", () => {
    // `=== true` is the only correct read: null and false both mean "no hold".
    const t = src("components/posts/PlannerSlideout.tsx");
    expect(t).toContain("? existingPost.creatorRequireApproval === true");
    expect(t).toContain(
      "const effectiveRequireApproval = persistedRequireApproval ?? requireApproval;",
    );
  });

  it("and the schema still has NO default on the column", () => {
    const schema = src("prisma/schema.prisma");
    const line = schema
      .split("\n")
      .find((l) => l.trim().startsWith("creatorRequireApproval"));
    expect(line).toBeTruthy();
    expect(line).not.toContain("@default");
  });
});
