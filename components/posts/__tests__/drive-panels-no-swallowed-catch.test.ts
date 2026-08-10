/**
 * SOURCE GUARD — the swallowed catch must not come back.
 *
 * The 2026-08 production bug was ONE line:
 *
 *     } catch { toast.error("Failed to update status."); }
 *
 * on the Drive auto-post pause/resume toggle. A bindingless catch discards the
 * error; a bare string literal discards the server's own explanation and the
 * HTTP status. The result was that ten distinct refusal paths, plus a network
 * drop, all reached the user as the same six words — un-diagnosable from a
 * screenshot, un-diagnosable from the console, un-diagnosable from the logs.
 *
 * THE SET IS DERIVED FROM THE TREE, not hand-listed: every `Drive*.tsx` client
 * component under components/posts/. A new Drive panel is covered the moment it
 * is added.
 *
 * COMMENTS ARE STRIPPED FIRST, and that is not theoretical here: the fix's own
 * docblocks quote the offending line verbatim to explain what they replaced. A
 * guard that greps raw source would be tripped by the prose describing the fix.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "@/__tests__/design/strip-comments";

const DRIVE_DIR = join(process.cwd(), "components", "posts");

/** Every Drive client component in the tree — derived, never enumerated. */
const DRIVE_FILES = readdirSync(DRIVE_DIR)
  .filter((f) => f.startsWith("Drive") && f.endsWith(".tsx"))
  .sort();

/**
 * Slice out every `catch (...) { ... }` block, brace-matched and quote-aware
 * (a `}` inside a string or template literal must not close the block).
 */
function catchBlocks(src: string): string[] {
  const blocks: string[] = [];
  const opener = /catch\s*(?:\([^)]*\))?\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(src)) !== null) {
    const start = match.index + match[0].length - 1;
    let depth = 0;
    let quote: string | null = null;
    let i = start;
    for (; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        if (c === "\\") i += 1;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") {
        quote = c;
        continue;
      }
      if (c === "{") depth += 1;
      else if (c === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    blocks.push(src.slice(start, i + 1));
  }
  return blocks;
}

/** `toast.error("literal")` — a message that cannot vary with the failure. */
const LITERAL_ONLY_ERROR_TOAST = /toast\.error\(\s*(["'])(?:(?!\1)[^\\]|\\.)*\1\s*,?\s*\)/;

describe("the guard itself can fail", () => {
  it("flags the exact line that caused the bug", () => {
    const [block] = catchBlocks(
      'try { x(); } catch { toast.error("Failed to update status."); }',
    );
    expect(block).toBeDefined();
    expect(LITERAL_ONLY_ERROR_TOAST.test(block)).toBe(true);
  });

  it("does NOT flag a catch that reports the caught failure", () => {
    const [block] = catchBlocks(
      "try { x(); } catch (err) { reportDriveFailure(toast.error, s, a, networkApiFailure(err)); }",
    );
    expect(LITERAL_ONLY_ERROR_TOAST.test(block)).toBe(false);
  });

  it("a `}` inside a template literal does not end the block early", () => {
    const [block] = catchBlocks(
      "try { x(); } catch (err) { log(`a ${b} c`); toast.error(\"nope\"); }",
    );
    expect(block).toContain("toast.error");
    expect(LITERAL_ONLY_ERROR_TOAST.test(block)).toBe(true);
  });

  it("actually has Drive components to scan, and they actually contain catches", () => {
    expect(DRIVE_FILES.length).toBeGreaterThan(0);
    const total = DRIVE_FILES.flatMap((f) =>
      catchBlocks(stripComments(readFileSync(join(DRIVE_DIR, f), "utf8"))),
    );
    expect(total.length).toBeGreaterThan(0);
  });
});

describe.each(DRIVE_FILES)("%s — no catch reports a failure it cannot explain", (file) => {
  const src = stripComments(readFileSync(join(DRIVE_DIR, file), "utf8"));

  it("no catch block raises an error toast built from a bare string literal", () => {
    const offenders = catchBlocks(src).filter((b) =>
      LITERAL_ONLY_ERROR_TOAST.test(b),
    );
    expect(offenders).toEqual([]);
  });

  it("the dead symptom string is gone from real code (comments may still cite it)", () => {
    expect(src).not.toContain("Failed to update status.");
  });
});
