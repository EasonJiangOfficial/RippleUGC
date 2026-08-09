/**
 * PERMANENT SENTINEL — a manager's PRIVATE progress-log note must never reach
 * the student it is about.
 *
 * Owner, 2026-08-09: "it should be private it only pushes to the website,
 * students shouldnt be able to see". Before that ruling the Discord `/note`
 * command wrote a SHARED leader entry, which
 * `getProgressLogEntriesForMember` — filtering on creatorId + brandId with NO
 * authorRole and NO visibility predicate — served straight back to the student
 * with the manager's name on it. This file exists so that regression cannot
 * silently return.
 *
 * The load-bearing assertion is the LAST describe block: it PARTITIONS every
 * file that queries ProgressLogEntry into creator-facing and leader-facing, and
 * requires the creator-facing ones to carry CREATOR_VISIBLE_ENTRY_SCOPE on
 * EVERY query. The partition is derived from the tree, so a NEW file that
 * queries the model fails the test until someone classifies it — the same
 * pattern lib/org/__tests__/creator-reminders.structure.test.ts uses.
 *
 * STATIC read of source with comments stripped. The stripper is NOT the naive
 * `//[^\n]*` this repo uses on SQL — that eats the `//` in a URL and silently
 * blinds the whole scan (learned the hard way in
 * lib/discord/commands/__tests__/no-runtime-registration.guard.test.ts).
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  CREATOR_VISIBLE_ENTRY_SCOPE,
  assertVisibilityForAuthorRole,
} from "@/lib/org/progress-log";

const ROOT = path.resolve(__dirname, "..", "..", "..");

function walk(rel: string, out: string[] = []): string[] {
  const abs = path.join(ROOT, rel);
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(abs);
  } catch {
    return out;
  }
  if (st.isFile()) {
    if (/\.(ts|tsx)$/.test(rel)) out.push(rel);
    return out;
  }
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "__tests__") continue;
    walk(path.join(rel, e.name), out);
  }
  return out;
}

/** Strip comments WITHOUT eating the `//` in `https://` — see the header. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\w])\/\/[^\n]*/g, "$1 ");
}

function read(rel: string): string {
  return stripComments(readFileSync(path.join(ROOT, rel), "utf8"));
}

/**
 * Read the balanced `{…}` / `(…)` region starting at `open` (the index of the
 * opening bracket) and return its inner text. Deliberately bracket-counting
 * rather than regex: a `where` predicate is nested, and a non-greedy regex
 * stops at the first `}` — which is inside the predicate, so the scope that
 * comes after it would be invisible and the guard would pass on unscoped code.
 */
function balanced(src: string, open: number): string {
  const close = src[open] === "{" ? "}" : ")";
  const openCh = src[open];
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === openCh) depth++;
    else if (src[i] === close) {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return src.slice(open);
}

/**
 * Every `where:` value handed to a `prisma.progressLogEntry.<op>(…)` call, as
 * source text, paired with the op it belongs to.
 */
function progressLogWherePredicates(
  src: string,
): Array<{ op: string; text: string }> {
  const out: Array<{ op: string; text: string }> = [];
  const call = /prisma\.progressLogEntry\.(\w+)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = call.exec(src)) !== null) {
    const args = balanced(src, call.lastIndex - 1);
    const whereAt = args.indexOf("where:");
    if (whereAt === -1) continue; // e.g. create({ data: … })
    const rest = args.slice(whereAt + "where:".length);
    const braceAt = rest.search(/\S/);
    out.push({
      op: m[1],
      text: rest[braceAt] === "{" ? balanced(rest, braceAt) : rest.split(/[,\n]/)[0],
    });
  }
  return out;
}

