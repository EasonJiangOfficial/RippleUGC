/**
 * lib/editor/__tests__/tax-form-schema-consistency.test.ts
 *
 * THE APPLICATION'S RULES AND THE DATABASE'S RULES MUST BE THE SAME RULES.
 *
 * Owner, 2026-08-09: "can I just send them a form through ripple and they have
 * to fill it out and reupload it into ripple and we're good".
 *
 * ═══ THE ONE THAT MATTERS MOST ═════════════════════════════════════════════
 * `EditorWithdrawalRequest.taxFormId` is NOT NULL. That single constraint is
 * the whole protective value of this lane expressed as something a handler bug,
 * a script, or a future second writer cannot walk past: a payout request for an
 * editor with no certificate on file CANNOT EXIST. A gate that lives only in
 * `requestEditorWithdrawal` is a gate that lives only until somebody writes a
 * second insert.
 *
 * ⚠️ THE MIGRATION IS *WRITTEN, NOT APPLIED* (no database in this worktree), so
 * this reads the SQL statically — the same discipline as
 * ./withdrawal-schema-consistency.test.ts and
 * prisma/__tests__/rls-new-table-guard.test.ts.
 *
 * ⚠️ `--` COMMENTS ARE STRIPPED BEFORE MATCHING. The migration's header
 * explains at length why the bucket is the wrong place for this file and what
 * the FK does and does not prove; a naive text search flags that prose as the
 * violation it warns against. (That bug has bitten this repo four times.)
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  EDITOR_TAX_FORM_FILED_STATUS,
  EDITOR_TAX_FORM_PENDING_STATUS,
  EDITOR_TAX_FORM_PREFIX,
  EDITOR_TAX_FORM_STATUSES,
  EDITOR_TAX_FORM_SUPERSEDED_STATUS,
  EDITOR_TAX_FORM_TYPES,
} from "../tax-form-catalog";

const MIGRATIONS_DIR = path.resolve(__dirname, "..", "..", "..", "prisma", "migrations");
const SCHEMA = path.resolve(__dirname, "..", "..", "..", "prisma", "schema.prisma");

/**
 * The migration DERIVED from the tree by its label, not hard-coded by
 * timestamp — a rename or a re-timestamp during review must not make this
 * guard silently scan nothing.
 */
function taxMigrationDir(): string {
  const dir = readdirSync(MIGRATIONS_DIR).find((name) =>
    name.includes("editor_tax_forms"),
  );
  if (!dir) throw new Error("the editor tax-form migration is missing");
  return dir;
}

function sqlOf(dir: string): string {
  return readFileSync(path.join(MIGRATIONS_DIR, dir, "migration.sql"), "utf8");
}

/** The migration with `--` comment lines removed. */
const sql = sqlOf(taxMigrationDir()).replace(/^\s*--.*$/gm, "");

describe("the guard is scanning something real", () => {
  it("finds the migration and it still contains statements", () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "EditorTaxForm"');
    expect(sql.length).toBeGreaterThan(500);
  });

  it("the comment-stripper actually removed the prose", () => {
    const raw = sqlOf(taxMigrationDir());
    // The header discusses the bucket's public-read grant at length, precisely
    // so nobody treats this key as an ordinary path. If the stripper stopped
    // working, every "the migration does not X" assertion below would go red
    // on documentation.
    expect(raw).toContain("public-read");
    expect(sql).not.toContain("public-read");
  });
});

