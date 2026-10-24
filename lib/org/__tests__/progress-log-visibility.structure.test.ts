/**
 * PERMANENT SENTINEL — a manager's progress-log note must never reach the
 * student it is about.
 *
 * Owner, 2026-08-09: "it should be private it only pushes to the website,
 * students shouldnt be able to see". Before that ruling the Discord `/note`
 * command wrote a SHARED leader entry, which
 * `getProgressLogEntriesForMember` — filtering on creatorId + brandId with NO
 * authorRole and NO visibility predicate — served straight back to the student
 * with the manager's name on it. This file exists so that regression cannot
 * silently return.
 *
 * Owner, 2026-08-10: "notes on brand or community side should not be visible
 * to the creator". The 08-09 fix scoped the creator read on `visibility`
 * alone, which left the OTHER leader writer — the web composer on the brand /
 * community profile — leaking, because it wrote the SHARED column default. So
 * the scope now pins `authorRole` too and the composer writes PRIVATE. The
 * authorRole half is deliberately the retroactive one: it hides the leader
 * notes ALREADY stored as SHARED, which a write-path fix alone cannot do.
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
 * Does this `where` text carry the creator-visible scope — directly, or through
 * a local helper it delegates to?
 *
 * ONLY the named constant counts. An inline `visibility: "SHARED"` used to be
 * accepted as equivalent; since 2026-08-10 the scope is TWO clauses (visibility
 * AND authorRole), so an inline copy of one of them is a partial filter that
 * still leaks every leader note. Requiring the constant by name means the next
 * clause added to it propagates for free.
 *
 * Following one level of indirection is required, not a convenience:
 * lib/community/member-progress-log.ts builds four of its five predicates with
 * a shared `ownWhere(...)` helper, so a guard that only looked at the literal
 * call site would demand the scope be copy-pasted four times (or, worse, would
 * be "satisfied" by counting occurrences, which is how the first draft of this
 * test passed while ownWhere was unscoped).
 */
function carriesScope(whereText: string, src: string): boolean {
  if (/\.\.\.CREATOR_VISIBLE_ENTRY_SCOPE/.test(whereText)) {
    return true;
  }
  // Delegated: `where: someHelper(...)` — inspect that helper's own body.
  const delegated = /^\s*(\w+)\s*\(/.exec(whereText);
  if (!delegated) return false;
  const fn = new RegExp(`function\\s+${delegated[1]}\\s*\\(`).exec(src);
  if (!fn) return false;
  const bodyOpen = src.indexOf("{", fn.index + fn[0].length);
  if (bodyOpen === -1) return false;
  return /\.\.\.CREATOR_VISIBLE_ENTRY_SCOPE/.test(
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
 *   · the Discord dispatcher only WRITES;
 *   · lib/org/creator-now.ts (2026-10-23) reads only the latest MEMBER entry's
 *     date for the "Checked in" fact on the creator-detail hero GETs
 *     (requireBrandSession / requireCommunityLeader, classified "not the view-as
 *     acting-user lane"); it never returns an entry body.
 */
const LEADER_FACING = [
  "app/api/brand/creators/route.ts",
  "app/api/community/creators/route.ts",
  "app/api/org/members/[creatorId]/progress-log/[entryId]/route.ts",
  "app/api/org/members/[creatorId]/progress-log/route.ts",
  "lib/discord/commands/handle.ts",
  "lib/org/creator-now.ts",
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

describe("*** the creator-facing reads exclude leader + PRIVATE entries ***", () => {
  it("the scope is an ALLOW-list on BOTH axes, so a future third value fails closed", () => {
    // `NOT: { visibility: PRIVATE }` / `NOT: { authorRole: LEADER }` would leak
    // every new enum value on the day it was added. This is "SHARED and only
    // SHARED, MEMBER and only MEMBER".
    expect(CREATOR_VISIBLE_ENTRY_SCOPE).toEqual({
      visibility: "SHARED",
      AND: { authorRole: "MEMBER" },
    });
    expect(Object.keys(CREATOR_VISIBLE_ENTRY_SCOPE).sort()).toEqual([
      "AND",
      "visibility",
    ]);
  });

  it("*** the authorRole clause is present — this is the owner's 08-10 ruling ***", () => {
    // Pinned SEPARATELY from the shape assertion above so that deleting it
    // reads as what it is: re-exposing every brand/community note to the
    // student it was written about.
    expect(CREATOR_VISIBLE_ENTRY_SCOPE.AND.authorRole).toBe("MEMBER");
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

describe("every LEADER writer writes PRIVATE; the member composer never does", () => {
  it("the PRIVATE writers are exactly the two leader-side composers", () => {
    // Discord's `/note` AND the brand/community web composer. The web one was
    // added 2026-08-10: it is the "notes on brand or community side" the owner
    // was looking at when they said the creator should not see them.
    const writers = touching.filter((f) => /visibility:\s*"PRIVATE"/.test(read(f)));
    expect(writers).toEqual([
      "app/api/org/members/[creatorId]/progress-log/route.ts",
      "lib/discord/commands/handle.ts",
    ]);
  });

  it("every file that writes PRIVATE also writes authorRole LEADER", () => {
    // assertVisibilityForAuthorRole refuses PRIVATE on a MEMBER row; this is
    // the static half of that same rule.
    for (const f of touching.filter((x) => /visibility:\s*"PRIVATE"/.test(read(x)))) {
      expect(read(f), `${f} writes PRIVATE`).toMatch(/authorRole:\s*"LEADER"/);
    }
  });

  it("the MEMBER composer never writes PRIVATE — that row would be hidden from its own author", () => {
    expect(read("lib/community/member-progress-log.ts")).not.toMatch(
      /visibility:\s*"PRIVATE"/,
    );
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
  it("the timeline renders a Private badge off authorRole, not the stale visibility column", () => {
    // "visibly marked private in the UI so nobody writes something they think
    // is shared" — the owner's own requirement. Keyed on authorRole, NOT
    // `visibility === "PRIVATE"`: the read scope's authorRole clause is the
    // RETROACTIVE half (no data backfill — see the "no backfill" test above),
    // so a pre-2026-08-10 LEADER row can still hold the old `visibility:
    // SHARED` default while already being unreadable by the creator. A badge
    // keyed on the stale column would show that row as if it weren't private
    // — the exact "one note says Private, the other doesn't" bug.
    const src = read("components/org/ProgressLogTimeline.tsx");
    expect(src).toMatch(/entry\.authorRole === "LEADER"/);
    expect(src).not.toMatch(/entry\.visibility === "PRIVATE"/);
    expect(src).toContain("Private");
  });

  it("the composer says which way it writes, and says the TRUE thing", () => {
    const src = read("components/org/ProgressLogTimeline.tsx");
    expect(src).toMatch(/private to your team/i);
    // The pre-08-10 copy. It described the leak, so it must not survive it.
    expect(src).not.toMatch(/notes posted here are visible to the creator/i);
  });

  it("the wire payload carries visibility, or the badge has nothing to read", () => {
    const src = read("lib/org/progress-log.ts");
    expect(src).toMatch(/visibility:\s*ProgressLogVisibility/);
    expect(src).toMatch(/visibility:\s*row\.visibility/);
  });
});
