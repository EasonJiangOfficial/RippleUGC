/**
 * lib/editor/__tests__/tax-form-privacy.test.ts
 *
 * ⛔ THE GUARD THAT THE MOST SENSITIVE ARTEFACT IN THIS PRODUCT CANNOT LEAK.
 *
 * Owner, 2026-08-09: "can I just send them a form through ripple and they have
 * to fill it out and reupload it into ripple and we're good". A signed W-8BEN
 * carries FULL LEGAL NAME, RESIDENTIAL ADDRESS, DATE OF BIRTH and often a
 * FOREIGN TAX ID.
 *
 * ═══ WHY THIS FILE IS STRUCTURAL AND NOT BEHAVIOURAL ═══════════════════════
 * CORRECTED 2026-08-15 — this paragraph used to say the bucket carried an
 * UNCONDITIONAL public-read grant to `Principal: "*"` and that removing it
 * was PLANNED, NOT DONE. That grant is now GONE (verified directly against
 * AWS: the bucket policy holds only `AllowCloudFrontServicePrincipal`,
 * `get-bucket-policy-status` returns `"IsPublic": false`, and an
 * unauthenticated GET on a real object key 403s — see `lib/storage-url.ts`,
 * `getPublicUrl`). So today, an anonymous internet user genuinely CANNOT GET
 * a tax-form object by guessing or leaking its key: the CDN would still
 * refuse it exactly like everything else, since CloudFront only ever proxies
 * what the OAC-scoped bucket policy allows.
 *
 * That does NOT make `formStoragePath` any less of a BEARER TOKEN, and this
 * file's guards get STRONGER for it, not weaker — the actual risk moved, it
 * didn't shrink:
 *   1. All four S3 PublicAccessBlock settings are still `false`. Nothing at
 *      the account level stops a public policy from being re-added — a
 *      single policy edit, with zero code change, would re-expose every
 *      object in the bucket including every W-8BEN on file. The KEY is the
 *      only thing standing between "private" and "public" at that point, so
 *      it must be treated as sensitive unconditionally, not "sensitive
 *      because the bucket happens to be locked down right now."
 *   2. `createSignedDownloadUrl` (the verb this lane actually uses) issues a
 *      SigV4-authenticated URL good for the caller regardless of the bucket
 *      policy — so this lane's real job was never "the bucket is private," it
 *      was "never call `getPublicUrl` on this key, ever," which is exactly
 *      what the scans below still enforce.
 * So `EditorTaxForm.formStoragePath` remains a BEARER TOKEN for the document
 * by design, not by accident of a policy that could be relied on. The
 * realistic regression is not an exploit; it is somebody adding
 * `formStoragePath: true` to a select so the admin table can show a download
 * link, which would be new behaviour that every behavioural test happily
 * passes.
 *
 * So this file DERIVES from the tree, in both directions:
 *   · which runtime files SELECT the key                → exactly one
 *   · which runtime files CALL the one reveal function  → exactly one
 * and it proves each scan can actually fail.
 *
 * ⚠️ COMMENTS ARE STRIPPED BEFORE MATCHING. Every file in this lane discusses
 * `formStoragePath`, the public bucket and `getPublicUrl` at length in its
 * header — precisely so a future reader does not wire them together — and a
 * naive text search would flag that prose as the violation it warns against.
 * (That exact bug has bitten this repo four times.)
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS } from "../payout-destination";
import { EDITOR_TAX_FORM_PREFIX } from "../tax-form-catalog";

/** Repo root — this file lives at <root>/lib/editor/__tests__/. */
const ROOT = join(__dirname, "..", "..", "..");
const SOURCE_DIRS = ["lib", "app", "worker", "components", "hooks"] as const;
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  ".git",
  ".claude",
  "__tests__",
]);

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    let s;
    try {
      s = statSync(full);
    } catch {
      continue;
    }
    if (s.isDirectory()) walk(full, out);
    else if (
      (name.endsWith(".ts") || name.endsWith(".tsx")) &&
      !name.endsWith(".test.ts") &&
      !name.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out;
}

const RUNTIME_FILES = SOURCE_DIRS.flatMap((d) => walk(join(ROOT, d)));
const rel = (f: string) => relative(ROOT, f).split(sep).join("/");

