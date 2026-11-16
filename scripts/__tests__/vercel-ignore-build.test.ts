/**
 * scripts/vercel-ignore-build.mjs — Vercel's Ignored Build Step (exit 0 skips,
 * exit 1 builds). Tests the decision with a stubbed diff.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decide } from "../vercel-ignore-build.mjs";

const PREVIEW = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/x", VERCEL_GIT_PREVIOUS_SHA: "base", VERCEL_GIT_COMMIT_SHA: "head" };
const skips = (files: string[], env: Record<string, string> = {}) =>
  decide({ ...PREVIEW, ...env }, () => files).skip;

describe("vercel-ignore-build", () => {
  it.each([
    [["docs/a.md"]],
    [["CLAUDE.md", "HANDOFF.md"]],
    [["__tests__/a.test.ts"]],
    [["components/posts/__tests__/x.test.tsx", "lib/foo.test.ts"]],
    [["e2e/auth.setup.ts", "integration/db.ts"]],
    [["scripts/qa/guard/qa-preflight.cjs"]],
    [[".claude/test-gate.json"]],
    [["worker/__tests__/tick.test.ts"]],
  ])("skips a preview that only changes %j", (files) => {
    expect(skips(files)).toBe(true);
  });

  it.each([
    [["app/page.tsx"]],
    [["docs/a.md", "lib/foo.ts"]],
    [["package.json"]],
    [["vercel.json"]],
    // Imported by app/api/brand/messaging/discord/send-digest-now.
    [["worker/daily-discord-digest.ts"]],
    // Imported by next.config.ts.
    [["scripts/qa/guard/qa-worktree.ts"]],
    [["prisma/schema.prisma"]],
    [["docs-site/page.tsx"]],
    [["scripts/vercel-ignore-build.mjs"]],
  ])("builds a preview that changes %j", (files) => {
    expect(skips(files)).toBe(false);
  });

  it("always builds production, even for docs only", () => {
    expect(skips(["docs/a.md"], { VERCEL_ENV: "production" })).toBe(false);
    expect(skips(["docs/a.md"], { VERCEL_GIT_COMMIT_REF: "main" })).toBe(false);
  });

  it("builds a branch's first deployment (no previous SHA)", () => {
    expect(skips(["docs/a.md"], { VERCEL_GIT_PREVIOUS_SHA: "" })).toBe(false);
  });

  it("builds when the previous SHA cannot be diffed (shallow clone)", () => {
    expect(decide(PREVIEW, () => null).skip).toBe(false);
  });

  it("builds a redeploy with no file changes", () => {
    expect(skips([])).toBe(false);
  });

  it("diffs the previous successful deployment against this commit", () => {
    const seen: string[][] = [];
    decide(PREVIEW, (base: string, head: string) => (seen.push([base, head]), ["docs/a.md"]));
    expect(seen).toEqual([["base", "head"]]);
  });

  it("vercel.json wires it as the ignoreCommand", () => {
    const cfg = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));
    expect(cfg.ignoreCommand).toBe("node scripts/vercel-ignore-build.mjs");
  });
});
