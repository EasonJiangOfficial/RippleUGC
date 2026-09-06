/**
 * workers-crons C2 — worker/index.ts publish processor: every PostStatus
 * enum value must be handled by an early return (terminal skip / hold) or be in
 * the precondition set; a value outside both THROWS and burns 3 attempts + 3
 * PUBLISH_FAILED alerts per post. Green today; this pins the trap for the next
 * enum addition.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

describe("C2 status coverage of the guard ladder", () => {
  it("enum PostStatus ⊆ handled ∪ precondition set", () => {
    const schema = readFileSync(path.resolve(process.cwd(), "prisma/schema.prisma"), "utf8");
    const m = /enum PostStatus \{([^}]*)\}/.exec(schema);
    expect(m).toBeTruthy();
    const enumValues = m![1].split("\n").map((l) => l.trim().split(/\s+/)[0]).filter((v) => v && !v.startsWith("//"));
    const src = readFileSync(path.resolve(process.cwd(), "worker/index.ts"), "utf8");
    const pre = /precondition\(([^;]*?)`Post \$\{scheduledPostId\} has unexpected status/.exec(src);
    expect(pre).toBeTruthy();
    const allowed = [...pre![1].matchAll(/post\.status === '([A-Z_]+)'/g)].map((x) => x[1]);
    const early = [...src.slice(src.indexOf("Idempotent early-return"), src.indexOf("precondition(post.status")).matchAll(/post\.status === '([A-Z_]+)'/g)].map((x) => x[1]);
    const handled = new Set([...allowed, ...early]);
    const unhandled = enumValues.filter((v) => !handled.has(v));
    expect({ enumValues, unhandled }).toEqual({ enumValues, unhandled: [] });
  });
});
