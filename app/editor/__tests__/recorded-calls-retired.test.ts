/**
 * TOMBSTONE GUARD — /editor/recorded-calls is RETIRED.
 *
 * Owner, 2026-08-27, verbatim: *"editor resoruces keep, recorded calls get rid
 * of"*. `app/editor/recorded-calls/page.tsx` was an 11-line wrapper around the
 * shared Course builder (`app/community/course/page.tsx`, kind=RECORDED_CALLS)
 * and it was deleted outright — a kill-switch constant like
 * PORTFOLIO_BUILDER_ENABLED buys nothing for a file with no logic of its own.
 *
 * ⚠️ WHAT IS NOT RETIRED, and must not be swept up by this: the shared builder
 * itself, and the /va, /brand and /community recorded-calls surfaces that also
 * mount it. No recorded-call DATA and no table was touched.
 *
 * This test is the RE-EXPRESSION of the old assertion that the page served. It
 * inverts rather than disappears, so a future merge that resurrects the file
 * fails here instead of silently restoring a retired surface.
 */
import { existsSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

const editorDir = path.join(process.cwd(), "app", "editor");

describe("/editor/recorded-calls is retired (owner 2026-08-27)", () => {
  it("has no page on disk", () => {
    expect(existsSync(path.join(editorDir, "recorded-calls"))).toBe(false);
  });

  it("kept /editor/resources, which the owner explicitly kept in the same breath", () => {
    expect(existsSync(path.join(editorDir, "resources", "page.tsx"))).toBe(true);
  });
});
