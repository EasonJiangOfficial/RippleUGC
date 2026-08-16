/**
 * BatchDriveModal had no callers on main, and wave-2 already deleted
 * POST /api/videos/from-drive-batch on the epic. This leftover must stay
 * gone so prod does not keep a dead/broken path.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { CREATOR_SELF_SCOPED_API_ROUTES } from "@/lib/creator/api-prefixes";
import { IMPERSONATION_ROUTE_CLASSES } from "@/lib/community/impersonation-route-classes";

const ROOT = process.cwd();
const GONE_ROUTE = "app/api/videos/from-drive-batch/route.ts";
const GONE_MODAL = "components/posts/BatchDriveModal.tsx";
const FETCH_TARGET = "/api/videos/from-drive-batch";

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git" || name === ".claude") continue;
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) {
      out.push(...walkTsFiles(abs));
    } else if (/\.(ts|tsx)$/.test(name)) {
      out.push(abs);
    }
  }
  return out;
}

describe("leftover Drive batch path is gone", () => {
  it("does not ship unused BatchDriveModal", () => {
    expect(existsSync(join(ROOT, GONE_MODAL))).toBe(false);
  });

  it("does not ship POST /api/videos/from-drive-batch", () => {
    expect(existsSync(join(ROOT, GONE_ROUTE))).toBe(false);
    expect(existsSync(join(ROOT, "app/api/videos/from-drive-batch"))).toBe(false);
  });

  it("no remaining app/component caller fetches the deleted route", () => {
    const hits: string[] = [];
    for (const dir of ["app", "components"]) {
      for (const file of walkTsFiles(join(ROOT, dir))) {
        if (readFileSync(file, "utf8").includes(FETCH_TARGET)) {
          hits.push(relative(ROOT, file));
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("inventory maps do not keep the deleted route", () => {
    expect(CREATOR_SELF_SCOPED_API_ROUTES).not.toContain(FETCH_TARGET);
    expect(
      Object.prototype.hasOwnProperty.call(
        IMPERSONATION_ROUTE_CLASSES,
        GONE_ROUTE,
      ),
    ).toBe(false);
  });
});
