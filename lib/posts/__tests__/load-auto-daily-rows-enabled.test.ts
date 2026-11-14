import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { loadAutoDailyRowsEnabled } from "@/lib/posts/load-auto-daily-rows-enabled";

const dbThat = (findUnique: () => Promise<unknown>) =>
  ({ user: { findUnique: vi.fn(findUnique) } }) as never;

describe("loadAutoDailyRowsEnabled", () => {
  it.each([
    ["enabled", { autoDailyRowsEnabled: true }, true],
    ["disabled", { autoDailyRowsEnabled: false }, false],
    ["missing user", null, true],
    ["null column", { autoDailyRowsEnabled: null }, true],
  ])("reads %s", async (_label, user, expected) => {
    const findUnique = vi.fn(async () => user);
    expect(await loadAutoDailyRowsEnabled("u1", dbThat(findUnique))).toBe(expected);
    expect(findUnique.mock.calls).toEqual([
      [{ where: { id: "u1" }, select: { autoDailyRowsEnabled: true } }],
    ]);
  });

  it("P2022 returns the default ON with one warning", async () => {
    const err = Object.assign(new Error("column does not exist"), { code: "P2022" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await loadAutoDailyRowsEnabled("u1", dbThat(async () => { throw err; }))).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("other errors propagate without a fallback warning", async () => {
    const err = Object.assign(new Error("connection reset"), { code: "P1001" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(loadAutoDailyRowsEnabled("u1", dbThat(async () => { throw err; }))).rejects.toBe(err);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