/**
 * Does this `where` text carry the visibility scope — directly, or through a
 * local helper it delegates to?
 *
 * Following one level of indirection is required, not a convenience:
 * lib/community/member-progress-log.ts builds four of its five predicates with
 * a shared `ownWhere(...)` helper, so a guard that only looked at the literal
 * call site would demand the scope be copy-pasted four times (or, worse, would
 * be "satisfied" by counting occurrences, which is how the first draft of this
 * test passed while ownWhere was unscoped).
 */
function carriesScope(whereText: string, src: string): boolean {
  if (/\.\.\.CREATOR_VISIBLE_ENTRY_SCOPE|visibility:\s*"SHARED"/.test(whereText)) {
    return true;
  }
  // Delegated: `where: someHelper(...)` — inspect that helper's own body.
  const delegated = /^\s*(\w+)\s*\(/.exec(whereText);
  if (!delegated) return false;
  const fn = new RegExp(`function\\s+${delegated[1]}\\s*\\(`).exec(src);
  if (!fn) return false;
  const bodyOpen = src.indexOf("{", fn.index + fn[0].length);
  if (bodyOpen === -1) return false;
  return /\.\.\.CREATOR_VISIBLE_ENTRY_SCOPE|visibility:\s*"SHARED"/.test(
    balanced(src, bodyOpen),
  );
}

/** Every non-test source file that touches the Prisma model. */
const touching = ["app", "lib", "components", "worker"]
  .flatMap((r) => walk(r))
  .filter((f) => /\bprogressLogEntry\b/.test(read(f)))
  .map((f) => f.split(path.sep).join("/"))
  .sort();

/**
 * Files whose query results can reach the CREATOR the entries are about.
 * Every query in these MUST carry the visibility scope.
 */
const CREATOR_FACING = ["lib/community/member-progress-log.ts"];

/**
 * Files that only ever serve org staff. They deliberately show private entries
 * — badged — because that is the whole point of writing one.
 *   · the leader timeline GET/POST and its DELETE are behind requireOrgSession;
 *   · both roster routes are behind requireBrandSession / requireCommunityLeader
 *     and are classified "not the view-as acting-user lane" in
 *     lib/community/impersonation-route-classes.ts;
 *   · the Discord dispatcher only WRITES.
 */
const LEADER_FACING = [
  "app/api/brand/creators/route.ts",
  "app/api/community/creators/route.ts",
  "app/api/org/members/[creatorId]/progress-log/[entryId]/route.ts",
  "app/api/org/members/[creatorId]/progress-log/route.ts",
  "lib/discord/commands/handle.ts",
];

describe("the set of files touching ProgressLogEntry is pinned", () => {
  it("finds the query sites at all (the guard can fail)", () => {
    expect(touching.length).toBeGreaterThan(0);
  });

  it("*** every file is classified creator-facing OR leader-facing ***", () => {
    // A NEW reader of this model must be classified before it can ship. If it
    // serves creators it inherits the visibility obligation below; if it serves
    // staff, someone has had to say so out loud.
    expect(touching).toEqual([...CREATOR_FACING, ...LEADER_FACING].sort());
  });
});

describe("*** the creator-facing reads exclude PRIVATE entries ***", () => {
  it("the scope is an ALLOW-list, so a future third visibility fails closed", () => {
    // `NOT: { visibility: PRIVATE }` would leak every new value on the day it
    // was added. This is "SHARED, and only SHARED".
    expect(CREATOR_VISIBLE_ENTRY_SCOPE).toEqual({ visibility: "SHARED" });
    expect(Object.keys(CREATOR_VISIBLE_ENTRY_SCOPE)).toEqual(["visibility"]);
  });

  it.each(CREATOR_FACING)(
    "*** %s applies the scope to EVERY progressLogEntry query it makes ***",
    (file) => {
      const src = read(file);
      const wheres = progressLogWherePredicates(src);
      // `create` carries no `where`, so it contributes nothing here; every
      // other op does.
      expect(
        wheres.length,
        `${file} must make at least one scoped progressLogEntry query`,
      ).toBeGreaterThan(0);

      const unscoped = wheres.filter((w) => !carriesScope(w.text, src));
      expect(
        unscoped.map((w) => `${w.op}: ${w.text.slice(0, 120)}`),
        `${file} has progressLogEntry queries whose WHERE does not carry the visibility scope`,
      ).toEqual([]);
    },
  );

  it("the creator-facing module never selects on visibility PRIVATE", () => {
    for (const file of CREATOR_FACING) {
      expect(read(file)).not.toMatch(/visibility:\s*"PRIVATE"/);
    }
  });
});

describe("only the Discord /note command writes PRIVATE", () => {
  it("exactly one file writes visibility PRIVATE", () => {
    const writers = touching.filter((f) => /visibility:\s*"PRIVATE"/.test(read(f)));
    expect(writers).toEqual(["lib/discord/commands/handle.ts"]);
  });

  it("neither web composer sets visibility at all, so both keep writing SHARED", () => {
    // The DEFAULT is what preserves the web product byte-for-byte. A composer
    // that started setting this column would be a silent product change.
    for (const web of [
      "app/api/org/members/[creatorId]/progress-log/route.ts",
      "lib/community/member-progress-log.ts",
    ]) {
      expect(read(web)).not.toMatch(/visibility:\s*"PRIVATE"/);
    }
  });

  it("the schema DEFAULTS the column to SHARED and the migration adds no backfill", () => {
    const schema = readFileSync(path.join(ROOT, "prisma", "schema.prisma"), "utf8");
    expect(schema).toMatch(
      /visibility\s+ProgressLogVisibility\s+@default\(SHARED\)/,
    );
    const migration = readFileSync(
      path.join(
        ROOT,
        "prisma",
        "migrations",
        "20260809160000_private_notes_and_channel_lookup",
        "migration.sql",
      ),
      "utf8",
    );
    expect(migration).toMatch(/DEFAULT 'SHARED'/);
    // A backfill flipping historic rows to PRIVATE would retroactively hide
    // entries students can already read. There must not be one.
    expect(stripSql(migration)).not.toMatch(/UPDATE\s+"?ProgressLogEntry"?/i);
  });
});

/** SQL comments use `--`, so the TS stripper is wrong here. */
function stripSql(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

describe("PRIVATE is legal only on a LEADER entry", () => {
  it("refuses PRIVATE on a MEMBER self-report", () => {
    // Hidden from the very person who wrote it — incoherent, not merely odd.
    expect(assertVisibilityForAuthorRole("MEMBER", "PRIVATE")).toBeTruthy();
  });

  it("allows every other combination", () => {
    expect(assertVisibilityForAuthorRole("LEADER", "PRIVATE")).toBeNull();
    expect(assertVisibilityForAuthorRole("LEADER", "SHARED")).toBeNull();
    expect(assertVisibilityForAuthorRole("MEMBER", "SHARED")).toBeNull();
  });

  it("the Discord writer, the only PRIVATE writer, writes authorRole LEADER", () => {
    const src = read("lib/discord/commands/handle.ts");
    expect(src).toMatch(/authorRole:\s*"LEADER"/);
  });
});

describe("the leader UI marks private entries", () => {
  it("the timeline renders a Private badge off the payload field", () => {
    // "visibly marked private in the UI so nobody writes something they think
    // is shared" — the owner's own requirement.
    const src = read("components/org/ProgressLogTimeline.tsx");
    expect(src).toMatch(/entry\.visibility === "PRIVATE"/);
    expect(src).toContain("Private");
  });

  it("the composer says which way it writes", () => {
    const src = read("components/org/ProgressLogTimeline.tsx");
    expect(src).toMatch(/visible to the creator/i);
  });

  it("the wire payload carries visibility, or the badge has nothing to read", () => {
    const src = read("lib/org/progress-log.ts");
    expect(src).toMatch(/visibility:\s*ProgressLogVisibility/);
    expect(src).toMatch(/visibility:\s*row\.visibility/);
  });
});
