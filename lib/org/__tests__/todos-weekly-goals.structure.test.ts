/**
 * The org-wide To-Dos + Weekly Goals setting — the pure predicate, plus the
 * STRUCTURAL guards that keep "disabled for everyone" from decaying back into a
 * UI-only hide.
 *
 * Context (owner, 2026-08-08 → 2026-08-09): the two features were first hidden
 * by a hardcoded constant (`HIDE_TODOS_AND_WEEKLY_GOALS` in
 * lib/community/hidden-tabs.ts). The owner then asked for them BACK ON by
 * default with a setting that turns them off "for everyone", and — critically —
 * *"dont flip until the entire feature is done"*. So the hardcoded switch and
 * the setting must never be alive at the same time. §2 below is the ratchet for
 * that; §3 and §4 are the ratchets for the server-side half.
 *
 * Every set below is DERIVED FROM THE TREE (walked, never hand-listed), so a
 * new leader route or a new surface joins the guard automatically instead of
 * quietly escaping it.
 *
 * Source is COMMENT-STRIPPED before every regex: the modules under test discuss
 * the very identifiers these guards look for (this file's own prose does too),
 * and prose satisfying a source guard is a mistake this repo has made before.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { stripComments } from "@/__tests__/design/strip-comments";
import {
  TODOS_AND_WEEKLY_GOALS_TAB_IDS,
  TODOS_AND_WEEKLY_GOALS_DISABLED_ERROR,
  isTodosOrWeeklyGoalsTab,
  isTodosAndWeeklyGoalsTabHidden,
} from "@/lib/org/todos-weekly-goals";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "dist", "coverage"]);

/** Every .ts/.tsx file under a repo-relative dir, recursively. */
function walk(rel: string): string[] {
  const abs = path.join(ROOT, rel);
  if (!existsSync(abs)) return [];
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue;
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) visit(full);
      else if (/\.tsx?$/.test(entry)) out.push(full);
    }
  };
  visit(abs);
  return out;
}

/** Comment-stripped source of an ABSOLUTE path. */
function code(abs: string): string {
  return stripComments(readFileSync(abs, "utf8"));
}

const rel = (abs: string) => path.relative(ROOT, abs);

// ─── 1. The pure predicate ──────────────────────────────────────────────────

describe("isTodosAndWeeklyGoalsTabHidden", () => {
  it("governs exactly the two tab ids, and no others", () => {
    expect([...TODOS_AND_WEEKLY_GOALS_TAB_IDS]).toEqual(["todos", "weekly-goals"]);
    for (const id of TODOS_AND_WEEKLY_GOALS_TAB_IDS) {
      expect(isTodosOrWeeklyGoalsTab(id)).toBe(true);
    }
    for (const id of ["members", "course", "roadmap", "opportunities", "notes"]) {
      expect(isTodosOrWeeklyGoalsTab(id)).toBe(false);
    }
  });

  it("hides both ids when disabled and nothing at all when enabled", () => {
    for (const id of TODOS_AND_WEEKLY_GOALS_TAB_IDS) {
      expect(isTodosAndWeeklyGoalsTabHidden(id, false)).toBe(true);
      expect(isTodosAndWeeklyGoalsTabHidden(id, true)).toBe(false);
    }
    // Scoped: a disabled org keeps every OTHER tab.
    for (const id of ["members", "course", "roadmap", "opportunities", "notes"]) {
      expect(isTodosAndWeeklyGoalsTabHidden(id, false)).toBe(false);
    }
  });

  it("is client-safe — the shared module imports nothing", () => {
    const src = code(path.join(ROOT, "lib/org/todos-weekly-goals.ts"));
    expect(src).not.toMatch(/\bimport\b/);
  });
});

// ─── 2. The hardcoded switch is GONE, and stays gone ────────────────────────

describe("the temporary hardcoded hide is fully replaced", () => {
  const SOURCE_DIRS = ["app", "components", "lib", "worker"];
  // Excluding THIS file only: the patterns below are its own `it.each` table,
  // and stripComments deliberately preserves string literals. Every other test
  // file stays in scope, so a suite that resurrects the constant still fails.
  const SELF = path.join(ROOT, "lib/org/__tests__/todos-weekly-goals.structure.test.ts");
  const ALL = SOURCE_DIRS.flatMap(walk).filter((f) => f !== SELF);

  it("the self-exclusion resolves to a real file (it cannot silently widen)", () => {
    expect(existsSync(SELF)).toBe(true);
    expect(SOURCE_DIRS.flatMap(walk)).toContain(SELF);
  });

  it("walked a real tree (the guard can actually fail)", () => {
    expect(ALL.length).toBeGreaterThan(500);
  });

  it("lib/community/hidden-tabs.ts no longer exists", () => {
    expect(existsSync(path.join(ROOT, "lib/community/hidden-tabs.ts"))).toBe(false);
  });

  it.each([
    ["HIDE_TODOS_AND_WEEKLY_GOALS", /\bHIDE_TODOS_AND_WEEKLY_GOALS\b/],
    ["isTemporarilyHiddenTab", /\bisTemporarilyHiddenTab\b/],
    ["community/hidden-tabs", /community\/hidden-tabs/],
  ])("no file still references %s in CODE", (_name, pattern) => {
    const offenders = ALL.filter((f) => pattern.test(code(f))).map(rel);
    expect(offenders).toEqual([]);
  });
});

