/**
 * EVERY WRITER OF A STORAGE KEY MUST VALIDATE THE KEY.
 *
 * ── The class this guards, not the bug ───────────────────────────────────────
 * All orgs, all creators and all visitors share ONE S3 bucket
 * (`getBucket()` in lib/storage.ts). `createSignedDownloadUrl` signs whatever
 * key it is given and `deleteStorageObject` destroys whatever key it is given —
 * neither knows or can know who is entitled to it. So the ONLY thing standing
 * between a request body and another tenant's private object is whether the
 * route that writes the key checked it first.
 *
 * On 2026-08-28 an independent cross-model audit found that
 * `app/api/community/courses/lessons/[id]/route.ts` PATCH did not. The guard it
 * needed (`isLessonUploadPath`) already existed and its three sibling multipart
 * routes already called it; PATCH was simply the fourth door onto the same
 * write, and the one without a lock. That single omission was a cross-tenant
 * READ (point a lesson at a victim's key; `play` signs it for every member) and
 * an UNRECOVERABLE cross-tenant DELETE (PATCH again and the sweep destroys the
 * victim's object). The same sweep, working through the same audit, turned up
 * three more unguarded writers in the portfolio family.
 *
 * ── Why a source guard and not just the behavioural tests ────────────────────
 * A 98-agent audit had already reviewed this area and concluded "tenancy
 * holds". It even NAMED this pattern — "two doors to one write, only one door
 * does the work" — and still missed its most dangerous instance, because it
 * verified tenancy by reading the AUTH HELPERS (which are genuinely tight)
 * instead of asking whether every WRITER calls the guard. `requireOrgLeader`
 * and `findOwnedLesson` both PASS on the exploit: the caller really is a leader
 * and really does own that lesson. What they never constrained is the KEY the
 * leader then names. Authorising the actor is not authorising the operand.
 *
 * Human and agent review has now failed at this twice. A per-route test only
 * pins the routes someone thought to write a test for; this file fails when the
 * NEXT one appears. That is the deliverable — the individual fixes are worth
 * less than the thing that stops the fifth door being cut.
 *
 * ── What it actually checks ──────────────────────────────────────────────────
 * A file under `app/api/**` is a WRITER if its request schema declares a field
 * whose name is a known storage-key column (`videoPath`, `logoPath`,
 * `storagePath`, …). A writer must name at least one recognised validator in
 * the same file. That is a coarse test on purpose:
 *
 *   - it can be satisfied by a call that is present but wrong (a validator on
 *     the wrong variable), so it is a FLOOR, never a proof; and
 *   - it cannot see a writer that spells its field something new.
 *
 * Both are accepted. The failure mode it removes is the one that actually
 * happened — a new route copying an existing shape and quietly omitting the
 * check — and it removes it at authoring time, in the author's own diff, which
 * no audit scheduled months later can do.
 *
 * ⛔ FIXING A FAILURE FROM THIS FILE MEANS ADDING THE VALIDATION. Adding the
 * new route to `ALLOWED` is correct ONLY when the key is minted server-side or
 * read off an already-ownership-scoped row, and the entry must say which. A
 * bare allowlist entry to get green is how this bug is reintroduced.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "../design/strip-comments";

const ROOT = process.cwd();

/**
 * Columns that hold a BUCKET KEY.
 *
 * Derived by reading prisma/schema.prisma for every column whose value is
 * passed to a storage primitive. Deliberately NOT auto-derived from the schema:
 * a hand-kept list forces a human to think when a new key column is added, and
 * the thinking is the point. `imageUrl`/`brandLogo` are excluded — they hold
 * absolute URLs, and their readers pass `http(s)` straight through.
 */
const KEY_FIELDS = [
  "videoPath",
  "pdfPath",
  "videoRenditionPath",
  "storagePath",
  "storagePaths",
  "logoPath",
  "screenshotPath",
  "assetPath",
  "deliveredAssetPath",
  "supersededAssetPath",
];

/**
 * A field is only interesting when the route ACCEPTS it from the request —
 * either as a zod schema key, or as an object property read straight off the
 * parsed body. `videoPath: video.storagePath` in a RESPONSE projection is not a
 * writer and must not trip this, which is why the right-hand side is pinned
 * rather than matching the field name alone.
 *
 * The `parsed.data` / `data.` / `rest.` / `body.` forms matter: several routes
 * declare their zod schema in a lib module, so `storagePath: z.` never appears
 * in the route file at all (app/api/org/resources/route.ts is one). Matching
 * only the schema form made this guard blind to exactly the routes that share
 * their validation logic — the ones most likely to acquire a second door.
 */
const acceptsField = (src: string, field: string) =>
  new RegExp(
    `\\b${field}\\s*:\\s*(z\\.|parsed\\.data|data\\.|rest\\.|body\\.|input\\.)`,
  ).test(src);

