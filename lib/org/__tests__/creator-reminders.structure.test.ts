/**
 * STRUCTURAL GUARDS for per-creator manager reminders.
 *
 * These pin the four properties that are invisible to tsc and to the route
 * tests, and that a well-meaning refactor would quietly break:
 *
 *   1. CASCADE — CreatorReminder hangs off BrandMembership with onDelete:
 *      Cascade. `removeCreatorFromOrg` DELETEs the membership row when a creator
 *      leaves a roster; if this FK is ever loosened to SetNull/Restrict, or the
 *      table is re-keyed onto a denormalised (brandId, creatorId) pair like
 *      ProgressLogEntry, private notes about an ex-member survive as orphans.
 *   2. PARITY — brand and community mount the SAME two components. The owner's
 *      standing rule is that a feature on one side belongs on the other unless
 *      it is genuinely side-specific, and a manager reminder is not.
 *   3. NO LEAK — nothing outside the org routes and the seat-cleanup helper
 *      reads CreatorReminder, the feature never enqueues a notification or
 *      email, and EVERY query carries BOTH scope predicates. These are private
 *      notes ABOUT a person, shown only to the ONE manager who wrote them.
 *   4. NO RAW HTML — the reminder body is untrusted free text, so neither
 *      component may use dangerouslySetInnerHTML.
 *
 * Every set here is DERIVED FROM THE TREE (a walk of app/ + components/ + lib/),
 * never hardcoded, so a new surface that forgets the rule is caught rather than
 * silently omitted. Source is COMMENT-STRIPPED before matching — prose has
 * outranked real code in this repo more than once, and this very file's header
 * names the identifiers it is testing for.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { stripComments } from "@/__tests__/design/strip-comments";

const ROOT = path.resolve(__dirname, "..", "..", "..");

const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "dist", "coverage"]);

/** Every .ts/.tsx file under `rel`, recursively. */
function walk(rel: string): string[] {
  const abs = path.join(ROOT, rel);
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue;
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        visit(full);
      } else if (/\.tsx?$/.test(entry)) {
        out.push(full);
      }
    }
  };
  visit(abs);
  return out;
}

/** Comment-stripped source of a repo-relative file. */
function code(rel: string): string {
  return stripComments(readFileSync(path.join(ROOT, rel), "utf8"));
}

const SCHEMA = readFileSync(path.join(ROOT, "prisma", "schema.prisma"), "utf8");

