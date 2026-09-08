/**
 * PERMANENT SENTINEL — the promotion charge is actually WIRED, and wired EARLY.
 *
 * ═══ WHY A SOURCE SCAN, LIKE ./charge-call-sites.test.ts ══════════════════
 * `./publish-charge.test.ts` proves `recordScheduledPostPublishable` charges
 * correctly given an intent. Nothing in it proves the two real call sites exist,
 * and the second one is the fragile claim: `PATCH /api/posts/[id]` is a
 * 3,900-line handler whose promotion path is one branch among dozens. Delete the
 * call and every unit test next door still passes while draft promotion goes
 * free again — which is exactly the state this wave found the repo in.
 *
 * ═══ AND WHY *ORDERING* IS ASSERTED, NOT JUST PRESENCE ════════════════════
 * The charge is only fail-closed if it runs BEFORE the writes. A refusal must
 * leave the row exactly as unpublishable as it already was; charge it after the
 * handler has attached the video and targets and a refused post is a SCHEDULED,
 * videoful, targetful, jobless row — which `recoverOverdueScheduledPosts` will
 * re-enqueue and publish for free once its `scheduledAt` passes. "Present but
 * late" is therefore a genuine free-post bug that a presence-only test would
 * wave through.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const ROUTE = path.join(ROOT, "app", "api", "posts", "[id]", "route.ts");
const ENQUEUE = path.join(ROOT, "lib", "scheduling", "enqueue.ts");

const ROUTE_SRC = fs.readFileSync(ROUTE, "utf8");
const ENQUEUE_SRC = fs.readFileSync(ENQUEUE, "utf8");

/**
 * ⚠️ COMMENTS ARE STRIPPED BEFORE ANY OFFSET IS TAKEN, AND THAT IS LOAD-BEARING.
 *
 * Every assertion below is an `indexOf` on a symbol name, so a symbol MENTIONED
 * IN PROSE is indistinguishable from one that is CALLED. That is not
 * hypothetical: a docblock added at the top of `patchHandler` explaining the
 * promotion charge put the string `recordScheduledPostPublishable` ~1,400 lines
 * ABOVE the real call, which
 *
 *   · broke the two guard-slice tests outright (the slice ran backwards), and
 *   · would have made the whole "THE CHARGE RUNS BEFORE EVERY WRITE" block pass
 *     VACUOUSLY — every `toBeLessThan` comparing against a comment that sits
 *     before all the writes by construction. A green suite proving nothing is
 *     worse than a red one.
 *
 * So the scanner reads CODE only. This is the same treatment
 * `__tests__/design/batch-plan-not-auto-publishable.test.ts` gives its own
 * source scan, and for the same reason.
 */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
}

/** The PATCH handler body only — the file also holds GET/DELETE. */
const PATCH_BODY = (() => {
  const src = code(ROUTE_SRC);
  const start = src.indexOf("async function patchHandler");
  expect(start, "patchHandler disappeared from app/api/posts/[id]/route.ts").toBeGreaterThan(-1);
  return src.slice(start);
})();

const at = (needle: string, hay = PATCH_BODY) => hay.indexOf(needle);

