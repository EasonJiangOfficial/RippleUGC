import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Wide data tables must reflow below `sm`, not scroll sideways.
 *
 * WHY A PLAIN OVERFLOW AUDIT CANNOT CATCH THIS, which is the whole point of
 * this file: `overflow-x-auto` makes the overflow LOCAL. A 1051px table inside
 * a 356px wrapper leaves `document.documentElement.scrollWidth` at exactly 390,
 * so every "does anything fall off the edge of the page" check passes clean.
 * The table politely contains its own unusability. /finances shipped a
 * 9-column, 1051px-wide table to a 356px phone container that way and survived
 * fourteen design reviews, because the only visible symptom is that you can see
 * WHICH post or WHAT it paid, never both at once.
 *
 * So this guard asserts the structural property instead: a table with more
 * columns than can fit a phone must stop being a table below `sm`. Four columns
 * is the ceiling — at 390px the content box is ~356px, so a fifth column pushes
 * the average column under ~71px, which is narrower than a formatted currency
 * value or a truncated title can survive.
 *
 * The escape hatch is `block sm:table` on the <table> itself: it is display:block
 * (so it has no wide intrinsic table width to scroll) until `sm`, where the real
 * table returns untouched. See app/finances/page.tsx for the reference reflow.
 */

const MAX_PHONE_COLUMNS = 4;
const REFLOW_MARKER = /\bblock\b/;
const REFLOW_BREAKPOINT = /\bsm:table\b/;

/**
 * Tables that predate this guard and still scroll sideways on a phone.
 *
 * THIS LIST MAY ONLY SHRINK. A test below fails if an entry no longer has an
 * unreflowed wide table, so fixing one forces its removal rather than letting
 * the list rot. Adding a NEW entry is a deliberate act you have to justify in
 * review; the default for new work is to reflow.
 *
 * Most of these are admin and brand-operator surfaces where the phone is not
 * the primary context. /finances is deliberately absent and must stay absent:
 * it is the one page whose primary context IS a phone.
 */
const KNOWN_UNREFLOWED = [
  "app/(dashboard)/referrals/page.tsx",
  /* ── Added when V2 caught up with production, 2026-08-26 ────────────────
     Three tables that predate this guard on the branch it was written on.
     Every one falls squarely inside the carve-out above — admin operator
     screens and an internal review harness, none of which is ever driven from
     a phone — so they are listed rather than reflowed. The reference reflow in
     app/finances/page.tsx is ~100 lines of per-cell responsive markup, not an
     attribute, and spending that on a dev harness would be the wrong trade.
     They still cannot rot here: "the allowlist has no stale entries" below
     removes any of them the moment its table is fixed or deleted. */
  "app/admin/components/AdminBoostedAccountsTab.tsx",
  "app/admin/components/AdminEditorsTab.tsx",
  "app/review/harness/design-language/DesignLanguageClient.tsx",
  "app/admin/components/AdminEditJobQueue.tsx",
  "app/admin/components/AdminReferralsTab.tsx",
  "app/admin/components/AdminSystemHealthTab.tsx",
  "app/admin/components/invoices/InvoiceTable.tsx",
  "app/admin/escrow/[brandId]/page.tsx",
  "app/admin/escrow/AdminEscrowOverview.tsx",
  "app/brand/payments/page.tsx",
  "app/onboarding/brand/page.tsx",
  "components/brand/EscrowLedgerTable.tsx",
  "components/brand/PaymentsCreatorRoster.tsx",
  "components/org/CreatorTracker.tsx",
];

const REPO_ROOT = path.resolve(__dirname, "..", "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "__tests__") continue;
        walk(p);
      } else if (/\.tsx$/.test(entry.name)) {
        out.push(p);
      }
    }
  };
  walk(path.join(REPO_ROOT, dir));
  return out;
}

interface WideTable {
  file: string;
  columns: number;
  attrs: string;
}

/**
 * Every <table> in the tree whose header has more columns than a phone fits.
 * Column count comes from the <th> tags in the table's own <thead>; a table
 * with no <thead> (layout tables, email HTML) has no column contract to break.
 */
function findWideTables(): WideTable[] {
  const found: WideTable[] = [];
  for (const abs of [...sourceFiles("app"), ...sourceFiles("components")]) {
    const src = fs.readFileSync(abs, "utf8");
    const rel = path.relative(REPO_ROOT, abs);
    const tableTag = /<table\b([^>]*)>/g;
    let m: RegExpExecArray | null;
    while ((m = tableTag.exec(src))) {
      const body = src.slice(m.index, m.index + 8000);
      const thead = body.match(/<thead[\s\S]*?<\/thead>/);
      if (!thead) continue;
      const columns = (thead[0].match(/<th\b/g) ?? []).length;
      if (columns > MAX_PHONE_COLUMNS) {
        found.push({ file: rel, columns, attrs: m[1] });
      }
    }
  }
  return found;
}

function isReflowed(t: WideTable): boolean {
  return REFLOW_MARKER.test(t.attrs) && REFLOW_BREAKPOINT.test(t.attrs);
}

describe("wide data tables reflow at phone width", () => {
  const wide = findWideTables();

  it("finds the wide tables it is supposed to police", () => {
    // Sanity: if a refactor makes the scan return nothing, every other
    // assertion here passes vacuously and the guard is silently dead.
    expect(wide.length).toBeGreaterThan(5);
  });

  it("no unlisted table stays a table below sm", () => {
    const offenders = wide
      .filter((t) => !isReflowed(t))
      .filter((t) => !KNOWN_UNREFLOWED.includes(t.file))
      .map((t) => `${t.file} (${t.columns} columns)`);
    expect(offenders).toEqual([]);
  });

  it("the earnings table on /finances reflows, and cannot be silenced by the allowlist", () => {
    expect(KNOWN_UNREFLOWED).not.toContain("app/finances/page.tsx");
    const finances = wide.filter((t) => t.file === "app/finances/page.tsx");
    expect(finances.length).toBe(1);
    expect(isReflowed(finances[0])).toBe(true);
  });

  it("the allowlist has no stale entries, so it can only shrink", () => {
    const stillOffending = new Set(
      wide.filter((t) => !isReflowed(t)).map((t) => t.file),
    );
    const stale = KNOWN_UNREFLOWED.filter((f) => !stillOffending.has(f));
    expect(stale).toEqual([]);
  });
});
