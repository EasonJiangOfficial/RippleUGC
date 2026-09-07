/**
 * ⛔ THE 500 THIS TEST EXISTS TO STOP.
 *
 * On 2026-08-28 the editor earnings card began localising the three withdrawal
 * status words, and imported them from `lib/editor/withdrawal.ts`. That module
 * imports `@/lib/prisma` → `ioredis` → node's `dns`, so ONE string constant
 * dragged the whole server graph into a client bundle and the dev server
 * answered `500 Module not found: Can't resolve 'dns'` on every page. Nothing
 * caught it: `tsc --noEmit` is perfectly happy, and no unit test bundles.
 *
 * The fix was to split the vocabulary into modules with NO imports at all.
 * This test is what keeps them that way — the file is read as SOURCE, because
 * importing it would prove nothing about what a bundler would pull in.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Modules a CLIENT component reads a fixed vocabulary out of. Every one is a
 * pure table of words and enum values; none may reach a database, a queue or
 * an environment variable.
 */
const CLIENT_SAFE = [
  "lib/editor/withdrawal-status.ts",
  "lib/editor/tax-form-catalog.ts",
  "lib/editor/queue.ts",
  "lib/editor/edit-distribution.ts",
];

describe.each(CLIENT_SAFE)("%s is safe to import from the browser", (rel) => {
  const source = readFileSync(join(process.cwd(), rel), "utf8");

  it("has no runtime import at all", () => {
    // `import type` is erased before a bundler ever sees it, so it is allowed;
    // anything else is a real edge in the module graph.
    const runtimeImports = source
      .split("\n")
      .filter((line) => /^\s*import\s/.test(line) && !/^\s*import\s+type\s/.test(line));
    expect(runtimeImports).toEqual([]);
  });

  it("names no server-only module", () => {
    // Comments are stripped first: `withdrawal-status.ts` NAMES `@/lib/prisma`
    // and `ioredis` in the docblock explaining why it must not import them,
    // and a guard that fails on its own explanation is a guard people delete.
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    for (const forbidden of ["@/lib/prisma", "@prisma/client", "ioredis", "node:"]) {
      expect([rel, forbidden, code.includes(forbidden)]).toEqual([
        rel,
        forbidden,
        false,
      ]);
    }
  });
});

describe("the vocabulary has exactly one definition", () => {
  it("withdrawal.ts still re-exports the labels it used to own", async () => {
    const [split, main] = await Promise.all([
      import("../withdrawal-status"),
      import("../withdrawal"),
    ]);
    // Same object, not a copy: a second literal is how the editor's card and
    // the admin queue come to call one row two different things.
    expect(main.EDITOR_WITHDRAWAL_STATUS_LABELS).toBe(
      split.EDITOR_WITHDRAWAL_STATUS_LABELS,
    );
    expect(main.editorWithdrawalStatusLabel("REQUESTED")).toBe("Pending");
    // An unknown status still shows what the database holds.
    expect(main.editorWithdrawalStatusLabel("WAT")).toBe("WAT");
  });
});
