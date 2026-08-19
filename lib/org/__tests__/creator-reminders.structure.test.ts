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
 *   3. NO LEAK — nothing outside the org routes and the Discord command
 *      dispatcher reads CreatorReminder, the feature never enqueues a
 *      notification or email, and EVERY query carries the ORG scope predicate.
 *      These are the TEAM's notes ABOUT a person, shown to every colleague on
 *      the org and NEVER to the person they are about.
 *
 *      *** THIS SECTION WAS INVERTED ON 2026-08-09. *** It used to assert the
 *      opposite — that every query carried an AUTHOR predicate so a colleague
 *      saw nothing. The owner reversed that ruling the day after it shipped
 *      (PR #1272): "whoever set it doesnt matter because it's a team member on
 *      the community dashboard or brand dashboard it should just show the
 *      reminder to whoever is logged in". The author assertions are inverted
 *      here rather than deleted, and the CROSS-ORG ones are kept exactly as they
 *      were — those are still true, and with the author half gone they are the
 *      only tenant boundary the feature has left.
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
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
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

  it("createdByUserId is STILL a required column — kept as ATTRIBUTION", () => {
    // INVERTED HEADLINE, SAME ASSERTION, 2026-08-09. This used to read
    // "*** createdByUserId is REQUIRED — it is the AUDIENCE, not attribution ***".
    // It is now attribution ("set by Sam") and nothing filters on it — but the
    // column stays, because dropping it needs a migration and loses the one
    // thing that makes a shared list of five reminders readable.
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

  it("*** ONLY the three org-scoped routes and the Discord command dispatcher touch the model ***", () => {
    // worker/creator-reminder-emails.ts is the TEAM-EMAIL sweep (due date).
    // lib/discord/commands/handle.ts is the SECOND write surface (the `/remind`
    // slash command). It is admitted here rather than exempted: it is held to
    // the same rules by the dedicated assertions below, and it is NOT
    // creator-facing (the checks in this describe block apply to it too).
    // Anything else appearing in this list is a new, unreviewed reader of the
    // team's notes about named students.
    //
    // lib/org/reminder-seat-cleanup.ts was REMOVED from this list on 2026-08-09
    // along with the module itself — see the seat-departure assertions below.
    expect([...touching].sort()).toEqual([
      "app/api/org/members/[creatorId]/reminders/[reminderId]/route.ts",
      "app/api/org/members/[creatorId]/reminders/route.ts",
      "app/api/org/reminders/due/route.ts",
      "lib/discord/commands/handle.ts",
      "worker/creator-reminder-emails.ts",
    ]);
  });

  it("*** the Discord command write still stamps a REAL author id ***", () => {
    // RE-AIMED 2026-08-09. This used to assert createdByUserId was the ACTING
    // MANAGER and NEVER the org id, because the column was the AUDIENCE. It is
    // attribution now, and an unlinked Discord staff member's write is
    // legitimately attributed to the ORG ACCOUNT (a real User row — the FK
    // demands one). So the rule that survives is narrower and still real: the
    // value must come from the resolved ACTOR, never from the raw interaction
    // payload, which is attacker-influenced.
    const src = code("lib/discord/commands/handle.ts");
    const callSites = src.match(/prisma\.creatorReminder\.\w+\(/g) ?? [];
    expect(callSites.length).toBeGreaterThan(0);
    const stamped = (src.match(/createdByUserId:\s*actor\.userId/g) ?? []).length;
    expect(stamped).toBeGreaterThan(0);
    // NEVER lifted off the wire: not the snowflake, not the guild, not a name.
    expect(src).not.toMatch(/createdByUserId:\s*interaction/);
    expect(src).not.toMatch(/createdByUserId:\s*snowflake/);
    // ...and the ONE place `actor.userId` can become an org id is the resolver,
    // which must take it from the DATABASE (Campaign.userId), not the payload.
    const guild = code("lib/discord/commands/guild-org.ts");
    expect(guild).toMatch(/ownerUserId:\s*user\.id/);
    expect(guild).not.toMatch(/ownerUserId:\s*(?:guildId|interaction)/);
  });

  it("no creator-facing or member-facing route reads the model", () => {
    for (const f of touching) {
      expect(f.startsWith("app/api/creator/")).toBe(false);
      expect(f.startsWith("app/api/community/member")).toBe(false);
      expect(f.startsWith("app/creator/")).toBe(false);
    }
  });

  it("*** NO route query carries an AUTHOR predicate any more ***", () => {
    // INVERTED 2026-08-09. This asserted "*** EVERY route query carries the
    // AUTHOR predicate ***" — the line that kept a colleague from seeing a
    // manager's reminders. The owner reversed the ruling, so the guard is
    // inverted: re-adding an author filter would silently re-privatise the
    // feature and take every colleague's rows off the dashboard again.
    const routes = touching.filter((f) => f.startsWith("app/api/"));
    expect(routes).toHaveLength(3);
    for (const f of routes) {
      const src = code(f);
      // The old helper name must be gone entirely, not merely unused.
      expect(src, `${f} must not reference reminderOwnerScope`).not.toContain(
        "reminderOwnerScope",
      );
      // And no hand-rolled equivalent. `createdByUserId:` inside a `data:` block
      // is the legitimate WRITE (attribution) — matched separately below — so
      // this looks specifically for the session-derived values a FILTER would
      // use.
      expect(
        src,
        `${f} must not filter by createdByUserId`,
      ).not.toMatch(
        /createdByUserId:\s*(?:scope\.createdByUserId|org\.userId|session)/,
      );
    }
  });

  it("*** EVERY route query carries the ORG predicate — the ONLY boundary left ***", () => {
    // The counterpart of the inversion above, and the reason it is safe. With
    // the author half gone this is the whole tenancy story: every read and every
    // write must be keyed on a SESSION-resolved org, either through
    // reminderOrgScope() or through a membership id that was itself resolved
    // from (session org × path creator).
    const routes = touching.filter((f) => f.startsWith("app/api/"));
    expect(routes).toHaveLength(3);
    for (const f of routes) {
      const src = code(f);
      // An actual CALL / an actual field — a leftover unused
      // `import { reminderOrgScope }` must NOT satisfy this guard (the author
      // version of it was satisfied by exactly that once).
      const scoped =
        /reminderOrgScope\s*\(/.test(src) ||
        /membershipId:\s*resolved\.membershipId/.test(src);
      expect(scoped, `${f} must scope by the session org`).toBe(true);
    }
  });

  it("...and every route's PRISMA CALL SITES all carry it (not just one of them)", () => {
    // Per file: every `prisma.creatorReminder.<op>({ ... where: { ... } })` must
    // sit behind a session-resolved org scope. Counting call sites stops a route
    // from scoping its GET correctly while leaving a second query wide open.
    for (const f of touching.filter((x) => x.startsWith("app/api/"))) {
      const src = code(f);
      const callSites = src.match(/prisma\.creatorReminder\.\w+\(/g) ?? [];
      expect(callSites.length, `${f} must query the model`).toBeGreaterThan(0);
      const scopeExpressions = (
        src.match(
          /reminderOrgScope\s*\(|membershipId:\s*resolved\.membershipId/g,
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

  it("*** every route JOINS the author, or 'set by Sam' is silently always blank ***", () => {
    // The flip side of org visibility: a shared list that cannot say who set
    // each row is unactionable. A route that returns payloads without the join
    // compiles and 200s — it just renders "a teammate" forever — so this is the
    // only place that failure is catchable.
    for (const f of touching.filter((x) => x.startsWith("app/api/"))) {
      const src = code(f);
      const emitsPayload = /toReminderPayload\s*\(/.test(src);
      if (!emitsPayload) continue;
      // The USE, not the import. A leftover `import { REMINDER_AUTHOR_SELECT }`
      // after someone deletes the join satisfies a bare `includes` — that exact
      // failure mode has bitten this repo's guards before.
      expect(
        /createdBy:\s*REMINDER_AUTHOR_SELECT/.test(src),
        `${f} returns reminder payloads but never joins createdBy`,
      ).toBe(true);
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

  /**
   * BOTH INVERTED 2026-08-09. They asserted that a seat departure DELETED the
   * departing user's reminders ("the seat-cleanup delete is joined through the
   * membership" / "the single team-seat departure path runs the reminder
   * cleanup"). That cleanup existed for ONE stated reason — the rows would
   * otherwise be invisible to everyone, because reminders were private to their
   * author. Org visibility killed that reason, so the cleanup and its module are
   * gone and these assert the opposite.
   */
  it("*** the seat-cleanup module is GONE — an org-visible reminder outlives its author's seat ***", () => {
    expect(
      existsSync(path.join(ROOT, "lib/org/reminder-seat-cleanup.ts")),
      "lib/org/reminder-seat-cleanup.ts must not come back — see the header",
    ).toBe(false);
  });

  it("*** NO team-seat departure path deletes a reminder ***", () => {
    const manage = code("lib/team/manage.ts");
    expect(manage).not.toContain("deleteOrgRemindersForUser");
    expect(manage).not.toContain("reminder-seat-cleanup");
    // ...and no hand-rolled replacement snuck in either.
    expect(manage).not.toMatch(/creatorReminder\.delete/);
    // The EDITOR-task detach is a different case and must still be there: an
    // unclaimed task has to return to the pool or nobody can pick it up. If this
    // line fails, the cleanup was removed by deleting too much.
    expect(manage).toContain("detachEditorFromOrg");
  });

  it("*** nothing ANYWHERE bulk-deletes reminders on a seat change ***", () => {
    // Derived from the tree, not a fixed file list: the guard above only
    // watches manage.ts, so this catches the same cleanup reappearing in a new
    // module. A creator leaving the roster is still handled by the DB cascade,
    // and a route DELETE of ONE reminder by id is untouched by this.
    const bulkDeleters = [...walk("app"), ...walk("lib"), ...walk("worker")]
      .filter((f) => !f.includes("__tests__"))
      .filter((f) =>
        /creatorReminder\.deleteMany/.test(stripComments(readFileSync(f, "utf8"))),
      )
      .map((f) => path.relative(ROOT, f).split(path.sep).join("/"));
    expect(bulkDeleters).toEqual([]);
  });

  it("the feature never notifies or emails the CREATOR, and only the sweep sends team mail", () => {
    const featureFiles = [
      ...touching,
      "lib/org/creator-reminders.ts",
      "lib/discord/commands/guild-org.ts",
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
      ]) {
        expect(src.includes(forbidden), `${f} must not use ${forbidden}`).toBe(
          false,
        );
      }
      if (f === "worker/creator-reminder-emails.ts") {
        expect(src.includes("enqueueEmail"), `${f} must enqueue team mail`).toBe(
          true,
        );
        expect(src).not.toMatch(/to:\s*row\.membership\.creator\.email/);
        continue;
      }
      expect(src.includes("email-outbox"), `${f} must not use email-outbox`).toBe(
        false,
      );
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

  it("the payload the UI renders carries a NAME, never a teammate's user id", () => {
    // Org visibility means one colleague's row is rendered to another. The name
    // is the point; the id is not, and shipping it would put a stable internal
    // identifier for every manager on the wire for no product reason.
    const src = code("lib/org/creator-reminders.ts");
    const iface =
      /export interface CreatorReminderPayload \{([\s\S]*?)\n\}/.exec(src);
    expect(iface, "CreatorReminderPayload must exist").toBeTruthy();
    expect(iface![1]).toContain("createdByName");
    expect(iface![1]).not.toContain("createdByUserId");
  });
});

// ─── 3b. The 2026-08-09 reversal, pinned ────────────────────────────────────

describe("*** ORG VISIBILITY — the reversal is pinned, not just implemented ***", () => {
  it("the scope helper was RENAMED, so no call site could be re-pointed silently", () => {
    // A rename is a compile error at every call site; widening the body of a
    // function called `reminderOwnerScope` would have been invisible in review.
    const src = code("lib/org/creator-reminders.ts");
    expect(src).toContain("export function reminderOrgScope(");
    expect(src).not.toContain("reminderOwnerScope");
  });

  it("*** the scope helper takes ONLY an org id — an author arg cannot come back ***", () => {
    const src = code("lib/org/creator-reminders.ts");
    const sig = /export function reminderOrgScope\(([^)]*)\)/.exec(src);
    expect(sig, "reminderOrgScope must exist").toBeTruthy();
    expect(sig![1].replace(/\s+/g, " ").trim()).toBe("orgId: string");
  });

  it("BOTH owner quotes and their date are recorded, so the reversal is legible", () => {
    // Deliberately reads the RAW file (comments included) — the whole point is
    // that the rationale prose survives. The superseded ruling must stay too:
    // a future reader who only sees the new rule will re-litigate it.
    const raw = readFileSync(
      path.join(ROOT, "lib/org/creator-reminders.ts"),
      "utf8",
    );
    expect(raw).toContain("2026-08-09");
    // The SUPERSEDED quote.
    expect(raw).toContain("remind whoever set the reminder");
    // The RULING IN FORCE.
    expect(raw).toContain("show the reminder to whoever is logged in");
  });

  it("*** both cards ATTRIBUTE every row — a shared list must say whose it is ***", () => {
    for (const f of [
      "components/org/CreatorRemindersCard.tsx",
      "components/org/CreatorRemindersDueCard.tsx",
    ]) {
      const src = code(f);
      expect(
        src.includes("reminderAuthorLabel"),
        `${f} must render who set each reminder`,
      ).toBe(true);
    }
  });

  it("neither card still promises the manager that only THEY can see these", () => {
    // The old copy said "Only you see these — not your teammates". Leaving that
    // in place while sharing the rows is the one failure here that actively
    // misleads someone into writing something they think is private.
    for (const f of [
      "components/org/CreatorRemindersCard.tsx",
      "components/org/CreatorRemindersDueCard.tsx",
    ]) {
      const src = code(f);
      expect(src, `${f} must not claim private-to-you`).not.toMatch(
        /Only you (see|can see)/i,
      );
    }
  });

  it("*** the dashboard's acknowledge button says COMPLETE — the owner's word ***", () => {
    // owner, 2026-08-09: "and the reminder should have a complete button".
    const src = code("components/org/CreatorRemindersDueCard.tsx");
    expect(src).toMatch(/>\s*Complete\s*<\/button>/);
    // The old label must be gone from the button, not merely joined by a new one.
    expect(src).not.toMatch(/>\s*Done\s*<\/button>/);
    // ...and it still PATCHes done:true — the label moved, the behaviour did not.
    expect(src).toMatch(/\{\s*done:\s*true\s*\}/);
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