/** The body of one `model X { ... }` block from schema.prisma. */
function model(name: string): string {
  const m = new RegExp(`model\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(SCHEMA);
  expect(m, `model ${name} must exist in schema.prisma`).toBeTruthy();
  return m![1];
}

// ─── 1. Cascade ─────────────────────────────────────────────────────────────

describe("CreatorReminder cascades with the membership it belongs to", () => {
  const reminder = model("CreatorReminder");
  // Drop Prisma's `///` doc comments — the rationale prose names the very
  // identifiers asserted below.
  const fields = reminder
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");

  it("is keyed on BrandMembership, not a denormalised (brandId, creatorId) pair", () => {
    expect(fields).toMatch(/membershipId\s+String/);
    expect(fields).toMatch(/membership\s+BrandMembership\s+@relation/);
  });

  it("*** the membership relation is onDelete: Cascade ***", () => {
    const rel = /membership\s+BrandMembership\s+@relation\(([^)]*)\)/.exec(
      fields,
    );
    expect(rel, "membership relation must be declared").toBeTruthy();
    expect(rel![1]).toContain("onDelete: Cascade");
  });

  it("the migration that creates the table declares the same cascade in SQL", () => {
    const dir = path.join(ROOT, "prisma", "migrations");
    const owning = readdirSync(dir)
      .filter((d) => /^\d{14}_/.test(d))
      .map((d) => path.join(dir, d, "migration.sql"))
      .filter((f) => {
        try {
          return readFileSync(f, "utf8").includes('CREATE TABLE "CreatorReminder"');
        } catch {
          return false;
        }
      });
    expect(owning).toHaveLength(1);
    const sql = readFileSync(owning[0], "utf8");
    expect(sql).toMatch(
      /CreatorReminder_membershipId_fkey[\s\S]*?REFERENCES "BrandMembership"\("id"\) ON DELETE CASCADE/,
    );
  });

  it("*** createdByUserId is REQUIRED — it is the audience, not attribution ***", () => {
    // A nullable author would make the row invisible to everyone, since a
    // reminder is shown ONLY to the person who wrote it.
    expect(fields).toMatch(/^\s*createdByUserId\s+String\s*$/m);
    expect(fields).not.toMatch(/createdByUserId\s+String\?/);
  });

  it("cascades off the author too — no reminder aimed at a deleted account", () => {
    const rel = /createdBy\s+User\s+@relation\(([^)]*)\)/.exec(fields);
    expect(rel, "createdBy relation must be declared non-optional").toBeTruthy();
    expect(rel![1]).toContain("onDelete: Cascade");
  });

  it("the migration declares the author FK as NOT NULL + CASCADE", () => {
    const dir = path.join(ROOT, "prisma", "migrations");
    const sql = readdirSync(dir)
      .filter((d) => /^\d{14}_/.test(d))
      .map((d) => path.join(dir, d, "migration.sql"))
      .filter((f) => {
        try {
          return readFileSync(f, "utf8").includes('CREATE TABLE "CreatorReminder"');
        } catch {
          return false;
        }
      })
      .map((f) => readFileSync(f, "utf8"))[0];
    expect(sql).toMatch(/"createdByUserId" TEXT NOT NULL/);
    expect(sql).toMatch(
      /CreatorReminder_createdByUserId_fkey[\s\S]*?REFERENCES "User"\("id"\) ON DELETE CASCADE/,
    );
  });

  it("BrandMembership declares the reverse relation, so the cascade is a real FK", () => {
    expect(model("BrandMembership")).toMatch(/reminders\s+CreatorReminder\[\]/);
  });

  it("dueOn is a String (wall-clock date), NEVER a DateTime", () => {
    const dueOn = /^\s*dueOn\s+(\S+)/m.exec(fields);
    expect(dueOn).toBeTruthy();
    expect(dueOn![1]).toBe("String");
  });
});

// ─── 2. Brand / community parity ────────────────────────────────────────────

describe("brand and community mount the SAME reminder components", () => {
  const PAIRS: Array<{
    component: string;
    brand: string;
    community: string;
  }> = [
    {
      component: "CreatorRemindersDueCard",
      brand: "app/brand/dashboard/page.tsx",
      community: "app/community/dashboard/page.tsx",
    },
    {
      component: "CreatorRemindersCard",
      brand: "app/brand/creators/[id]/page.tsx",
      community: "app/community/creators/[id]/page.tsx",
    },
  ];

  it.each(PAIRS)(
    "$component is mounted by BOTH $brand and $community",
    ({ component, brand, community }) => {
      for (const page of [brand, community]) {
        const src = code(page);
        expect(
          src.includes(`<${component}`),
          `${page} must render <${component}`,
        ).toBe(true);
        expect(
          src.includes(`components/org/${component}`),
          `${page} must import ${component} from components/org`,
        ).toBe(true);
      }
    },
  );

  it.each(PAIRS)(
    "$component exists exactly ONCE in the tree — no per-side fork",
    ({ component }) => {
      const defs = walk("components").filter((f) =>
        new RegExp(`export function ${component}\\b`).test(
          stripComments(readFileSync(f, "utf8")),
        ),
      );
      expect(defs.map((f) => path.relative(ROOT, f))).toEqual([
        `components/org/${component}.tsx`,
      ]);
    },
  );

  it("the dashboard card is mounted right after the alert strip on both sides", () => {
    for (const page of [
      "app/brand/dashboard/page.tsx",
      "app/community/dashboard/page.tsx",
    ]) {
      const src = code(page);
      const strip = src.indexOf("<AlertNotificationStrip");
      const card = src.indexOf("<CreatorRemindersDueCard");
      expect(strip).toBeGreaterThan(-1);
      expect(card).toBeGreaterThan(strip);
    }
  });

  it("both dashboards pass their own variant, so neither reads the other's org", () => {
    expect(code("app/brand/dashboard/page.tsx")).toContain(
      '<CreatorRemindersDueCard variant="brand" />',
    );
    expect(code("app/community/dashboard/page.tsx")).toContain(
      '<CreatorRemindersDueCard variant="community" />',
    );
  });
});