describe("⛔ A PAYOUT REQUEST CANNOT EXIST WITHOUT A CERTIFICATE", () => {
  it("taxFormId is made NOT NULL on EditorWithdrawalRequest", () => {
    expect(sql).toMatch(
      /ALTER TABLE "EditorWithdrawalRequest"\s+ADD COLUMN IF NOT EXISTS "taxFormId" TEXT/,
    );
    expect(sql).toMatch(
      /ALTER TABLE "EditorWithdrawalRequest" ALTER COLUMN "taxFormId" SET NOT NULL/,
    );
  });

  it("and Prisma agrees it is required (no `?`)", () => {
    // Two sources of truth for the same fact is exactly the shape that drifts.
    const schema = readFileSync(SCHEMA, "utf8");
    expect(schema).toMatch(/^\s*taxFormId String$/m);
    expect(schema).not.toMatch(/^\s*taxFormId String\?/m);
  });

  it("the FK is ON DELETE RESTRICT — the evidence for a payment cannot be erased", () => {
    // CASCADE would delete the payment record along with the certificate;
    // SET NULL would leave a payment that names no form, which is exactly the
    // state this lane exists to make impossible.
    const fk = sql.slice(sql.indexOf("EditorWithdrawalRequest_taxFormId_fkey"));
    expect(fk).toMatch(/REFERENCES "EditorTaxForm"\("id"\)/);
    expect(fk.slice(0, fk.indexOf(";"))).toMatch(/ON DELETE RESTRICT/);
  });

  it("a pre-existing row with no certificate FAILS the deploy loudly", () => {
    // The alternative — quietly leaving the column nullable — would ship the
    // hole. A row already queued for payment with no form behind it is exactly
    // the situation a human has to look at.
    expect(sql).toMatch(/RAISE EXCEPTION/);
    expect(sql).toMatch(/WHERE "taxFormId" IS NULL/);
  });
});

describe("ONE CURRENT CERTIFICATE PER EDITOR is a DATABASE guarantee", () => {
  it("a PARTIAL UNIQUE INDEX exists on (userId) WHERE status = 'FILED'", () => {
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX[^;]*"EditorTaxForm_one_filed_per_editor_idx"[\s\S]*?\("userId"\)[\s\S]*?WHERE "status" = 'FILED'/,
    );
  });

  it("it is PARTIAL — superseded history must accumulate freely", () => {
    // A non-partial unique index would let an editor file exactly ONE form,
    // ever, and every superseded row has to survive because payments were
    // authorised against it.
    const idx = sql.slice(sql.indexOf("EditorTaxForm_one_filed_per_editor_idx"));
    expect(idx.slice(0, idx.indexOf(";"))).toContain("WHERE");
  });

  it("the FILED literal in the index is the same one the code uses", () => {
    expect(EDITOR_TAX_FORM_FILED_STATUS).toBe("FILED");
    expect(sql).toContain(`WHERE "status" = '${EDITOR_TAX_FORM_FILED_STATUS}'`);
  });
});

describe("the vocabularies agree with the DB CHECKs", () => {
  it("the three statuses are exactly the three the CHECK allows", () => {
    const match = sql.match(
      /EditorTaxForm_status_allowed"?\s*[\s\S]*?CHECK\s*\(\s*"status"\s*IN\s*\(([^)]*)\)/,
    );
    expect(match, "the status CHECK must exist").not.toBeNull();
    const allowed = match![1]
      .split(",")
      .map((s) => s.trim().replace(/^'|'$/g, ""))
      .sort();
    expect(allowed).toEqual([...EDITOR_TAX_FORM_STATUSES].sort());
  });

  it("the three form types are exactly the three the CHECK allows", () => {
    const match = sql.match(
      /EditorTaxForm_formType_allowed"?\s*[\s\S]*?CHECK\s*\(\s*"formType"\s*IN\s*\(([^)]*)\)/,
    );
    expect(match, "the formType CHECK must exist").not.toBeNull();
    const allowed = match![1]
      .split(",")
      .map((s) => s.trim().replace(/^'|'$/g, ""))
      .sort();
    expect(allowed).toEqual([...EDITOR_TAX_FORM_TYPES].sort());
  });

  it("⛔ does NOT reuse the withdrawal or earning status words", () => {
    // `SETTLED` means a human PayPal'd something; `PAID` means a provider
    // accepted a send. A shared word would invite a future reader to join
    // tables that mean different things.
    for (const s of EDITOR_TAX_FORM_STATUSES) {
      expect(["PAID", "FAILED", "RECORDED", "SETTLED", "REQUESTED"]).not.toContain(
        s,
      );
    }
    expect(EDITOR_TAX_FORM_PENDING_STATUS).toBe("PENDING");
    expect(EDITOR_TAX_FORM_SUPERSEDED_STATUS).toBe("SUPERSEDED");
  });
});

