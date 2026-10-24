/**
 * The worker can go live before `User.requireApprovalByDefault` is migrated
 * (Railway builds run `prisma generate` only). That window must not fail Drive
 * imports: a missing column (P2022) reads as the default; nothing else is
 * swallowed.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { loadNewPostRequireApproval } from "@/lib/posts/load-new-post-approval-default";

const dbThat = (findUnique: () => Promise<unknown>) =>
  ({ user: { findUnique: vi.fn(findUnique) } }) as never;

describe("loadNewPostRequireApproval", () => {
  it("reads the creator's switch", async () => {
    expect(
      await loadNewPostRequireApproval("u1", dbThat(async () => ({ requireApprovalByDefault: true }))),
    ).toBe(true);
  });

  it("a column not migrated yet (P2022) reads as the default OFF", async () => {
    const err = Object.assign(new Error("column does not exist"), { code: "P2022" });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      await loadNewPostRequireApproval("u1", dbThat(async () => { throw err; })),
    ).toBe(false);
  });

  it("any other error still propagates", async () => {
    const err = Object.assign(new Error("connection reset"), { code: "P1001" });
    await expect(
      loadNewPostRequireApproval("u1", dbThat(async () => { throw err; })),
    ).rejects.toBe(err);
  });
});

describe("the worker reads it through the tolerant loader", () => {
  it("never selects the column directly in a worker query", () => {
    const src = readFileSync(join(process.cwd(), "worker/index.ts"), "utf8");
    expect(src).not.toMatch(/requireApprovalByDefault:\s*true/);
    expect(src).toMatch(/loadNewPostRequireApproval\(folder\.userId\)/);
  });
});