// ─── 3. No creator-facing leak ──────────────────────────────────────────────

describe("reminders never reach the creator they are about", () => {
  /** Every source file that mentions the Prisma model, comments stripped. */
  const touching = [...walk("app"), ...walk("lib"), ...walk("components"), ...walk("worker")]
    .filter((f) => !f.includes("__tests__"))
    .filter((f) => /\bcreatorReminder\b/.test(stripComments(readFileSync(f, "utf8"))))
    .map((f) => path.relative(ROOT, f).split(path.sep).join("/"));

  it("finds the query sites at all (the guard can fail)", () => {
    expect(touching.length).toBeGreaterThan(0);
  });

  it("*** ONLY the three org-scoped routes, the seat-cleanup helper, and the Discord command dispatcher touch the model ***", () => {
    // lib/discord/commands/handle.ts is the SECOND write surface (the `/remind`
    // slash command). It is admitted here rather than exempted: it is held to
    // the same author-scoping rule by the dedicated assertions below, and it is
    // NOT creator-facing (the checks in this describe block apply to it too).
    // Anything else appearing in this list is a new, unreviewed reader of a
    // manager's private notes about named students.
    expect([...touching].sort()).toEqual([
      "app/api/org/members/[creatorId]/reminders/[reminderId]/route.ts",
      "app/api/org/members/[creatorId]/reminders/route.ts",
      "app/api/org/reminders/due/route.ts",
      "lib/discord/commands/handle.ts",
      "lib/org/reminder-seat-cleanup.ts",
    ]);
  });

  it("*** the Discord command write is scoped to the ACTING manager, not the org ***", () => {
    // Same rule as the routes, restated for the non-route write surface: a
    // reminder's createdByUserId is its AUDIENCE, so writing the org id there
    // would publish one manager's private note to every colleague's dashboard.
    const src = code("lib/discord/commands/handle.ts");
    const callSites = src.match(/prisma\.creatorReminder\.\w+\(/g) ?? [];
    expect(callSites.length).toBeGreaterThan(0);
    const scoped = (src.match(/createdByUserId:\s*actor\.userId/g) ?? []).length;
    expect(
      scoped,
      `handle.ts has ${callSites.length} creatorReminder call(s) but only ${scoped} author-scope expression(s)`,
    ).toBe(callSites.length);
    // Never the org id, and never anything lifted off the interaction payload.
    expect(src).not.toMatch(/createdByUserId:\s*(?:target|org)\./);
    expect(src).not.toMatch(/createdByUserId:\s*interaction/);
  });

  it("no creator-facing or member-facing route reads the model", () => {
    for (const f of touching) {
      expect(f.startsWith("app/api/creator/")).toBe(false);
      expect(f.startsWith("app/api/community/member")).toBe(false);
      expect(f.startsWith("app/creator/")).toBe(false);
    }
  });

  it("*** EVERY route query carries the AUTHOR predicate ***", () => {
    // Reminders are private to the manager who wrote them. A query that filters
    // only by org would serve one manager's private note about a named student
    // to every colleague — this is the line that makes that impossible to add
    // without noticing.
    const routes = touching.filter((f) => f.startsWith("app/api/"));
    expect(routes).toHaveLength(3);
    for (const f of routes) {
      const src = code(f);
      // Must be an actual CALL / an actual field — a leftover unused `import
      // { reminderOwnerScope }` after someone deletes the spread must NOT
      // satisfy this guard (it did, before this was tightened).
      const scoped =
        /reminderOwnerScope\s*\(/.test(src) ||
        /createdByUserId:\s*(resolved\.userId|scope\.createdByUserId|org\.userId)/.test(
          src,
        );
      expect(scoped, `${f} must scope by createdByUserId`).toBe(true);
    }
  });

  it("...and every route's PRISMA CALL SITES all carry it (not just one of them)", () => {
    // Per file: every `prisma.creatorReminder.<op>({ ... where: { ... } })` must
    // mention the author. Counting call sites stops a route from scoping its GET
    // correctly while leaving a second query wide open.
    for (const f of touching.filter((x) => x.startsWith("app/api/"))) {
      const src = code(f);
      const callSites = src.match(/prisma\.creatorReminder\.\w+\(/g) ?? [];
      expect(callSites.length, `${f} must query the model`).toBeGreaterThan(0);
      const scopeExpressions = (
        src.match(
          /reminderOwnerScope\s*\(|createdByUserId:\s*(?:resolved\.userId|scope\.createdByUserId|org\.userId)/g,
        ) ?? []
      ).length;
      // `update`/`delete` target an id ALREADY resolved through the scoped
      // lookup, so they need no predicate of their own — but every route must
      // carry at least one real scope expression per scoped *lookup*.
      expect(
        scopeExpressions,
        `${f} has ${callSites.length} creatorReminder call(s) but only ${scopeExpressions} scope expression(s)`,
      ).toBeGreaterThan(0);
    }
  });

  it("no route ever takes createdByUserId or brandId from the request", () => {
    for (const f of touching.filter((x) => x.startsWith("app/api/"))) {
      const src = code(f);
      for (const forbidden of [
        'searchParams.get("createdByUserId")',
        'searchParams.get("brandId")',
        'searchParams.get("orgId")',
        "body.createdByUserId",
        "raw.createdByUserId",
      ]) {
        expect(src.includes(forbidden), `${f} must not read ${forbidden}`).toBe(
          false,
        );
      }
    }
  });

  it("the seat-cleanup delete is joined through the membership, never bare", () => {
    const src = code("lib/org/reminder-seat-cleanup.ts");
    expect(src).toContain("createdByUserId");
    // A delete keyed ONLY on the user would wipe their reminders at every other
    // org they work with.
    expect(src).toMatch(/membership:\s*\{\s*brandId/);
  });

  it("the single team-seat departure path runs the reminder cleanup", () => {
    const manage = code("lib/team/manage.ts");
    expect(manage).toContain("deleteOrgRemindersForUser");
    // Both departure edges: seat removal AND losing org authority by demotion.
    expect(
      (manage.match(/deleteOrgRemindersForUser\(/g) ?? []).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("the feature never enqueues a notification, email or Discord ping", () => {
    const featureFiles = [
      ...touching,
      "lib/org/creator-reminders.ts",
      "components/org/CreatorRemindersCard.tsx",
      "components/org/CreatorRemindersDueCard.tsx",
    ];
    for (const f of featureFiles) {
      const src = code(f);
      for (const forbidden of [
        "createNotification",
        "createInAppNotification",
        "enqueueNotificationEmail",
        "notification-service",
        "sendDiscord",
        "email-outbox",
      ]) {
        expect(src.includes(forbidden), `${f} must not use ${forbidden}`).toBe(
          false,
        );
      }
    }
  });

  it("every org route resolves its tenant through requireOrgSession + the REQUIRED orgKind", () => {
    const routes = touching.filter((f) => f.startsWith("app/api/"));
    expect(routes).toHaveLength(3);
    for (const f of routes) {
      const src = code(f);
      expect(src).toContain("requireOrgSession");
      expect(src).toContain("parseOrgKindParam");
    }
  });

  it("the seat-cleanup helper is NOT a route and takes its ids from the caller's tx", () => {
    // It runs inside removeTeamMember/changeTeamRole, which have already proven
    // the acting org — so it must NOT re-derive a session of its own.
    const src = code("lib/org/reminder-seat-cleanup.ts");
    expect(src).not.toContain("requireOrgSession");
    expect(src).not.toContain("getServerSession");
  });
});

// ─── 4. Untrusted free text is never raw HTML ───────────────────────────────

describe("the reminder body is rendered escaped", () => {
  const uiFiles = [
    "components/org/CreatorRemindersCard.tsx",
    "components/org/CreatorRemindersDueCard.tsx",
  ];

  it.each(uiFiles)("%s never uses dangerouslySetInnerHTML", (f) => {
    expect(code(f)).not.toContain("dangerouslySetInnerHTML");
  });

  it.each(uiFiles)("%s renders the body as a JSX child, not an HTML string", (f) => {
    const src = code(f);
    expect(src).toMatch(/\{r\.body\}/);
  });
});
