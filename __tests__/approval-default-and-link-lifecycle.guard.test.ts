/**
 * Guard: "Require approval before publishing" is OFF by default for NEW posts
 * (owner 2026-10-22: "make require approval off by defualt instead of on",
 * superseding the 2026-08-20 opt-out ruling quoted below), and an EXISTING row
 * is never retro-armed.
 *
 * ═══ THE TRAP THIS GUARDS ═══════════════════════════════════════════════════
 * Owner 2026-08-20 (superseded 2026-10-22): "this should be enabled by default, it should be a thing
 * the user would need to opt out for".
 *
 * The obvious way to satisfy that sentence is `@default(true)` on
 * `ScheduledPost.creatorRequireApproval`. That would be a production incident.
 * The column is nullable with NO database default ON PURPOSE (see "the
 * `creatorRequireApproval` trap" in prisma/schema.prisma): a column default
 * backfills every existing row, retro-claiming a decision no creator ever made,
 * and silently holds thousands of already-scheduled posts at PENDING_APPROVAL
 * where only a second actor can free them. Posting is the sore point of the
 * live migration this landed during.
 *
 * So the default is a CREATION-TIME UI default and nothing else. Both composer
 * surfaces open the toggle at `NEW_POST_REQUIRE_APPROVAL` (now OFF) for a
 * brand-new post; neither writes anything to
 * a row that already exists. A NULL row keeps behaving exactly as it does
 * today, which is: no hold.
 *
 * These are source-text assertions because the property being protected is a
 * property of the source, not of a render: "there is no schema default" cannot
 * be observed by mounting a component, and a behavioural test of the composer
 * default would pass just as happily with a schema default added underneath it.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("the database must NOT default the column", () => {
  const schema = read("prisma/schema.prisma");

  it("`creatorRequireApproval` is nullable with no @default", () => {
    const line = schema
      .split("\n")
      .find((l) => l.trim().startsWith("creatorRequireApproval"));
    expect(line, "column vanished from prisma/schema.prisma").toBeDefined();
    expect(line).toMatch(/Boolean\?/);
    // The whole point. A default here backfills every existing production row.
    expect(line).not.toMatch(/@default/);
  });

  it("still documents WHY, so the next person does not add one", () => {
    expect(schema).toMatch(/creatorRequireApproval` trap/);
  });
});

describe("a NEW post opens with approval NOT required", () => {
  // Opt-in, not opt-out (owner 2026-10-22) — on both composer surfaces, and
  // through the one shared constant, because a default that differs between
  // screens is not a default.
  it("the shared constant is OFF", () => {
    expect(read("lib/posts/new-post-defaults.ts")).toMatch(
      /export const NEW_POST_REQUIRE_APPROVAL = false;/,
    );
  });
  const surfaces = [
    "components/posts/PlannerSlideout.tsx",
    "components/posts/composer/NewVideoComposer.tsx",
  ];

  for (const path of surfaces) {
    it(`${path} initialises the toggle from the shared OFF default`, () => {
      const src = read(path);
      expect(src).toMatch(
        /const \[requireApproval, setRequireApproval\] = useState\(NEW_POST_REQUIRE_APPROVAL\)/,
      );
      // No restated literal anywhere — a reset to `true` re-arms the old default.
      expect(src).not.toMatch(/setRequireApproval\(true\)/);
    });
  }
});

describe("an EXISTING row is read verbatim, never defaulted", () => {
  it("PlannerSlideout renders a stored row's own value, not the new-post default", () => {
    const src = read("components/posts/PlannerSlideout.tsx");
    // `persistedRequireApproval` is the single source of truth once a row is
    // loaded: a stored NULL reads as "no hold" and the toggle shows OFF. That
    // is not a bug and it is not the default failing to apply. It is the trap
    // being respected on screen.
    expect(src).toMatch(
      /const persistedRequireApproval[\s\S]{0,160}existingPost\s*\n?\s*\?\s*existingPost\.creatorRequireApproval === true/,
    );
    // The raw compose-time state must never be read directly for a saved post.
    expect(src).toMatch(
      /const effectiveRequireApproval = persistedRequireApproval \?\? requireApproval/,
    );
  });
});
