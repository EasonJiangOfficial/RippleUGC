/**
 * "Sent to editors" must transform the section on EVERY surface that offers the
 * send, and the promise must never be re-typed by hand.
 *
 * Owner, 2026-08-27: *"when I say sent to editors the whole section should
 * transform to 'awaiting final video' with good ui right now im able to hit
 * send clips to editor multiple times, also make sure to change this in the
 * plannign flow too aswell as the slideout, also mention how it'll be back
 * within 24 hours"* and *"also for the toast notificatoin mention 24 hours
 * aswell"*.
 *
 * ═══ WHY A SOURCE GUARD AND NOT A RENDER TEST ══════════════════════════════
 * The BEHAVIOUR is proved by rendering, in
 * `components/posts/__tests__/awaiting-final-video.test.tsx` — that file mounts
 * the real `RawClipsArea` against stubbed server answers and asserts the
 * uploader and the send control are ABSENT. What a render test cannot cheaply
 * cover is the Plan flow: `NewVideoComposer` is a 4,800-line wizard whose clips
 * step sits behind a multi-step machine, a draft creation and an access fetch,
 * and standing that up would test the wizard, not this rule. What this file
 * pins instead is that the composer's clips step is WIRED to the same shared
 * answer as the slide-out — the thing a future edit would silently drop.
 *
 * The repo already uses exactly this split for the same feature
 * (`send-clips-surfaces.guard.test.ts`, `editor-controls-placement.guard.test.ts`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  EDITOR_DELIVERY_PROMISE,
  EDIT_REQUEST_DELIVERY_WINDOW_HOURS,
} from "@/lib/editor/windows";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const COMPOSER = "components/posts/composer/NewVideoComposer.tsx";
const RAW_CLIPS = "components/posts/RawClipsArea.tsx";
const SEND_BUTTON = "components/posts/SendClipsToEditorButton.tsx";

describe("the Plan flow's clips step transforms too", () => {
  const src = read(COMPOSER);

  it("reads the SAME shared answer the slide-out reads", () => {
    // One hook, one rule. A second hand-rolled "did I already send?" in the
    // composer is how one surface keeps taking uploads for a job that has gone.
    expect(src).toContain("useAwaitingEditor");
    expect(read(RAW_CLIPS)).toContain("useAwaitingEditor");
  });

  it("renders the awaiting card, and hides EVERY send affordance behind it", () => {
    expect(src).toContain("<AwaitingFinalVideoCard");
    // The three blocks the clips step draws. All three carry the negation, so
    // the drop zone, the batch organiser and the editor toggle all go together;
    // leaving any one of them would keep an entry point to a job already out.
    expect(src).toContain('{step === "clips" && !batch && !clipsEditing.awaiting &&');
    expect(src).toContain('{step === "clips" && batch && !clipsEditing.awaiting &&');
    /**
     * ⛳ RE-EXPRESSED 2026-08-27, AND STRICTER THAN WHAT IT REPLACED.
     *
     * This used to name a THIRD literal, `{step === "clips" && !clipsEditing
     * .awaiting && (` — the `ComposerAssetsStep` mount. That mount is now
     * `!batch`-gated: owner, with a screenshot of the batch clips step, *"this
     * ui in the planning video flow is broken"*. In a batch its reference
     * check reads the SINGLE video's `reference` (a batch keeps its references
     * in `referenceByRef`), so it always refused, wedging a permanent "Pick a
     * reference first" plate and a second, permanently-dead dropzone into the
     * organiser. It is single-flow only now, and its literal collapsed onto
     * the one already asserted two lines up — leaving one of the three
     * assertions vacuous.
     *
     * So rather than re-pin a third string that a refactor can shuffle again,
     * assert the RULE the three literals were only ever standing in for: NO
     * `step === "clips"` render guard anywhere in this file may omit
     * `!clipsEditing.awaiting`. A new clips block that forgets it fails here
     * even though nobody thought to add a literal for it — which the old form
     * could not do.
     */
    const clipsGuards = src.match(/\{step === "clips"[^(]*&& \(/g) ?? [];
    // Three offers plus the one block that REPLACES them.
    expect(clipsGuards.length).toBeGreaterThanOrEqual(4);
    const offers = clipsGuards.filter(
      (g) => !/&&\s*clipsEditing\.awaiting/.test(g),
    );
    expect(offers.length).toBe(clipsGuards.length - 1);
    for (const guard of offers) {
      expect(guard).toContain("!clipsEditing.awaiting");
    }
    // …and the awaiting card itself is the one positive guard, by design.
    expect(src).toContain('{step === "clips" && clipsEditing.awaiting && (');
  });
});