/**
 * Anything that constrains a key against a server-derived prefix. A file that
 * names one of these has at least been through the thought.
 *
 * Adding a name here is adding a VALIDATOR, not an excuse: whatever goes in
 * must rebuild its expected prefix from the server's own ids, never from the
 * request.
 */
const VALIDATORS = [
  "isLessonUploadPath",
  "isOrgResourceStoragePath",
  "isOwnedEditDeliveryPath",
  "isOwnedEditRequestAssetPath",
  "isPortfolioAssetPath",
  "isPortfolioBrandLogoPath",
  "storageKeyIsOwnedBy",
  "verifyIngredientObjects",
  // DELEGATES — these are not predicates themselves; each one immediately
  // hands the key to one of the predicates above and refuses on failure.
  // A name may join this list ONLY if that is true of it:
  //   createFileResourceFromUpload -> isOrgResourceStoragePath (lib/org/resources.ts)
  //   discardIngredientObjects     -> isOwnedEditRequestAssetPath (lib/editor/ingredient-storage.ts)
  "createFileResourceFromUpload",
  "discardIngredientObjects",
];

/**
 * Writers that legitimately need no validator, each with the reason.
 *
 * ⚠️ Every entry here is a claim that the key is NOT client-supplied. If that
 * stops being true the entry is a hole, so the reason is mandatory and it must
 * name the mechanism, not merely assert safety.
 */
const ALLOWED: Record<string, string> = {
  // Accepts `screenshotPath` but validates it with an INLINE prefix check
  // (`feedback/${userId}/` + a `..` reject) rather than a named helper, then
  // re-verifies with headObject. Inline is fine; unchecked is not.
  "app/api/help/feedback/route.ts":
    "inline `feedback/${userId}/` prefix check + `..` reject, then headObject",
};

/**
 * Every route file under app/api.
 *
 * Walked with `readdirSync` rather than a glob because the repo's other source
 * guards do (see `__tests__/design/no-coming-soon.test.ts`) and because it
 * needs no dependency — the sweep must never be the reason this guard is
 * skipped.
 */
function routeFiles(dir = "app/api", out: string[] = []): string[] {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (e.name === "__tests__" || e.name === "node_modules") continue;
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) routeFiles(rel, out);
    else if (e.name.endsWith(".ts")) out.push(rel);
  }
  return out.sort();
}

describe("every app/api route that accepts a storage key validates it", () => {
  /**
   * The guard itself. Comments are stripped first — this repo has had prose
   * satisfy a source guard before, and a docblock that merely MENTIONS
   * `isLessonUploadPath` must not count as calling it. (Which also lets every
   * file here, including this one, document itself freely.)
   */
  it.each(routeFiles())("%s", (file) => {
    const src = stripComments(readFileSync(join(ROOT, file), "utf8"));

    const accepted = KEY_FIELDS.filter((f) => acceptsField(src, f));
    if (accepted.length === 0) return; // not a writer

    if (ALLOWED[file]) {
      expect(
        ALLOWED[file].length,
        `${file} is allowlisted but gives no reason — say why the key cannot be attacker-chosen`,
      ).toBeGreaterThan(20);
      return;
    }

    const found = VALIDATORS.filter((v) => src.includes(v));
    expect(
      found.length > 0,
      [
        `${file} accepts ${accepted.join(", ")} from the request but calls no key validator.`,
        "",
        "Every org shares ONE bucket. An unvalidated key here is a cross-tenant READ",
        "(the read side signs whatever the row holds) and, on any route that sweeps a",
        "replaced path, an UNRECOVERABLE cross-tenant DELETE.",
        "",
        "Fix it by rebuilding the expected prefix from the SERVER's own ids and",
        "rejecting anything else — see `isLessonUploadPath` in",
        "lib/community/lesson-upload-limits.ts, and the four routes that call it.",
        "Reject with 403 `{ error: \"Invalid upload path\" }` to match its siblings.",
        "",
        "Allowlist this file ONLY if the key is minted server-side or read off an",
        "already-ownership-scoped row, and say which in the ALLOWED entry.",
      ].join("\n"),
    ).toBe(true);
  });
});

