/**
 * Guard: every encrypted column in prisma/schema.prisma is in the rotation
 * script's CIPHERTEXT_TARGETS. A column it misses keeps its OLD-key ciphertext
 * through a rotation and becomes unreadable once ENCRYPTION_KEY_PREVIOUS is
 * dropped (the two editor PayPal columns were missed this way).
 *
 * "Encrypted" means a String field that is named `*Encrypted`, or whose own
 * trailing comment says "encrypted", or that sits under a `//`/`///` comment
 * block saying "encrypted" (the block covers fields up to the next blank line
 * or comment).
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CIPHERTEXT_TARGETS, scanWhere } from "../rotate-encryption-key";

const SCHEMA = readFileSync(
  fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url)),
  "utf8",
);
const ENCRYPTED = /\bencrypted\b/i;

/** `Model.field` for every String field the schema marks as encrypted. */
function encryptedSchemaFields(schema: string): string[] {
  const out: string[] = [];
  let model: string | null = null;
  let blockSaysEncrypted = false;
  let inComment = false;
  for (const raw of schema.split("\n")) {
    const line = raw.trim();
    const open = /^model\s+(\w+)\s*\{/.exec(line);
    if (open) {
      model = open[1];
      blockSaysEncrypted = inComment = false;
      continue;
    }
    if (!model) continue;
    if (line === "}") {
      model = null;
      continue;
    }
    if (line === "") {
      blockSaysEncrypted = inComment = false;
      continue;
    }
    if (line.startsWith("//")) {
      const hit = ENCRYPTED.test(line);
      blockSaysEncrypted = inComment ? blockSaysEncrypted || hit : hit;
      inComment = true;
      continue;
    }
    inComment = false;
    const field = /^(\w+)\s+String\??(\s|$)/.exec(line);
    if (!field) continue;
    const trailing = line.includes("//") ? line.slice(line.indexOf("//")) : "";
    if (field[1].endsWith("Encrypted") || ENCRYPTED.test(trailing) || blockSaysEncrypted) {
      out.push(`${model}.${field[1]}`);
    }
  }
  return out;
}

/**
 * Encrypted columns the schema does not mark (no comment, no *Encrypted name),
 * so the scanner cannot see them. lib/token-refresh.ts, among others,
 * write encrypt() into both. They are the highest-volume ciphertext.
 */
const UNMARKED_ENCRYPTED = ["ConnectedAccount.accessToken", "ConnectedAccount.refreshToken"];

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * Object keys assigned straight from encrypt(): `foo: encrypt(x)`.
 * ponytail: sees only that direct shape; `const enc = encrypt(x); ... { foo: enc }`
 * slips past. Add a schema comment ("encrypted") on such a column instead.
 */
function encryptAssignedKeys(source: string): string[] {
  return [...source.matchAll(/\b(\w+)\s*:\s*(?:await\s+)?encrypt\(/g)].map((m) => m[1]);
}

/** Every key assigned from encrypt() in lib/, app/ and worker/ (tests excluded). */
function appEncryptAssignedKeys(): string[] {
  return ["lib", "app", "worker"].flatMap((dir) =>
    (readdirSync(`${ROOT}${dir}`, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/(^|\/)__tests__\//.test(f) && !f.includes("node_modules"))
      .flatMap((f) => encryptAssignedKeys(readFileSync(`${ROOT}${dir}/${f}`, "utf8"))),
  );
}

/** `Model.field` for every column the rotation script migrates. */
const targeted = new Set(
  CIPHERTEXT_TARGETS.flatMap((t) =>
    t.columns.map((c) => `${t.model[0].toUpperCase()}${t.model.slice(1)}.${c}`),
  ),
);

describe("CIPHERTEXT_TARGETS covers every encrypted schema column", () => {
  const fields = [...encryptedSchemaFields(SCHEMA), ...UNMARKED_ENCRYPTED];

  it("finds the encrypted columns (the scanner is not silently empty)", () => {
    expect(fields).toEqual(
      expect.arrayContaining([
        "ConnectedAccount.pageAccessToken",
        "PaymentIntegration.paypalClientSecret",
        "CreatorPayoutInfo.details",
        "EditorPayoutAccount.paypalEmailEncrypted",
        "EditorWithdrawalRequest.paypalEmailEncrypted",
      ]),
    );
  });

  it("no encrypted schema column is missing from CIPHERTEXT_TARGETS", () => {
    expect(fields.filter((f) => !targeted.has(f))).toEqual([]);
  });

  it("every CIPHERTEXT_TARGETS column exists, and `notNull` lists exactly its NOT NULL columns", () => {
    // Prisma rejects `{ not: null }` on a NOT NULL column, so the flag must be exact.
    const wrong = CIPHERTEXT_TARGETS.flatMap((t) => {
      const model = `${t.model[0].toUpperCase()}${t.model.slice(1)}`;
      const body = new RegExp(`^model\\s+${model}\\s*\\{([\\s\\S]*?)^\\}`, "m").exec(SCHEMA)?.[1] ?? "";
      return t.columns.flatMap((c) => {
        const m = new RegExp(`^\\s*${c}\\s+String(\\??)`, "m").exec(body);
        if (!m) return [`${model}.${c}: not in schema`];
        const required = m[1] !== "?";
        return required === (t.notNull ?? []).includes(c) ? [] : [`${model}.${c}: required=${required}`];
      });
    });
    expect(wrong).toEqual([]);
  });

  it("scanWhere never puts `not: null` on a NOT NULL column", () => {
    for (const t of CIPHERTEXT_TARGETS) {
      const where = JSON.stringify(scanWhere(t));
      for (const c of t.notNull ?? []) expect(where).not.toContain(`"${c}"`);
    }
  });

  it("every `key: encrypt(...)` in app code names a CIPHERTEXT_TARGETS column", () => {
    const keys = appEncryptAssignedKeys();
    expect(keys).toEqual(expect.arrayContaining(["accessToken", "driveAccessToken", "refreshToken"]));
    const columns = new Set(CIPHERTEXT_TARGETS.flatMap((t) => t.columns));
    expect([...new Set(keys)].filter((k) => !columns.has(k))).toEqual([]);
  });

  it("the call-site scanner catches an unmarked new column", () => {
    const src = "await prisma.foo.update({ data: { apiSecret: encrypt(s), other: 1, token: await encrypt(t) } });";
    expect(encryptAssignedKeys(src)).toEqual(["apiSecret", "token"]);
  });

  it("the scanner catches a new *Encrypted field and a commented one", () => {
    const fake = [
      "model Foo {",
      "  id String @id",
      "  tokenEncrypted String",
      "  secret String? @db.Text // AES-256-GCM encrypted",
      "  // Bar credentials (encrypted)",
      "  barKey String?",
      "  barLive Boolean",
      "",
      "  plain String?",
      "  /// A mask, shown next to the ciphertext",
      "  masked String",
      "}",
    ].join("\n");
    expect(encryptedSchemaFields(fake)).toEqual(["Foo.tokenEncrypted", "Foo.secret", "Foo.barKey"]);
  });
});