function filesMatching(re: RegExp): string[] {
  return RUNTIME_FILES.filter((f) => re.test(stripComments(readFileSync(f, "utf8"))))
    .map(rel)
    .sort();
}

describe("the scan is real", () => {
  it("walks a plausible number of runtime files", () => {
    // If the walk silently matched nothing, every assertion below would compare
    // an empty list to an empty list and pass while proving nothing.
    expect(RUNTIME_FILES.length).toBeGreaterThan(300);
  });

  it("the comment-stripper still leaves real code behind", () => {
    const code = stripComments(
      readFileSync(join(ROOT, "lib/editor/tax-form.ts"), "utf8"),
    );
    expect(code).toMatch(/export async function revealEditorTaxFormForAdmin/);
    expect(code).toMatch(/from "@\/lib\/prisma"/);
  });

  it("stripping DOES remove the prose that would otherwise trip the scans", () => {
    // The headers in this lane deliberately name `formStoragePath`,
    // `getPublicUrl` and the bucket's access posture. Prove the stripper eats
    // them, or the guards below would be permanently red for documentation.
    //
    // RE-POINTED 2026-08-10, and deliberately onto a STRONGER sentinel. This
    // case used to key on the phrase "PUBLICLY-ADDRESSABLE" from that header.
    // That phrase was a factual CLAIM about the bucket, and when the claim was
    // corrected (the grant is gone; an unauthenticated GET now 403s) the
    // sentinel vanished and this meta-test failed for a documentation edit —
    // pointing at itself rather than at anything real.
    //
    // `formStoragePath` is a better sentinel because it is not prose at all:
    // it is the exact identifier the `⛔ exactly ONE place selects…` scans
    // below hunt for, so this case now proves the precise thing it exists to
    // prove — a comment naming that column does not register as a selector.
    const raw = readFileSync(join(ROOT, "lib/editor/tax-form-catalog.ts"), "utf8");
    expect(raw).toContain("formStoragePath");
    expect(stripComments(raw)).not.toContain("formStoragePath");
  });
});

describe("⛔ exactly ONE place selects the tax document's storage key", () => {
  /**
   * A Prisma `select` of the column, i.e. `formStoragePath: true`. Deliberately
   * NARROWER than "the identifier appears": `lib/editor/payout-destination.ts`
   * carries the literal STRING `"formStoragePath"` as an entry in
   * `EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS`, which is the OPPOSITE of a leak
   * — flagging it would push someone to delete the very list entry that
   * protects the column.
   */
  const selectors = filesMatching(/formStoragePath\s*:\s*true/);
  /** Anything that READS the value off a row. */
  const readers = filesMatching(/\.formStoragePath\b/);

  it("is lib/editor/tax-form.ts and the confirm route, and nothing else", () => {
    // The confirm route reads the key to `headObject` the uploaded bytes; it is
    // scoped to the session editor's own PENDING row and the value never
    // reaches a response. Any THIRD file naming this column is the regression.
    expect(selectors).toEqual([
      "app/api/editor/tax-form/route.ts",
      "lib/editor/tax-form.ts",
    ]);
    expect(readers).toEqual([
      "app/api/editor/tax-form/route.ts",
      "lib/editor/tax-form.ts",
    ]);
  });

  it("the scan is not vacuous — it does find those files", () => {
    expect(selectors.length).toBe(2);
    expect(readers.length).toBe(2);
  });

  it("inside tax-form.ts, ONLY the named reveal function selects it", () => {
    const code = stripComments(
      readFileSync(join(ROOT, "lib/editor/tax-form.ts"), "utf8"),
    );
    // ⚠️ The SELECT, not every mention: the column is also WRITTEN once, by
    // `beginEditorTaxFormUpload`, which is how the key gets stored at all.
    const selects = code.match(/formStoragePath\s*:\s*true/g) ?? [];
    expect(selects.length).toBe(1);
    // And that one select is inside the reveal function — not in any of the
    // view/list selects above it.
    const revealAt = code.indexOf(
      "export async function revealEditorTaxFormForAdmin",
    );
    expect(revealAt).toBeGreaterThan(-1);
    expect(code.indexOf("formStoragePath: true")).toBeGreaterThan(revealAt);
  });

  it("the forbidden-field LIST entry is not what the scan is counting", () => {
    // Non-vacuity for the narrowing above: the list entry exists, is a plain
    // string, and must NOT be treated as a select.
    const list = stripComments(
      readFileSync(join(ROOT, "lib/editor/payout-destination.ts"), "utf8"),
    );
    expect(list).toContain('"formStoragePath"');
    expect(list).not.toMatch(/formStoragePath\s*:\s*true/);
    expect(selectors).not.toContain("lib/editor/payout-destination.ts");
  });
});