describe("PATCH /api/posts/[id] — the promotion seam exists", () => {
  it("calls the publish-seam charge", () => {
    // ⚠️ THE SENTINEL. Removing this line reopens PROMOTION_SEAM: a videoless
    // shell becomes a real post through an UPDATE, which no row-creation hook
    // can see, so it bypasses BOTH metering systems exactly as it did before.
    expect(at("recordScheduledPostPublishable")).toBeGreaterThan(-1);
    expect(ROUTE_SRC).toContain('from "@/lib/scheduling/hooks"');
  });

  it("blocks with 402 and the upsell numbers, not a 500 (spec Q6)", () => {
    expect(at("isScheduleCreditsRefusedError")).toBeGreaterThan(-1);
    const catchAt = at("isScheduleCreditsRefusedError");
    const branch = PATCH_BODY.slice(catchAt, catchAt + 900);
    expect(branch).toMatch(/status: 402/);
    for (const field of ["requiredCredits", "balanceCredits", "shortfallCredits"]) {
      expect(branch, `the 402 must carry ${field} as a typed field`).toContain(field);
    }
  });

  it("fires on a TRANSITION, and only on a row that has never been publishable", () => {
    // `post.publishJobId == null` is what keeps ordinary edits — caption
    // autosave, reorder, reschedule, retarget, approve/release — entirely off
    // the credit path, and what makes the seam fire at most once in a post's
    // life. The two disjuncts are the two shapes that actually promote a row:
    // first targets on a draft, and a videoless shell gaining a video.
    const guard = PATCH_BODY.slice(
      PATCH_BODY.indexOf("const promotesToPublishable ="),
      at("recordScheduledPostPublishable"),
    );
    expect(guard).toMatch(/post\.publishJobId == null/);
    expect(guard).toMatch(/effectiveVideoId != null/);
    expect(guard).toMatch(/isDraftFinalize/);
    expect(guard).toMatch(/gainsVideo/);
  });

  it("never charges a tutorial post", () => {
    const guard = PATCH_BODY.slice(
      PATCH_BODY.indexOf("const promotesToPublishable ="),
      at("recordScheduledPostPublishable"),
    );
    expect(guard).toMatch(/!isExistingTutorialPost/);
  });

  it("GUARDS THE GUARD: the comment stripper does not blind or fake the scan", () => {
    // Half 1 — prose naming the seam cannot be mistaken for the call. This is
    // the exact shape that broke this file.
    expect(code("  // recordScheduledPostPublishable is charged here\nconst x = 1;")).not.toContain(
      "recordScheduledPostPublishable",
    );
    expect(code("/**\n * recordScheduledPostPublishable\n */\nconst y = 2;")).not.toContain(
      "recordScheduledPostPublishable",
    );
    // Half 2 — and it still sees real code, so the assertions above are not
    // passing against an empty string.
    expect(code("await recordScheduledPostPublishable(intent, id);")).toContain(
      "recordScheduledPostPublishable",
    );
    expect(PATCH_BODY).toContain("const promotesToPublishable =");
  });
});