describe("the 24 hours is derived, never typed", () => {
  it("the promise still names 24 hours and still starts at the CLAIM", () => {
    // ⚠️ Not a copy of the sentence: a copy would pass while the constant it
    // is meant to track moved. This asserts the DERIVATION is intact. The repo
    // shipped 72h enforced against 24h promised for a week; that is the defect
    // this file exists to make loud.
    expect(EDIT_REQUEST_DELIVERY_WINDOW_HOURS).toBe(24);
    expect(EDITOR_DELIVERY_PROMISE).toContain("24 hours");
    expect(EDITOR_DELIVERY_PROMISE).toContain("Once an editor takes your job");
  });

  it("the send toast renders that constant rather than its own wording", () => {
    const src = read(SEND_BUTTON);
    expect(src).toContain("EDITOR_DELIVERY_PROMISE");
    // A hand-typed hour count anywhere in the toast is the drift itself.
    const toastCall = src.slice(src.indexOf("toast.success("));
    expect(toastCall.slice(0, 300)).not.toMatch(/\d+\s*hours/);
  });

  it("the awaiting card renders it too, so all three surfaces say one thing", () => {
    expect(read("components/posts/AwaitingFinalVideoCard.tsx")).toContain(
      "EDITOR_DELIVERY_PROMISE",
    );
  });
});

describe("a double press cannot become two requests", () => {
  it("the send control holds a synchronous in-flight latch, not just state", () => {
    const src = read(SEND_BUTTON);
    // `pending` alone is a render behind the click: two clicks in one frame
    // both read false. The ref is what actually blocks the second.
    expect(src).toContain("inFlight.current");
    expect(src).toContain("pending || inFlight.current");
  });

  it("so does the cancel", () => {
    expect(read("components/posts/use-awaiting-editor.ts")).toContain(
      "cancelInFlight.current",
    );
  });

  it("and the server's deterministic key survives, attempt-aware", () => {
    // ⚠️ THE MONEY LINE. `createEditRequest` mints the row id from this key, so
    // two presses reuse ONE 4-credit debit. It gained a suffix only so a
    // CANCELLED job can be re-sent; while a job is live the count does not
    // move, so the collapse is unchanged.
    const route = read("app/api/posts/[id]/route.ts");
    expect(route).toContain("`post-handoff:${post.id}`");
    expect(route).toContain("`post-handoff:${post.id}:${spentAttempts}`");
    expect(route).toContain("status: EDIT_REQUEST_STATUS.CANCELLED");
  });
});

describe("cancel reuses the one existing route", () => {
  it("the client DELETEs the request resource and mints no second path", () => {
    const hook = read("components/posts/use-awaiting-editor.ts");
    expect(hook).toContain("/api/editing/requests/${request.id}");
    expect(hook).toContain('method: "DELETE"');
  });

  it("the editing page's job drawer shows the row's own actions", () => {
    // Owner: *"put cancel job options in … editing page job slideout and
    // component"*. One slot, so the drawer cannot offer a cancel the row
    // refuses, or refuse one the row offers.
    const list = read("components/editing/EditingJobsList.tsx");
    expect(list).toContain("actions={openRow ? renderRowActions?.(openRow) : null}");
    expect(read("components/posts/ReadOnlyPostDetail.tsx")).toContain(
      "read-only-post-detail-actions",
    );
  });
});
