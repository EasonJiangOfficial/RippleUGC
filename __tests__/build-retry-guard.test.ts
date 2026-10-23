/**
 * Vercel builds fail ~1 in 4 on a transient Turbopack next/font/google error
 * ("next/font/google queries have exactly one entry" / "Can't resolve
 * '@vercel/turbopack-next/internal/font/google/font'"): 5 failed builds on
 * 2026-10-19, 3 of them production, each fixed by a plain redeploy. The build
 * scripts retry `next build` once. A real build error still fails (twice).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { scripts: Record<string, string> };

describe("build scripts retry next build once", () => {
  it.each(["build", "vercel-build"])("`%s` retries on both the production and preview branches", (name) => {
    const script = pkg.scripts[name];
    const retry = /next build \|\| \(echo "[^"]+" && next build\)/g;
    expect(script.match(retry)?.length).toBe(2);
    // Migrations still run once, before the first build attempt.
    expect(script.match(/prisma migrate deploy/g)?.length).toBe(1);
    expect(script.indexOf("prisma migrate deploy")).toBeLessThan(script.indexOf("next build"));
  });
});