describe("the guard's own preconditions", () => {
  /**
   * A guard nobody can trip is not a guard. If `KEY_FIELDS` or `acceptsField`
   * ever stops matching real routes — a zod rename, a schema-builder change —
   * every file would silently "pass" by matching nothing. This asserts the
   * detector still fires on the routes we KNOW are writers.
   */
  it.each([
    "app/api/community/courses/lessons/[id]/route.ts",
    "app/api/admin/portfolio-brands/route.ts",
    "app/api/admin/portfolio-builder/brands/route.ts",
    "app/api/org/resources/route.ts",
  ])("still recognises %s as a writer", (file) => {
    const src = stripComments(readFileSync(join(ROOT, file), "utf8"));
    expect(KEY_FIELDS.some((f) => acceptsField(src, f))).toBe(true);
  });

  /** …and that the sweep sees a realistic number of routes at all. */
  it("scans the whole app/api tree", () => {
    expect(routeFiles().length).toBeGreaterThan(100);
  });

  /**
   * The four lesson routes are the reference implementation this whole class of
   * guard is modelled on. If one ever loses its call, the behavioural tests
   * catch the lesson case — this catches the SHAPE, so the reference cannot rot
   * into something the message above points at misleadingly.
   */
  it.each([
    "app/api/community/courses/lessons/[id]/route.ts",
    "app/api/community/courses/lessons/[id]/multipart/sign/route.ts",
    "app/api/community/courses/lessons/[id]/multipart/complete/route.ts",
    "app/api/community/courses/lessons/[id]/multipart/abort/route.ts",
  ])("%s still calls isLessonUploadPath", (file) => {
    const src = stripComments(readFileSync(join(ROOT, file), "utf8"));
    expect(src).toContain("isLessonUploadPath(");
  });

  /**
   * The READ side, independently. Even with every writer guarded, a row written
   * before the fix (or by a writer that slips past the coarse check above) would
   * still be signed for every member. `play` re-verifies the key against the
   * lesson's own prefix before signing; that is defence in depth and it must not
   * be "simplified" away.
   */
  it("play/route.ts re-verifies the key it is about to sign", () => {
    const src = stripComments(
      readFileSync(
        join(ROOT, "app/api/community/courses/lessons/[id]/play/route.ts"),
        "utf8",
      ),
    );
    expect(src).toContain("lessonUploadPrefix(");
    // …and the check must come BEFORE the signing call, not after it.
    expect(src.indexOf("lessonUploadPrefix(")).toBeLessThan(
      src.indexOf("createSignedDownloadUrl("),
    );
  });

  /**
   * The DELETE side of the lesson route, likewise. Both sweeps act on keys read
   * off the ROW, and a poisoned row must not turn a legitimate save or delete
   * into the destruction of somebody else's object.
   */
  it("the lesson route never deletes a key it has not prefix-checked", () => {
    const src = stripComments(
      readFileSync(
        join(ROOT, "app/api/community/courses/lessons/[id]/route.ts"),
        "utf8",
      ),
    );
    expect(src).toContain("deleteStorageObject(");
    // One definition plus the three sites that reach a delete: the PATCH sweep,
    // and the video and PDF slots of the DELETE handler. (The rendition delete
    // sits inside the video slot's own guarded branch, so it needs no fourth.)
    expect(src.split("isOwnLessonStorageKey(").length - 1).toBeGreaterThanOrEqual(4);
  });
});

describe("the shared key validators reject what they must", () => {
  /**
   * Unit-level proof that the predicates the guard above trusts are not
   * themselves prefix-only. Cheap, and it is the assumption everything else
   * rests on.
   */
  it("isLessonUploadPath pins the whole key, not just the prefix", async () => {
    const { isLessonUploadPath, lessonUploadKey } = await import(
      "@/lib/community/lesson-upload-limits"
    );
    const uuid = "11111111-1111-4111-8111-111111111111";
    expect(isLessonUploadPath(lessonUploadKey("o", "l", uuid, "mp4"), "o", "l")).toBe(true);
    for (const bad of [
      `community-courses/o/l/../../victim/l/${uuid}.mp4`,
      `community-courses/o/l/sub/${uuid}.mp4`,
      "community-courses/o/l/",
      `community-courses/o-evil/l/${uuid}.mp4`,
      `community-courses/victim/l/${uuid}.mp4`,
      null,
      42,
    ]) {
      expect(isLessonUploadPath(bad, "o", "l"), String(bad)).toBe(false);
    }
  });

  it("the portfolio predicates pin the whole key too", async () => {
    const {
      isPortfolioAssetPath,
      isPortfolioBrandLogoPath,
      portfolioAssetKey,
      portfolioBrandLogoKey,
    } = await import("@/lib/portfolio/asset-paths");
    const id = "abcdefghijklmnopqrstuvwx"; // 24 chars, cuid2-shaped
    expect(isPortfolioAssetPath(portfolioAssetKey(id, "jpg"))).toBe(true);
    expect(isPortfolioBrandLogoPath(portfolioBrandLogoKey(id, "png"))).toBe(true);
    for (const bad of [
      "portfolio-assets/../community-courses/victim/l/x.mp4",
      "portfolio-assets/sub/dir/x.jpg",
      "portfolio-assets/",
      "portfolio-assets/x.jpg", // id too short to be a cuid2
      "other-prefix/" + id + ".jpg",
      null,
    ]) {
      expect(isPortfolioAssetPath(bad), String(bad)).toBe(false);
      expect(isPortfolioBrandLogoPath(bad), String(bad)).toBe(false);
    }
    // A submitted asset may never masquerade as an admin-curated brand logo,
    // and vice versa — they are different trust levels in the same prefix.
    expect(isPortfolioAssetPath(portfolioBrandLogoKey(id, "png"))).toBe(false);
    expect(isPortfolioBrandLogoPath(portfolioAssetKey(id, "png"))).toBe(false);
  });
});