describe("the row cannot describe a certificate that is not there", () => {
  it("a FILED row must carry its upload timestamp, a PENDING one must not", () => {
    expect(sql).toContain("EditorTaxForm_filed_requires_upload");
    const c = sql.slice(sql.indexOf("EditorTaxForm_filed_requires_upload"));
    const body = c.slice(0, c.indexOf("END IF;"));
    expect(body).toMatch(/'FILED'\s+AND "uploadedAt" IS NOT NULL/);
    expect(body).toMatch(/'PENDING'\s+AND "uploadedAt" IS NULL/);
  });

  it("the key may not be blank and the size must be positive", () => {
    expect(sql).toContain("EditorTaxForm_object_present");
  });

  it("⛔ the key is pinned to the tax-form NAMESPACE at the database", () => {
    // Mirrors `isOwnedEditorTaxFormPath`. A key outside this prefix would mean
    // an admin could be handed a signed download of an arbitrary bucket object.
    expect(sql).toContain("EditorTaxForm_path_in_namespace");
    expect(sql).toContain(`LIKE '${EDITOR_TAX_FORM_PREFIX}/%'`);
  });
});

describe("the new tables are protected like the tables they sit beside", () => {
  it("BOTH get RLS in this same migration", () => {
    // The rls-new-table-guard enforces this generically; asserted here too,
    // because for THESE tables an anon read is one query away from every
    // editor's legal name, home address and date of birth.
    const rls = sql.slice(sql.indexOf("ENABLE ROW LEVEL SECURITY"));
    expect(rls.length).toBeGreaterThan(0);
    expect(sql).toContain("'EditorTaxForm'");
    expect(sql).toContain("'EditorTaxFormAccess'");
    expect(sql).toMatch(/REVOKE ALL ON TABLE[\s\S]*?FROM anon/);
  });

  it("no POLICY is created — RLS with no policy is the stronger door", () => {
    expect(sql).not.toMatch(/CREATE POLICY/i);
  });

  it("the access log's viewer has NO foreign key, so it cannot be erased", () => {
    // ON DELETE SET NULL would turn "the owner opened Juan's W-8BEN" into
    // "somebody did". Only ONE fkey is declared on this table.
    const create = sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS "EditorTaxFormAccess"'));
    expect(create).toContain('"viewedByUserId" TEXT NOT NULL');
    expect(create).toContain('"viewedByEmail"  TEXT NOT NULL');
    const fkeys = sql.match(/EditorTaxFormAccess_\w+_fkey/g) ?? [];
    expect([...new Set(fkeys)]).toEqual(["EditorTaxFormAccess_taxFormId_fkey"]);
  });
});

describe("⛔ the migration stays out of the money tables", () => {
  it("does not touch EditorEarning at all", () => {
    expect(sql).not.toMatch(/"EditorEarning"/);
  });

  it("touches EditorWithdrawalRequest ONLY to add the certificate link", () => {
    const statements = sql
      .split(";")
      .filter((s) => s.includes('"EditorWithdrawalRequest"'));
    expect(statements.length).toBeGreaterThan(0);
    for (const s of statements) {
      expect(
        /taxFormId/.test(s),
        `unexpected EditorWithdrawalRequest statement: ${s.trim().slice(0, 120)}`,
      ).toBe(true);
    }
    // …and never the amount, the status or the destination.
    expect(sql).not.toMatch(/"amountCents"/);
    expect(sql).not.toMatch(/paypalEmail/);
  });

  it("adds exactly one column to EditorPayoutAccount — the yes/no question", () => {
    expect(sql).toMatch(
      /ALTER TABLE "EditorPayoutAccount"\s+ADD COLUMN IF NOT EXISTS "usPerson" BOOLEAN;/,
    );
    // ⚠️ NULLABLE, with no DEFAULT. `null` is a real third state (not asked
    // yet); a defaulted `false` would make the payer's file say "we assumed
    // they were foreign", which is the assumption the form replaces.
    const stmt = sql.slice(sql.indexOf('ADD COLUMN IF NOT EXISTS "usPerson"'));
    expect(stmt.slice(0, stmt.indexOf(";"))).not.toMatch(/DEFAULT|NOT NULL/);
  });
});