describe("THE CHARGE RUNS BEFORE EVERY WRITE — refusal must change nothing", () => {
  const chargeAt = at("recordScheduledPostPublishable");

  it("precedes the publishJobId mint", () => {
    const mintAt = at("publishJobId: newJobId");
    expect(mintAt).toBeGreaterThan(-1);
    expect(chargeAt).toBeLessThan(mintAt);
  });

  it("precedes every ScheduledPost write in the handler", () => {
    // Not just the mint: the parent write attaches the video and the targets,
    // which is what would make a refused row sweep-eligible.
    // Provider-owned rows return after metadata-only writes; they cannot reach
    // legacy promotion. Keep this sentinel scoped to the legacy mutation path.
    const legacyStart = PATCH_BODY.indexOf("isPostingPaused()");
    expect(legacyStart).toBeGreaterThan(-1);
    const writes = [...PATCH_BODY.slice(legacyStart).matchAll(/prisma\.scheduledPost\.(update|updateMany|create)\(/g)];
    expect(writes.length, "the write detector matched nothing — it broke").toBeGreaterThan(0);
    const firstWrite = legacyStart + writes[0].index!;
    expect(
      chargeAt,
      "the promotion charge runs AFTER a ScheduledPost write: a refusal would " +
        "leave a videoful, targetful, jobless SCHEDULED row that " +
        "recoverOverdueScheduledPosts re-enqueues and publishes for free",
    ).toBeLessThan(firstWrite);
  });

  it("precedes every queue side effect in the handler", () => {
    const addAt = at("postQueue.add(");
    expect(addAt).toBeGreaterThan(-1);
    expect(chargeAt).toBeLessThan(addAt);
  });

  it("GUARDS THE GUARD: the ordering assertions can actually fail", () => {
    // Without this, a broken `indexOf` returning -1 everywhere would make every
    // `toBeLessThan` above pass vacuously.
    expect(chargeAt).toBeGreaterThan(-1);
    expect(at("publishJobId: newJobId")).toBeGreaterThan(chargeAt);
  });
});

describe("enqueueScheduledPublish charges before both rails", () => {
  // Scoped to the FUNCTION BODY: the module docblock quotes the old hand-rolled
  // `postQueue.add` sequence verbatim, and a whole-file search would match that
  // comment at offset ~639 and make the ordering assertions nonsense.
  const BODY = code(ENQUEUE_SRC).slice(
    code(ENQUEUE_SRC).indexOf("export async function enqueueScheduledPublish"),
  );
  const chargeAt = BODY.indexOf("await recordScheduledPostPublishable(");

  it("calls the seam", () => {
    expect(chargeAt).toBeGreaterThan(-1);
  });

  // ⛔ SUPERSEDED, AND BY SOMETHING STRICTLY STRONGER (2026-08-12).
  //
  // This used to read "runs ABOVE the destination split", because the charge
  // decided premium-ness for ITSELF and had to run before either rail was
  // taken. Its reason — "charging below the split would make the metered tiers
  // the free ones" — is still exactly right; what changed is that the seam no
  // longer has an opinion to place above or below anything. It CONSUMES the
  // resolved destination, so the resolution must now come FIRST, and the
  // property that carries the money is that nothing is DELIVERED before the
  // charge.
  //
  // Both halves are pinned below, so this is a strengthening and not a
  // loosening: (a) the destination is resolved once and handed to the charge,
  // and (b) the charge still precedes every delivery on both rails.
  it("resolves the destination ONCE and hands it to the charge", () => {
    const splitAt = BODY.indexOf("await resolvePublishDestination(");
    expect(splitAt).toBeGreaterThan(-1);
    expect(splitAt).toBeLessThan(chargeAt);
    // A positively deleted post has a separate refund-only terminal branch.
    // It never reaches the charged delivery path, so each execution resolves once.
    const missingAt = BODY.indexOf("if (owner === null) {");
    const liveAt = BODY.indexOf("if (!owner || !isLegacyPublishTransport(owner))");
    expect(missingAt).toBeGreaterThan(-1);
    expect(liveAt).toBeGreaterThan(missingAt);
    const missingPath = BODY.slice(missingAt, liveAt);
    expect([...missingPath.matchAll(/resolvePublishDestination\s*\(/g)]).toHaveLength(1);
    expect(missingPath).toContain("await refundUnplaceableScheduledPost(");
    expect(missingPath).toContain("throw new Error(");
    expect(missingPath).not.toContain("recordScheduledPostPublishable(");
    expect([...BODY.slice(liveAt).matchAll(/resolvePublishDestination\s*\(/g)]).toHaveLength(1);
    // ...and its verdict is what the charge is called with.
    expect(BODY).toContain("recordScheduledPostPublishable(intent, postId, destination)");
  });

  it("still runs ABOVE both rails' DELIVERY — nothing goes out before it is paid", () => {
    // ⚠️ EXTERNAL_SHEET is the PRO/MAX rail (spec Q4) and PRO/MAX are exactly
    // the credit-metered plans. A charge below either delivery would make the
    // metered tier the free one.
    const sheetAt = BODY.indexOf("handOffToExternalSheet(");
    expect(sheetAt).toBeGreaterThan(-1);
    expect(chargeAt).toBeLessThan(sheetAt);
  });

  it("runs before the publishJobId write and the queue add", () => {
    const mintAt = BODY.indexOf("const jobId = `post-${postId}-${Date.now()}`");
    const addAt = BODY.indexOf("postQueue.add(");
    const updateAt = BODY.indexOf("prisma.scheduledPost.updateMany(");
    expect(mintAt).toBeGreaterThan(-1);
    expect(addAt).toBeGreaterThan(-1);
    expect(updateAt).toBeGreaterThan(-1);
    expect(chargeAt).toBeLessThan(mintAt);
    expect(chargeAt).toBeLessThan(updateAt);
    expect(chargeAt).toBeLessThan(addAt);
  });
});