describe("⛔ the ONE exit has exactly ONE caller, and it is admin-gated and logged", () => {
  const callers = RUNTIME_FILES.filter((f) => {
    if (rel(f) === "lib/editor/tax-form.ts") return false; // declares it
    return /revealEditorTaxFormForAdmin\s*\(/.test(
      stripComments(readFileSync(f, "utf8")),
    );
  })
    .map(rel)
    .sort();

  it("is called ONLY from the admin tax-form route", () => {
    expect(callers).toEqual(["app/api/admin/editor-tax-forms/route.ts"]);
  });

  it("the scan is not vacuous — it does find that one caller", () => {
    // A rename or a wrapper would empty this list and silently retire the
    // invariant.
    expect(callers.length).toBe(1);
  });

  it("that caller is behind requireAdmin AND writes an access-log row", () => {
    const code = stripComments(
      readFileSync(join(ROOT, "app/api/admin/editor-tax-forms/route.ts"), "utf8"),
    );
    /**
     * NARROWED, not weakened (owner 2026-08-27: *"these partner admin accounts
     * need to have toggles and management for all admin pages"*). This route
     * moved from full-admin-only to `requireAdmin("page:editors")` — a full
     * admin, or a scoped admin explicitly granted the Editors page. That grant
     * is marked SENSITIVE (it reaches editor payouts and W-9 / W-8 tax PII) and
     * is in no preset, so nobody holds it by accident, and
     * __tests__/admin-capabilities/money-default-deny.test.ts asserts that an
     * admin holding every OTHER grant is still refused.
     */
    expect(code).toMatch(/requireAdmin\("page:editors"\)/);
    // ⚠️ THE PAIR. Retrieval without a log is a read nobody can account for.
    expect(code).toMatch(/recordEditorTaxFormAccess\s*\(/);
    // And the retrieval is a POST, so middleware 403s it under a view-as cookie.
    expect(code).toMatch(/export const POST/);
  });

  /**
   * NARROWED (v2/catchup merge repair), and deliberately not weakened.
   *
   * This used to flag ANY `createSignedDownloadUrl` call under
   * `app/api/editor`, on the assumption that no editor route legitimately
   * signs a download. That stopped being true:
   * `app/api/editor/posts/[id]/edit-assets/route.ts` signs short-lived GETs
   * for `PostEditAsset.storagePath` — the CREATOR'S OWN CLIPS for a job the
   * editor is assigned to, scoped by the assignment set. Those keys are in a
   * different lane from `EditorTaxForm.formStoragePath` and always were.
   *
   * The invariant being guarded is unchanged: an editor route may not reach
   * the tax-form document. The reveal function stays forbidden OUTRIGHT, and
   * signing stays forbidden in any editor route that ALSO touches the
   * tax-form lane — which is exactly the shape the real regression would take
   * (somebody adds a "download my W-8BEN back" endpoint under app/api/editor).
   * Both halves are proven non-vacuous in the case below.
   */
  const TAX_FORM_LANE = /formStoragePath|EDITOR_TAX_FORM_PREFIX|taxForm|tax-form/;

  it("⛔ no EDITOR-facing route can reach the reveal at all", () => {
    // ⚠️ NARROWED (merge repair), and only on the SECOND clause. The reveal
    // itself is still an absolute ban anywhere under app/api/editor. The
    // `createSignedDownloadUrl` clause used to be absolute too, which was only
    // ever true by accident: it is the GENERIC storage signer, and production's
    // editor edit-assets route signs a creator's FOOTAGE with it — nothing to do
    // with tax forms. What the clause is actually guarding is an editor route
    // signing a key inside the tax-form namespace directly, so the signer now
    // only counts when the file also names that lane.
    const TAX_FORM_LANE =
      /revealEditorTaxFormForAdmin|EDITOR_TAX_FORM_PREFIX|editor-tax-forms|isOwnedEditorTaxFormPath|@\/lib\/editor\/tax-form/;
    const editorRoutes = walk(join(ROOT, "app/api/editor")).filter((f) => {
      const src = stripComments(readFileSync(f, "utf8"));
      if (/revealEditorTaxFormForAdmin\s*\(/.test(src)) return true;
      return /createSignedDownloadUrl/.test(src) && TAX_FORM_LANE.test(src);
    });
    expect(editorRoutes.map(rel)).toEqual([]);
    // Non-vacuity: there ARE editor routes to scan.
    expect(walk(join(ROOT, "app/api/editor")).length).toBeGreaterThan(5);
  });

  it("the narrowed scan can still fail — both halves match real text", () => {
    // Half 1: the reveal name is a hit on its own, no lane word needed.
    expect(/revealEditorTaxFormForAdmin/.test("revealEditorTaxFormForAdmin(")).toBe(
      true,
    );
    // Half 2: signing INSIDE the tax-form lane is a hit.
    const hypothetical =
      "const u = await createSignedDownloadUrl(form.formStoragePath, 60);";
    expect(
      /createSignedDownloadUrl/.test(hypothetical) &&
        TAX_FORM_LANE.test(hypothetical),
    ).toBe(true);
    // And the exemption is NARROW: the one editor route that legitimately
    // signs a download carries no tax-form lane word at all.
    const code = stripComments(
      readFileSync(
        join(ROOT, "app/api/editor/posts/[id]/edit-assets/route.ts"),
        "utf8",
      ),
    );
    expect(/createSignedDownloadUrl/.test(code)).toBe(true);
    expect(TAX_FORM_LANE.test(code)).toBe(false);
  });
});

describe("⛔ nothing turns a tax-form key into a PUBLIC url", () => {
  const LANE = [
    "lib/editor/tax-form.ts",
    "lib/editor/tax-form-catalog.ts",
    "app/api/editor/tax-form/route.ts",
    "app/api/editor/tax-form/upload-url/route.ts",
    "app/api/admin/editor-tax-forms/route.ts",
  ];

  it.each(LANE)("%s never calls getPublicUrl", (f) => {
    // `getPublicUrl` emits a CDN or bare-bucket URL that needs no credentials.
    // For a marketing clip that is the point; for a signed W-8BEN it is the
    // whole disclosure. `createSignedDownloadUrl` is the only correct verb.
    const code = stripComments(readFileSync(join(ROOT, f), "utf8"));
    expect(code).not.toMatch(/getPublicUrl|getPublicUrlSafe/);
    expect(code).not.toMatch(/amazonaws\.com|MEDIA_CDN_URL/);
  });

  it.each(LANE)("%s never logs anything", (f) => {
    // A log line is the leak that survives longest, and everything in this lane
    // is either the key or a document identifier.
    const code = stripComments(readFileSync(join(ROOT, f), "utf8"));
    expect(code).not.toMatch(/console\.(log|info|warn|error|debug)/);
  });

  it("the storage PREFIX appears in no client component", () => {
    // A client bundle carrying the key namespace is a hint about where to
    // guess. Matched WITH the trailing slash so the admin route's URL
    // (`/api/admin/editor-tax-forms`, which a client obviously must know) is
    // not confused with the storage namespace (`editor-tax-forms/...`).
    const namespace = `${EDITOR_TAX_FORM_PREFIX}/`;
    const clients = RUNTIME_FILES.filter((f) =>
      readFileSync(f, "utf8").includes('"use client"'),
    );
    const offenders = clients
      .filter((f) => stripComments(readFileSync(f, "utf8")).includes(namespace))
      .map(rel);
    expect(offenders).toEqual([]);
    // Non-vacuity: there ARE client components, and one of them IS the editor
    // earnings screen that does the upload.
    expect(clients.length).toBeGreaterThan(50);
    expect(clients.map(rel)).toContain(
      "components/editor/EditorEarningsView.tsx",
    );
  });

  it("the matcher BITES — a file that does build a public URL exists", () => {
    // A guard that cannot fail is worse than no guard.
    const posts = stripComments(
      readFileSync(join(ROOT, "app/api/posts/[id]/route.ts"), "utf8"),
    );
    expect(posts).toMatch(/getPublicUrl/);
  });
});

describe("⛔ ONE forbidden-field list, not a second one", () => {
  it("the tax key is on the SHARED list the route sentinels iterate", () => {
    // The sibling lane created this list precisely because a projection drifted
    // past a sentinel that hand-listed what it remembered. Starting a second
    // list for tax forms would recreate that failure.
    expect([...EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS]).toContain(
      "formStoragePath",
    );
    // …and the names a future handler would plausibly give it.
    expect([...EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS]).toContain(
      "taxFormStoragePath",
    );
    // …and the PayPal fields are still there — this is an extension, not a
    // replacement.
    expect([...EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS]).toContain(
      "paypalEmailEncrypted",
    );
  });

  it("no SECOND forbidden-field list was invented for tax forms", () => {
    const rival = filesMatching(
      /EDITOR_TAX_FORM_FORBIDDEN|TAX_FORM_FORBIDDEN_RESPONSE_FIELDS/,
    );
    expect(rival).toEqual([]);
  });

  it("the .semgrep credential-field-select rule covers the column too", () => {
    // ⚠️ THE SECOND HALF OF THE ONE-LIST DISCIPLINE. The exported list catches
    // a body that carries the key; the semgrep rule catches the `select` that
    // pulled it out of the database inside app/api/** in the first place.
    const yml = readFileSync(join(ROOT, ".semgrep/rippleugc.yml"), "utf8");
    const rule = yml.slice(yml.indexOf("id: credential-field-select"));
    const body = rule.slice(0, rule.indexOf("- id: ", 10));
    expect(body).toContain("{ formStoragePath: true, ... }");
    // Non-vacuity: the rule still covers what it covered before.
    expect(body).toContain("{ paypalEmailEncrypted: true, ... }");
    expect(body).toContain("{ accessToken: true, ... }");
  });
});

describe("⛔ the certificate is never deleted", () => {
  it("no runtime module deletes an EditorTaxForm row", () => {
    // Every `EditorWithdrawalRequest` points at the exact form that was on file
    // when it was raised (`taxFormId`, NOT NULL, ON DELETE RESTRICT). Deleting
    // one erases the evidence for a payment that already happened — which is
    // the single thing this whole lane exists to create.
    const offenders = filesMatching(
      /\.editorTaxForm\s*\.\s*(delete|deleteMany)\b/,
    );
    expect(offenders).toEqual([]);
  });

  it("nothing deletes the OBJECT either", () => {
    const offenders = RUNTIME_FILES.filter((f) => {
      const code = stripComments(readFileSync(f, "utf8"));
      return (
        code.includes(EDITOR_TAX_FORM_PREFIX) &&
        /deleteStorageObject|deleteStorageObjects/.test(code)
      );
    }).map(rel);
    expect(offenders).toEqual([]);
  });

  it("the delete-matcher BITES — other modules do delete storage objects", () => {
    const deleters = filesMatching(/deleteStorageObject\s*\(/);
    expect(deleters.length).toBeGreaterThan(0);
  });
});

/**
 * ⛔ NEW 2026-08-15 — this lane's header reasoning above LEANS on
 * `lib/storage.ts` / `lib/storage-url.ts` telling the truth about the
 * bucket's access posture (that is precisely what went stale before this
 * fix: those two docblocks claimed a public-read grant that had already been
 * removed). Rather than leave that premise as unchecked prose a second time,
 * assert it directly against the tree — a future edit that reintroduces the
 * stale "PLANNED, NOT DONE" public-grant claim, or drops the still-true
 * PublicAccessBlock caveat, fails HERE instead of silently rotting again.
 */
describe("⛔ the storage docblocks this lane relies on still tell the truth", () => {
  const storageTs = readFileSync(join(ROOT, "lib/storage.ts"), "utf8");
  const storageUrlTs = readFileSync(join(ROOT, "lib/storage-url.ts"), "utf8");

  it("neither file still claims the public-read grant is live or 'planned'", () => {
    for (const src of [storageTs, storageUrlTs]) {
      expect(src).not.toMatch(/grant is (?:still )?live/i);
      expect(src).not.toMatch(/lockdown is planned,\s*not done/i);
      expect(src).not.toMatch(/removing that grant[\s\S]{0,40}is planned/i);
    }
  });

  it("both still name the real remaining risk: PublicAccessBlock is off", () => {
    for (const src of [storageTs, storageUrlTs]) {
      expect(src).toMatch(/PublicAccessBlock/);
      expect(src).toMatch(/false/i);
    }
  });
});