// ─── 3. Every SURFACE reads the ONE predicate ───────────────────────────────

describe("every tab surface filters through the shared predicate", () => {
  // The four surfaces the old one-switch covered. Listed by PATH (they are
  // specific files, not a derivable set) but each is asserted to EXIST first,
  // so a rename turns this into a failure rather than a silent pass.
  const STUDENT_SURFACES = [
    "components/community/CommunityMemberTabs.tsx",
    "components/layout/CreatorProgramNav.tsx",
  ];
  const LEADER_SURFACES = ["components/community/CreatorMemberOpsCard.tsx"];

  it.each(STUDENT_SURFACES)("%s calls visibleStudentNavTabs", (file) => {
    const abs = path.join(ROOT, file);
    expect(existsSync(abs), `${file} must exist`).toBe(true);
    const src = code(abs);
    expect(src).toMatch(/visibleStudentNavTabs\s*\(/);
  });

  it.each(LEADER_SURFACES)("%s calls isTodosAndWeeklyGoalsTabHidden", (file) => {
    const abs = path.join(ROOT, file);
    expect(existsSync(abs), `${file} must exist`).toBe(true);
    const src = code(abs);
    expect(src).toMatch(/isTodosAndWeeklyGoalsTabHidden\s*\(/);
  });

  it("no surface re-lists the tab ids instead of asking the predicate", () => {
    // A surface that hardcoded `id === "todos" || id === "weekly-goals"` would
    // drift the moment the shared list changes. The literal ids may appear in
    // the tab TABLES themselves, so this only bans the comparison form.
    for (const file of [...STUDENT_SURFACES, ...LEADER_SURFACES]) {
      const src = code(path.join(ROOT, file));
      expect(src, file).not.toMatch(/===\s*["']weekly-goals["']\s*\|\|/);
    }
  });
});

// ─── 4. Every LEADER route is gated SERVER-SIDE ─────────────────────────────

describe("every leader to-do / weekly-goal route is gated server-side", () => {
  /**
   * DERIVED: every `route.ts` under a leader `creators/[id]/{todos,weekly-goals}`
   * path on EITHER lens. A new one cannot escape by being new.
   */
  const LEADER_ROUTES = walk("app/api")
    .filter((f) => f.endsWith("route.ts"))
    .filter((f) => {
      const r = rel(f).replace(/\\/g, "/");
      return (
        /^app\/api\/(brand|community)\/creators\//.test(r) &&
        /\/(todos|weekly-goals)\//.test(r)
      );
    });

  it("found leader routes on BOTH lenses (the guard can actually fail)", () => {
    const paths = LEADER_ROUTES.map(rel);
    expect(paths.length).toBeGreaterThanOrEqual(8);
    expect(paths.some((p) => p.includes("api/brand/"))).toBe(true);
    expect(paths.some((p) => p.includes("api/community/"))).toBe(true);
    expect(paths.some((p) => p.includes("weekly-goals"))).toBe(true);
    expect(paths.some((p) => p.includes("todos"))).toBe(true);
  });

  it.each(LEADER_ROUTES.map((f) => [rel(f), f] as const))(
    "%s reaches the flag guard",
    (_name, abs) => {
      const src = code(abs);
      // Either the route CALLS the guard itself (weekly goals), or it delegates
      // to the shared member-ops handlers, which call it for every to-do path.
      const direct = /requireTodosAndWeeklyGoalsEnabled\s*\(/.test(src);
      const delegated = /lib\/org\/member-ops-http/.test(src);
      expect(direct || delegated).toBe(true);
    },
  );

  it("the shared member-ops to-do handlers all call the guard", () => {
    const src = code(path.join(ROOT, "lib/org/member-ops-http.ts"));
    // One gate helper, invoked by each of the four to-do handlers.
    const calls = src.match(/denyIfTodosAndWeeklyGoalsDisabled\s*\(/g) ?? [];
    // 1 definition + 4 call sites.
    expect(calls.length).toBeGreaterThanOrEqual(5);
    expect(src).toMatch(/requireTodosAndWeeklyGoalsEnabled\s*\(/);
  });

  it("the refusal is a 404 carrying the shared error token", () => {
    const src = code(path.join(ROOT, "lib/org/todos-weekly-goals-guard.ts"));
    expect(src).toMatch(/status:\s*404/);
    expect(src).toMatch(/TODOS_AND_WEEKLY_GOALS_DISABLED_ERROR/);
    expect(TODOS_AND_WEEKLY_GOALS_DISABLED_ERROR).toBe(
      "todos_and_weekly_goals_disabled",
    );
  });
});

// ─── 5. The MEMBER payload + write paths are gated at the QUERY ─────────────

describe("member-facing to-dos / weekly goals are withheld at the server", () => {
  it("the cross-org to-do summary filters memberships by the org flag", () => {
    const src = code(path.join(ROOT, "lib/community/creator-todos.ts"));
    expect(src).toMatch(/todosAndWeeklyGoalsEnabled/);
    // The summary must aggregate over the FILTERED memberships, not the raw ones.
    expect(src).toMatch(/enabledMemberships/);
  });

  it("the cross-org weekly-goal summary filters memberships by the org flag", () => {
    const src = code(path.join(ROOT, "lib/community/weekly-goals.ts"));
    expect(src).toMatch(/todosAndWeeklyGoalsEnabled/);
    expect(src).toMatch(/enabledMemberships/);
  });

  it("the two member WRITE paths carry the flag in their own where-clause", () => {
    expect(
      code(path.join(ROOT, "lib/community/creator-todos.ts")),
    ).toMatch(/setCreatorTodoCompletion[\s\S]*todosAndWeeklyGoalsEnabled/);
    expect(
      code(path.join(ROOT, "lib/community/weekly-goals.ts")),
    ).toMatch(/setWeeklyGoalCompletion[\s\S]*inEffectGoalWhere\s*\(/);
  });

  it("a creator's OWN personal goals are never gated by an org flag", () => {
    const src = code(path.join(ROOT, "lib/community/weekly-goals.ts"));
    // The in-effect fragment must admit brandId: null unconditionally.
    expect(src).toMatch(/OR:\s*\[\s*\{\s*brandId:\s*null\s*\}/);
    // And the purely-personal reader must not have grown an org filter.
    const personal = /getPersonalWeeklyGoalsForCreator[\s\S]*?\n\}/.exec(src);
    expect(personal).toBeTruthy();
    expect(personal![0]).not.toMatch(/todosAndWeeklyGoalsEnabled/);
  });

  it("self-todos stay completely ungated (they belong to the creator, not an org)", () => {
    const src = code(path.join(ROOT, "lib/community/self-todos.ts"));
    expect(src).not.toMatch(/todosAndWeeklyGoalsEnabled/);
  });
});

// ─── 6. Sending stops too ───────────────────────────────────────────────────

describe("the reminder sweeps skip a disabled org", () => {
  it.each([
    "worker/creator-todo-reminders.ts",
    "worker/weekly-goal-reminders.ts",
  ])("%s filters on the org flag", (file) => {
    const abs = path.join(ROOT, file);
    expect(existsSync(abs), `${file} must exist`).toBe(true);
    expect(code(abs)).toMatch(/todosAndWeeklyGoalsEnabled/);
  });
});

// ─── 7. The setting is reachable and DEFAULTS ON ────────────────────────────

describe("the setting is offered on both lenses and defaults ON", () => {
  it("schema.prisma declares the column Boolean @default(true)", () => {
    const schema = readFileSync(path.join(ROOT, "prisma/schema.prisma"), "utf8");
    // Drop Prisma's `///` doc comments — the rationale prose names the field.
    const fields = schema
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    expect(fields).toMatch(
      /todosAndWeeklyGoalsEnabled\s+Boolean\s+@default\(true\)/,
    );
  });

  it("a migration for the column is written", () => {
    const dir = path.join(ROOT, "prisma/migrations");
    const hit = readdirSync(dir).find((d) =>
      existsSync(path.join(dir, d, "migration.sql")) &&
      /todosAndWeeklyGoalsEnabled/.test(
        readFileSync(path.join(dir, d, "migration.sql"), "utf8"),
      ),
    );
    expect(hit, "a migration must add the column").toBeTruthy();
    const sql = readFileSync(path.join(dir, hit!, "migration.sql"), "utf8");
    expect(sql).toMatch(/DEFAULT\s+true/i);
  });

  it.each([
    "app/api/brand/settings/route.ts",
    "app/api/community/settings/route.ts",
  ])("%s both reads and accepts the field", (file) => {
    const src = code(path.join(ROOT, file));
    // Present in the SELECT (so the card can read it back) and in the PATCH
    // schema (so it can be saved). Two occurrences minimum.
    const hits = src.match(/todosAndWeeklyGoalsEnabled/g) ?? [];
    expect(hits.length, file).toBeGreaterThanOrEqual(2);
    expect(src).toMatch(/todosAndWeeklyGoalsEnabled:\s*z\.boolean\(\)/);
  });

  it("the community route keeps the field OWNER-only", () => {
    const src = code(path.join(ROOT, "app/api/community/settings/route.ts"));
    expect(src).toMatch(
      /parsed\.data\.todosAndWeeklyGoalsEnabled\s*!==\s*undefined/,
    );
  });

  it("Creators navbar renders the To-Dos and Weekly Goals toggles and defaults them ON", () => {
    const src = code(
      path.join(ROOT, "components/settings/SidebarItemsSettingsCard.tsx"),
    );
    expect(src).toMatch(/creator-sidebar-todos-toggle/);
    expect(src).toMatch(/creator-sidebar-weekly-goals-toggle/);
    expect(src).toMatch(/setTodosAndWeeklyGoalsEnabled\s*\]\s*=\s*\n?\s*useState\(true\)/);
  });
});
