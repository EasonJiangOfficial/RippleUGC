/**
 * CreatorEditorRoster shipped styled and unused. The owner ask ("show
 * creators editor stats") is only real if a product path mounts it.
 *
 * Mount is /settings via CreatorSettingsSections (org-level roster, not
 * campaign-scoped, not a harness page). This scan fails if the import is
 * removed or if the only remaining importer is a review harness.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const SETTINGS = path.resolve(
  process.cwd(),
  "components/settings/CreatorSettingsSections.tsx",
);

describe("CreatorEditorRoster is mounted on creator settings", () => {
  it("CreatorSettingsSections imports and renders CreatorEditorRoster", () => {
    const source = readFileSync(SETTINGS, "utf8");
    expect(source).toMatch(
      /import\s+\{\s*CreatorEditorRoster\s*\}\s+from\s+"@\/components\/editor\/CreatorEditorRoster"/,
    );
    expect(source).toMatch(/<CreatorEditorRoster\s*\/>/);
    expect(source).not.toMatch(/review\/harness/);
  });
});
